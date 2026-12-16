/** The `luseen auto` command: runs a whole roadmap with developer, PM and QA agents (spec: automated-mode). */
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import path from "node:path";
import { commitProject, previewProjectCommit } from "../adapters/git/commit-project.js";
import type { GitOptions } from "../adapters/git/git-repository.js";
import {
  openRunRepository,
  readRepositoryState,
  branchExists,
  findEarlierRuns,
  missingFromHead,
} from "../adapters/git/run-branches.js";
import { claudeTranscriptPath, runAgent } from "../adapters/llm/agent-process.js";
import { toJsonSchemaObject } from "../adapters/llm/retry.js";
import { notifyUser } from "../adapters/notify/desktop-notifier.js";
import { projectPaths } from "../adapters/storage/document-store.js";
import {
  acquireRunLock,
  checkNoRunGoing,
  createRunFiles,
  findRunWaitingForAnswer,
  isRunFolderUsed,
  runFolder,
  saveRunAnswer,
  takeEarlierAnswers,
  takeRunAnswer,
} from "../adapters/storage/run-store.js";
import { relativeDocsPath } from "../adapters/storage/skill-installer.js";
import { openTaskStore, type TaskStore } from "../adapters/storage/task-store.js";
import { openWorkflowStore } from "../adapters/storage/workflow-store.js";
import { runAutomation, type AgentCall, type AutomationPorts, type RunTaskInput } from "../application/automation.js";
import {
  agentTools,
  createRunId,
  findRunCycle,
  newTaskRun,
  notificationText,
  planRun,
  renderPlan,
  renderReport,
  runBranchName,
  runOrder,
  selectRoadmapTasks,
  type AgentSession,
  type RunState,
  type TaskPlace,
  type TaskRun,
  type UserAnswer,
} from "../core/automation.js";
import { AUTO_LIMITS, AUTO_REQUIRED_SKILLS } from "../core/constants/agents.js";
import { MS_PER_MINUTE } from "../core/constants/limits.js";
import { SKILL_FILE, SKILL_FOLDERS } from "../core/constants/paths.js";
import { readProjectSettings } from "../adapters/storage/project-settings.js";
import { AgentCallError, CancelledError, UncommittedProjectError, UsageError } from "../core/errors.js";
import { describeProjectCommit } from "../core/project-commit.js";
import type { Effort, ModelChoice } from "../core/models.js";
import type { Roadmap, RoadmapOverview, Task } from "../core/tasks.js";
import { isOpenChange } from "../core/workflow.js";
import { requireClaudeCli } from "./agent-checks.js";
import type { CommandContext } from "./command-context.js";
import { resolveModelAndEffort } from "./generate-command.js";
import { askToConfirm, chooseFrom, isInteractive } from "./menus.js";
import { projectFolder, readOverview } from "./tasks-command.js";

export interface AutoOptions {
  readonly dir?: string;
  readonly roadmap?: number;
  readonly developers: number;
  readonly model?: string | true;
  readonly effort?: string | true;
  readonly timeoutMinutes: number;
  /** FR-AUTO-056: failed attempts at one task before it needs the user. */
  readonly maxAttempts?: number;
  readonly yes?: boolean;
  readonly json?: boolean;
  /** FR-AUTO-040: check and show the plan, then stop before anything starts. */
  readonly dryRun?: boolean;
  /** FR-AUTO-043: commit the project first, without asking, when it isn't committed. */
  readonly commit?: boolean;
  /** FR-AUTO-060: work until every task is done or the user stops the run. */
  readonly keepGoing?: boolean;
}

interface WorkedOnTasks {
  /** FR-AUTO-057: whether someone works on the task by hand, through an open workflow change. */
  readonly isWorkedOn: (taskId: number) => boolean;
  /** Workflow states that couldn't be read. With any, every task in progress counts as worked on. */
  readonly problems: readonly string[];
}

/** FR-AUTO-057: the tasks someone works on by hand. A state that can't be read never lets the run take a task. */
async function readWorkedOnTasks(target: string): Promise<WorkedOnTasks> {
  const { states, problems } = await openWorkflowStore(target).listReadable();
  const ids = new Set(
    states.filter((state) => isOpenChange(state) && state.taskId !== null).map((state) => state.taskId as number),
  );
  return { isWorkedOn: (taskId) => problems.length > 0 || ids.has(taskId), problems };
}

/** FR-AUTO-003: skills with no SKILL.md in the project, which committing can't fix. */
function requireSkillsInstalled(target: string): void {
  const missing = AUTO_REQUIRED_SKILLS.filter((skill) =>
    skillPaths(skill).every((file) => !existsSync(path.join(target, file))),
  );
  if (missing.length > 0) {
    throw new UsageError(
      `The luseen skills ${missing.join(", ")} aren't installed. Agents work from the last commit, so run "luseen skills" and commit the result.`,
    );
  }
}

function skillPaths(skill: string): string[] {
  return SKILL_FOLDERS.map((folder) => `${folder}/${skill}/${SKILL_FILE}`);
}

/** FR-AUTO-003, FR-AUTO-043: the first failed check that committing the project fixes, or undefined. */
async function uncommittedProblem(target: string, options: GitOptions): Promise<string | undefined> {
  const repository = await readRepositoryState(target, options);
  if (!repository.isRepository) return `${target} isn't a Git repository.`;
  if (!repository.hasCommit) return "The repository has no commits yet.";
  if (repository.hasTrackedChanges) return "The working tree has uncommitted changes to tracked files.";
  const missing: string[] = [];
  for (const skill of AUTO_REQUIRED_SKILLS) {
    const paths = skillPaths(skill);
    if ((await missingFromHead(target, paths, options)).length === paths.length) missing.push(skill);
  }
  return missing.length === 0
    ? undefined
    : `The luseen skills ${missing.join(", ")} aren't committed, and agents work from the last commit.`;
}

/**
 * FR-AUTO-043: once every other check has passed, commits the project when `--commit` says so or the user agrees in
 * a terminal. A dry run never commits.
 */
async function commitIfAsked(
  problem: string,
  target: string,
  options: AutoOptions,
  context: CommandContext,
): Promise<void> {
  const refusal = `${problem} Commit the project first, or run again with --commit.`;
  // FR-AUTO-040: a dry run is refused with the run's own message.
  if (options.dryRun === true) throw new UncommittedProjectError(refusal);
  if (options.commit !== true) {
    if (!isInteractive() || options.yes === true) throw new UncommittedProjectError(refusal);
    const preview = await previewProjectCommit(target, { environment: context.environment });
    const count = `${preview.files.length} ${preview.files.length === 1 ? "file" : "files"}`;
    context.reporter.notice(
      [
        problem,
        `Committing the project would ${preview.needsRepository ? 'run "git init" and ' : ""}commit ${count}.`,
        ...(preview.keptOut.length === 0 ? [] : [`It would keep these out of Git: ${preview.keptOut.join(", ")}.`]),
      ].join("\n"),
    );
    if (!(await askToConfirm("Commit the project now?", false)))
      throw new UncommittedProjectError(`${problem} Commit the project first.`);
  }
  context.reporter.info(describeProjectCommit(await commitProject(target, context.environment)));
  const remaining = await uncommittedProblem(target, { environment: context.environment });
  if (remaining !== undefined) throw new UsageError(`${remaining} Committing the project didn't fix it.`);
}

function tasksToRun(roadmap: Roadmap, isWorkedOn: (taskId: number) => boolean): number {
  return selectRoadmapTasks(roadmap, isWorkedOn).selected.length;
}

/** FR-AUTO-034 */
async function chooseRoadmap(
  given: number | undefined,
  overview: RoadmapOverview,
  isWorkedOn: (taskId: number) => boolean,
): Promise<Roadmap> {
  if (given !== undefined) {
    const found = overview.roadmaps.find((roadmap) => roadmap.id === given);
    if (found === undefined)
      throw new UsageError(`Roadmap ${given} doesn't exist. See your roadmaps with: luseen tasks roadmaps`);
    return found;
  }
  if (overview.roadmaps.length === 0) {
    throw new UsageError("There are no roadmaps to run. Create one with the PM agent: luseen plan");
  }
  if (!isInteractive()) {
    const ids = overview.roadmaps.map((roadmap) => roadmap.id).join(", ");
    throw new UsageError(
      `Choose a roadmap with --roadmap <id>. Roadmaps: ${ids}. See them with: luseen tasks roadmaps`,
    );
  }
  const id = await chooseFrom(
    "Which roadmap should the agents run?",
    overview.roadmaps.map((roadmap) => ({
      value: roadmap.id,
      name: `#${roadmap.id} ${roadmap.title} [${roadmap.status}] - ${tasksToRun(roadmap, isWorkedOn)} tasks to run`,
    })),
  );
  return overview.roadmaps.find((roadmap) => roadmap.id === id) ?? (overview.roadmaps[0] as Roadmap);
}

function taskContexts(roadmap: Roadmap): Map<number, TaskPlace> {
  const contexts = new Map<number, TaskPlace>();
  for (const milestone of roadmap.milestones) {
    for (const task of milestone.tasks) {
      contexts.set(task.id, {
        roadmapTitle: roadmap.title,
        roadmapGoal: roadmap.goal,
        milestoneTitle: milestone.title,
        milestoneGoal: milestone.goal,
      });
    }
  }
  return contexts;
}

function agentRunner(settings: {
  model: ModelChoice;
  effort: Effort;
  timeoutMinutes: number;
  context: CommandContext;
  saveSession: (session: AgentSession) => Promise<void>;
}) {
  return async (call: AgentCall) => {
    // FR-AUTO-039: recorded before the agent starts, so a viewer can follow it while it works.
    const sessionId = randomUUID();
    const session: AgentSession = {
      sessionId,
      taskId: call.taskId,
      role: call.role,
      step: call.step,
      attempt: call.attempt,
      cwd: call.cwd,
      transcriptPath: claudeTranscriptPath(settings.context.environment, call.cwd, sessionId),
      startedAt: new Date().toISOString(),
      endedAt: null,
      exitCode: null,
      costUsd: null,
    };
    await settings.saveSession(session);
    const end = (exitCode: number | null, costUsd: number | null) =>
      settings.saveSession({ ...session, endedAt: new Date().toISOString(), exitCode, costUsd });
    let result: Awaited<ReturnType<typeof runAgent>>;
    try {
      result = await runAgent({
        cwd: call.cwd,
        prompt: call.prompt,
        model: settings.model,
        effort: settings.effort,
        ...(call.schema === undefined ? {} : { jsonSchema: toJsonSchemaObject(call.schema) }),
        ...agentTools(call.role),
        environment: settings.context.environment,
        signal: settings.context.signal,
        timeoutMs: settings.timeoutMinutes * MS_PER_MINUTE,
        sessionId,
      });
    } catch (error) {
      // The agent's failure is what the run must report, even if recording its end fails too.
      const failure = error instanceof AgentCallError ? error : undefined;
      await end(failure?.exitCode ?? null, failure?.costUsd ?? null).catch(() => undefined);
      throw error;
    }
    // The agent's work and cost count even if recording its end fails.
    await end(0, result.costUsd).catch(() => undefined);
    return {
      costUsd: result.costUsd,
      finalMessage: result.finalMessage,
      output: result.structuredOutput,
      limitReached: result.limitReached,
      permissionDenials: result.permissionDenials,
      transcriptPath: session.transcriptPath,
    };
  };
}

function taskList(target: string, roadmapId: number): AutomationPorts["tasks"] {
  const tool = projectPaths(target, undefined).tool;
  const withStore = <T>(mode: "read" | "update", use: (store: TaskStore) => T, fallback: T): T => {
    const store = openTaskStore(tool, mode);
    try {
      return store === undefined ? fallback : use(store);
    } finally {
      store?.close();
    }
  };
  const requireStore = (): TaskStore => {
    const store = openTaskStore(tool, "update");
    if (store === undefined) throw new UsageError("The task database is gone, so the run can't change it.");
    return store;
  };
  return {
    get: (id) => withStore("read", (store) => store.getTask(id), undefined),
    setStatus: (id, status) => {
      withStore("update", (store) => store.setStatus(id, status), undefined);
    },
    listRoadmap: () =>
      withStore(
        "read",
        (store) =>
          readOverview(store)
            .roadmaps.find((roadmap) => roadmap.id === roadmapId)
            ?.milestones.flatMap((milestone) => milestone.tasks) ?? [],
        [],
      ),
    // FR-AUTO-051, roadmap-planning FR-PLAN-016: the one way a task joins a milestone without luseen plan.
    add: (input: RunTaskInput) => {
      const store = requireStore();
      try {
        return store.addTask({
          title: input.title,
          description: input.description,
          ...(input.spec === null ? {} : { spec: input.spec }),
          ...(input.milestoneId === null ? {} : { milestoneId: input.milestoneId }),
          origin: input.origin,
        });
      } finally {
        store.close();
      }
    },
    hasOpenChange: async (id) => (await readWorkedOnTasks(target)).isWorkedOn(id),
    addDependency: (taskId, dependsOnId) => {
      const store = requireStore();
      try {
        store.addDependency(taskId, dependsOnId);
      } finally {
        store.close();
      }
    },
  };
}

function initialRuns(
  runnable: readonly Task[],
  blockedBefore: ReadonlyMap<number, string>,
  all: readonly Task[],
  answers: ReadonlyMap<number, UserAnswer>,
): TaskRun[] {
  return [
    ...runOrder(runnable).map((task) => {
      const answer = answers.get(task.id);
      return { ...newTaskRun(task, "waiting", null), answers: answer === undefined ? [] : [answer] };
    }),
    ...[...blockedBefore].map(([id, reason]) =>
      newTaskRun(all.find((item) => item.id === id) as Task, "skipped", reason),
    ),
  ];
}

function summary(state: RunState, reportFile: string): string {
  const lines = state.tasks.map(
    (run) =>
      `  #${run.taskId} ${run.title}: ${run.status}${run.reason === null ? "" : ` (${run.reason})`}` +
      // FR-AUTO-064: how to answer its question.
      (run.status === "needs-you" ? `. Answer with: luseen auto answer ${run.taskId} "<answer>"` : ""),
  );
  return [
    `Run ${state.runId} ${state.outcome ?? "ended"}. Branch: ${state.runBranch}`,
    ...lines,
    `Report: ${reportFile}`,
  ].join("\n");
}

/** Returns the exit code: 0 when every task is done, otherwise 1, as for `needs-you` (FR-AUTO-030). */
export async function runAutoCommand(options: AutoOptions, context: CommandContext): Promise<number> {
  const target = await projectFolder(options.dir);
  const paths = projectPaths(target, undefined);
  await checkNoRunGoing(target);
  // FR-AUTO-062
  if ((await readProjectSettings(paths.tool)).workflow === "off")
    throw new UsageError("luseen's workflow is off for this project, so no run can start. Run luseen enable first.");
  await requireClaudeCli("luseen auto", context);
  requireSkillsInstalled(target);
  const problem = await uncommittedProblem(target, { environment: context.environment });

  const store = openTaskStore(paths.tool, "read");
  const overview = readOverview(store);
  const allTasks = store?.listTasks(true) ?? [];
  store?.close();

  const worked = await readWorkedOnTasks(target);
  if (worked.problems.length > 0) {
    context.reporter.notice(
      `Tasks in progress are left alone, since luseen couldn't read every workflow change: ${worked.problems.join("; ")}`,
    );
  }
  const roadmap = await chooseRoadmap(options.roadmap, overview, worked.isWorkedOn);
  const { selected, inProgress, takenBack } = selectRoadmapTasks(roadmap, worked.isWorkedOn);
  if (selected.length === 0) {
    throw new UsageError(`Roadmap ${roadmap.id} has no open or blocked tasks to run.`);
  }
  const cycle = findRunCycle(selected, allTasks);
  if (cycle !== undefined) {
    throw new UsageError(
      `The tasks depend on each other in a cycle: ${[...cycle, cycle[0]].map((id) => `#${String(id)}`).join(" -> ")}. Fix it with luseen tasks undepend.`,
    );
  }
  if (problem !== undefined) await commitIfAsked(problem, target, options, context);
  const { runnable, blockedBefore } = planRun(selected, allTasks);
  const runId = createRunId(new Date(), (id) => isRunFolderUsed(target, id));
  const runBranch = runBranchName(runId);
  if (await branchExists(target, runBranch, { environment: context.environment })) {
    throw new UsageError(`Branch ${runBranch} already exists. Try again in a second.`);
  }

  const ordered = runOrder(runnable);
  const earlierRuns = await findEarlierRuns(target, { environment: context.environment });
  const plan = renderPlan({
    roadmap,
    runnable: ordered,
    blockedBefore,
    inProgress,
    runBranch,
    developers: options.developers,
    earlierRuns,
    maxAttempts: options.maxAttempts ?? AUTO_LIMITS.attempts.default,
    takenBack,
    keepGoing: options.keepGoing === true,
  });
  if (options.dryRun === true) {
    // The model and reasoning are checked as the run checks them, but no menu opens.
    await resolveModelAndEffort(
      {
        model: options.model === true ? undefined : options.model,
        effort: options.effort === true ? undefined : options.effort,
      },
      context,
    );
    context.reporter.result(
      options.json === true
        ? JSON.stringify({
            status: "plan",
            roadmapId: roadmap.id,
            plan,
            runnable: ordered.map((task) => task.id),
            blocked: [...blockedBefore.keys()],
          })
        : plan,
    );
    return 0;
  }
  if (options.yes !== true) {
    if (!isInteractive()) {
      throw new UsageError("Confirmation needs an interactive terminal. Use --yes to run without asking.");
    }
    context.reporter.notice(`\n${plan}\n`);
    if (!(await askToConfirm("Start the automated run?", false)))
      throw new UsageError("Cancelled. Nothing was started.");
  } else {
    context.reporter.info(plan);
  }

  const { model, effort } = await resolveModelAndEffort({ model: options.model, effort: options.effort }, context);
  const folder = runFolder(target, runId);
  const releaseLock = await acquireRunLock(target, runId);
  try {
    const files = createRunFiles(folder);
    const repository = await openRunRepository({
      target,
      runFolder: folder,
      runBranch,
      environment: context.environment,
    });
    let state: RunState = {
      runId,
      roadmapId: roadmap.id,
      roadmapTitle: roadmap.title,
      runBranch,
      startedAt: new Date().toISOString(),
      finishedAt: null,
      outcome: null,
      spentUsd: 0,
      developers: options.developers,
      model,
      effort,
      timeoutMinutes: options.timeoutMinutes,
      maxAttempts: options.maxAttempts ?? AUTO_LIMITS.attempts.default,
      limitResetsAt: null,
      tasks: initialRuns(
        runnable,
        blockedBefore,
        allTasks,
        await takeEarlierAnswers(target, new Set(runnable.map((task) => task.id))),
      ),
      skippedInProgress: inProgress.map((task) => ({ taskId: task.id, title: task.title })),
      takenBack: takenBack.map((task) => ({ taskId: task.id, title: task.title })),
      keepGoing: options.keepGoing === true,
      waiting: null,
      earlierRuns: earlierRuns.map((run) => ({ ...run, result: "waiting", reason: null })),
    };
    context.reporter.info(`Started run ${runId} on branch ${runBranch}. Progress is in ${folder}.`);
    const ports: AutomationPorts = {
      git: repository,
      runAgent: agentRunner({
        model,
        effort,
        timeoutMinutes: options.timeoutMinutes,
        context,
        saveSession: files.saveSession,
      }),
      tasks: taskList(target, roadmap.id),
      takeAnswer: (taskId) => takeRunAnswer(folder, taskId),
      pause: (ms) =>
        new Promise((resolve) => {
          // Referenced, so a --keep-going run waiting with no agent running keeps the process alive (FR-AUTO-060);
          // cleared when the run is stopped, so a stopped run exits at once.
          const onAbort = (): void => {
            clearTimeout(timer);
            resolve();
          };
          const timer = setTimeout(() => {
            context.signal.removeEventListener("abort", onAbort);
            resolve();
          }, ms);
          context.signal.addEventListener("abort", onAbort, { once: true });
        }),
      saveState: files.saveState,
      saveLog: files.saveLog,
      now: () => new Date(),
      signal: context.signal,
      docsPath: relativeDocsPath(target, paths.out),
    };
    // FR-AUTO-057: nobody works on them, so the run takes them back as open.
    for (const task of takenBack) ports.tasks.setStatus(task.id, "open");
    try {
      state = await runAutomation(
        {
          state,
          contexts: taskContexts(roadmap),
          doneBefore: new Set(allTasks.filter((task) => task.status === "done").map((task) => task.id)),
          earlierRuns,
        },
        ports,
      );
    } finally {
      await repository.close();
    }
    const reportFile = await files.saveReport(renderReport(state));
    const notification = notificationText(state);
    await notifyUser({
      ...notification,
      platform: process.platform,
      environment: context.environment,
      writeTerminal: (text) => {
        context.reporter.notice(text.trimEnd());
      },
    });
    if (options.json === true) {
      context.reporter.result(
        JSON.stringify({
          status: "success",
          outcome: state.outcome,
          runBranch: state.runBranch,
          report: reportFile,
          ...(state.outcome === "limit-reached" ? { limitResetsAt: state.limitResetsAt } : {}),
          tasks: state.tasks.map(({ taskId, title, status, branch, reason, attempt, question, waitingFor }) => ({
            taskId,
            title,
            status,
            branch,
            reason,
            attempt,
            question,
            waitingFor,
          })),
        }),
      );
    } else {
      context.reporter.result(summary(state, reportFile));
    }
    if (state.outcome === "interrupted") throw new CancelledError("The automated run was stopped.");
    return state.outcome === "completed" ? 0 : 1;
  } finally {
    await releaseLock();
  }
}

/**
 * FR-AUTO-064: saves the user's answer to a task's waiting question in the newest run that asks it. A live run starts
 * the task's next attempt with it; an ended one leaves it for the next run on the roadmap. Uses no Claude.
 */
export async function runAutoAnswerCommand(
  taskId: number,
  answer: string,
  options: { readonly dir?: string },
  context: CommandContext,
): Promise<void> {
  const target = await projectFolder(options.dir);
  const runId = await findRunWaitingForAnswer(target, taskId);
  if (runId === undefined) throw new UsageError(`No automated run has a question waiting for task #${taskId}.`);
  await saveRunAnswer(target, runId, taskId, answer);
  context.reporter.result(`Sent your answer to task #${taskId} (run ${runId}).`);
}
