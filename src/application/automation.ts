/** Runs a roadmap's tasks with developer, PM and QA agents, in dependency order (spec: automated-mode). */
import {
  boundedDiagnosis,
  boundedText,
  bringInMessage,
  buildDeveloperPrompt,
  buildDiagnosisPrompt,
  buildImplementationReviewPrompt,
  buildIntegrationPrompt,
  buildIntegrationQaPrompt,
  buildMissingWorkPrompt,
  buildPmAnswerPrompt,
  buildQaPrompt,
  buildSpecReviewPrompt,
  canAddTaskFor,
  commitMessage,
  integrationBranchName,
  taskMergeMessage,
  decideAfterAttempt,
  decideOutcome,
  dependentsOf,
  diagnosisSchema,
  idleReason,
  implementationReviewSchema,
  markWaitingFor,
  missingWorkSchema,
  newTaskRun,
  parseMissingWork,
  pmAnswerSchema,
  directWorkSchema,
  qaResultSchema,
  readyTasks,
  specReviewSchema,
  taskBranchName,
  type AgentRole,
  type AttemptRecord,
  type DeveloperStage,
  type EarlierRun,
  type EarlierRunResult,
  type IntegrationContext,
  type Diagnosis,
  type FailedAttempt,
  type FailedStep,
  type MissingWork,
  type QaResult,
  type ReplySchema,
  type RunState,
  type RunWaiting,
  type StageRounds,
  type TaskContext,
  type TaskPlace,
  type TaskRun,
} from "../core/automation.js";
import { ANSWER_POLL_MS, AUTO_LIMITS, IDLE_CHECK_MS, LIMIT_CHECK_MS } from "../core/constants/agents.js";
import { AgentCallError, CancelledError, LuseenError } from "../core/errors.js";
import { redact } from "../core/redaction.js";
import type { Task, TaskOrigin, TaskStatus } from "../core/tasks.js";

export type { AgentRole } from "../core/automation.js";

export interface AgentCall {
  readonly taskId: number;
  /** FR-AUTO-047: the attempt at the task the call is for. */
  readonly attempt: number;
  /** The step the call is for, such as `qa-2`. It also names the call's log. */
  readonly step: string;
  readonly role: AgentRole;
  readonly cwd: string;
  readonly prompt: string;
  readonly schema?: ReplySchema;
}

export interface AgentReply {
  readonly costUsd: number | null;
  readonly finalMessage: string;
  readonly output: unknown;
  /** FR-AUTO-025: Claude said a plan usage limit is reached, though this call finished. */
  readonly limitReached?: { readonly resetsAt: string | null } | null;
  /** FR-AUTO-023: the tool calls Claude Code denied the agent, such as `Bash: rm tmp.txt`. */
  readonly permissionDenials?: readonly string[];
  /** FR-AUTO-048: where Claude Code keeps the agent's transcript, for the diagnosis. */
  readonly transcriptPath?: string;
}

export type MergeResult =
  { readonly isMerged: true } | { readonly isMerged: false; readonly conflicts: readonly string[] };

/** FR-AUTO-051: a task the PM asks for, saved in the failing task's milestone. */
export interface RunTaskInput {
  readonly title: string;
  readonly description: string;
  readonly spec: string | null;
  readonly milestoneId: number | null;
  readonly origin: TaskOrigin;
}

/** Everything the run needs from outside. Only this module decides what happens; the ports carry it out. */
export interface AutomationPorts {
  readonly git: {
    createTaskWorktree(taskBranch: string): Promise<string>;
    /** Stages everything in the worktree, and returns the diff against where the task branch started. */
    diff(worktree: string, paths?: readonly string[]): Promise<string>;
    /** Commits everything in the worktree. Returns false when there was nothing to commit. */
    commitAll(worktree: string, message: string): Promise<boolean>;
    mergeIntoRun(taskBranch: string, message: string): Promise<MergeResult>;
    removeWorktree(worktree: string): Promise<void>;
    /** FR-AUTO-054: a worktree with an earlier run's branch merged but not committed, and the files that conflict. */
    startIntegration(branch: string, integrationBranch: string): Promise<{ worktree: string; conflicts: string[] }>;
    /** Commits the resolved merge, or returns the files that still have conflict markers. */
    finishIntegration(worktree: string, conflicts: readonly string[], message: string): Promise<string[]>;
  };
  readonly runAgent: (call: AgentCall) => Promise<AgentReply>;
  readonly tasks: {
    get(id: number): Task | undefined;
    setStatus(id: number, status: TaskStatus): void;
    /** The roadmap's tasks as they are now, including those added during the run (FR-AUTO-051). */
    listRoadmap(): readonly Task[];
    add(input: RunTaskInput): Task;
    /** Refuses a dependency that would make a cycle. */
    addDependency(taskId: number, dependsOnId: number): void;
    /** FR-AUTO-057: whether someone works on the task by hand: an open workflow change for it. */
    hasOpenChange(id: number): Promise<boolean>;
  };
  /** FR-AUTO-050: the user's answer to a task's question, taken once, or undefined when there's none yet. */
  readonly takeAnswer: (taskId: number) => Promise<string | undefined>;
  /** Waits, so a run with a task waiting for the user checks for answers now and then. */
  readonly pause: (ms: number) => Promise<void>;
  readonly saveState: (state: RunState) => Promise<void>;
  readonly saveLog: (name: string, text: string) => Promise<void>;
  readonly now: () => Date;
  readonly signal: AbortSignal;
  /** The documents folder, relative to the project, such as `.luseen/sdd`. */
  readonly docsPath: string;
}

export interface AutomationInput {
  readonly state: RunState;
  readonly contexts: ReadonlyMap<number, TaskPlace>;
  readonly doneBefore: ReadonlySet<number>;
  /** FR-AUTO-053: earlier runs' branches to bring in before any task starts, oldest first. */
  readonly earlierRuns?: readonly EarlierRun[];
}

/** Why a task stopped early. A plan usage limit and Ctrl+C put it back; anything unexpected blocks it. */
class TaskStop extends LuseenError {
  constructor(
    readonly status: "blocked" | "open",
    readonly reason: string,
  ) {
    super(reason);
  }
}

/** FR-AUTO-047: an attempt that failed, which a diagnosis looks into. */
class AttemptFailed extends LuseenError {
  constructor(
    readonly failedStep: FailedStep,
    readonly reason: string,
  ) {
    super(reason);
  }
}

/** What an attempt's agents left for its diagnosis (FR-AUTO-048). */
interface AttemptTrace {
  readonly logs: { name: string; text: string }[];
  readonly transcriptPaths: string[];
  readonly permissionDenials: string[];
}

interface AgentRequest<T> {
  readonly task: Task;
  readonly attempt: number;
  readonly step: string;
  readonly role: AgentRole;
  readonly cwd: string;
  readonly prompt: string;
  readonly schema?: ReplySchema<T>;
  readonly trace?: AttemptTrace;
}

type AgentOutcome<T> =
  | { readonly isOk: true; readonly value: T; readonly denials: readonly string[] }
  | { readonly isOk: false; readonly reason: string };

const NO_ROUNDS: StageRounds = { specReviews: 0, qaRuns: 0, implementationReviews: 0 };

function logName(taskId: number, attempt: number, step: string): string {
  return `task-${taskId}-${attempt > 1 ? `attempt-${attempt}-` : ""}${step}`;
}

function diagnosisLog(diagnosis: Diagnosis): string {
  return [
    `Cause: ${diagnosis.cause}`,
    `Evidence: ${diagnosis.evidence}`,
    `Fix: ${diagnosis.fix}`,
    ...(diagnosis.question === "" ? [] : [`Question: ${diagnosis.question}`]),
  ].join("\n");
}

export async function runAutomation(input: AutomationInput, ports: AutomationPorts): Promise<RunState> {
  let state = input.state;
  /** Claude Code's estimate of what the agents cost, kept in `run.json` only (FR-AUTO-027). */
  let spentUsd = 0;
  /** FR-AUTO-025: a plan usage limit is reached, so no new agent starts. */
  let isLimitReached = false;
  let limitResetsAt: string | null = null;
  const doneIds = new Set(input.doneBefore);
  const contexts = new Map(input.contexts);
  let merging: Promise<unknown> = Promise.resolve();
  /** FR-AUTO-060: a --keep-going run ends `completed` once every task of the roadmap is done, however it got done. */
  let isRoadmapDone = false;

  const save = async (): Promise<void> => {
    state = { ...state, tasks: markWaitingFor(state.tasks) };
    await ports.saveState({ ...state, spentUsd, limitResetsAt });
  };
  /** FR-AUTO-060: how many tasks were merged, and what the task was, when it stopped, to tell when to retry it. */
  let mergedCount = 0;
  const stopMarks = new Map<number, { readonly merged: number; readonly signature: string }>();
  const signatureOf = (task: Task | undefined): string =>
    JSON.stringify([task?.description ?? null, [...(task?.dependsOn ?? [])].sort((a, b) => a - b)]);
  const update = (taskId: number, change: Partial<TaskRun>): void => {
    if (change.status === "blocked" || change.status === "skipped" || change.status === "needs-you") {
      stopMarks.set(taskId, { merged: mergedCount, signature: signatureOf(ports.tasks.get(taskId)) });
    }
    state = { ...state, tasks: state.tasks.map((run) => (run.taskId === taskId ? { ...run, ...change } : run)) };
  };
  const current = (taskId: number): TaskRun | undefined => state.tasks.find((item) => item.taskId === taskId);
  const addCost = (taskId: number, costUsd: number | null): void => {
    spentUsd += costUsd ?? 0;
    update(taskId, { costUsd: (current(taskId)?.costUsd ?? 0) + (costUsd ?? 0) });
  };
  // Read through a function, because the signal can be aborted while an agent runs.
  const isStopped = (): boolean => ports.signal.aborted;
  const hasReachedLimit = (): boolean => isLimitReached;

  const limitReason = (): string =>
    `Claude's usage limit is reached${limitResetsAt === null ? "" : `; it resets ${limitResetsAt}`}.`;

  const contextFor = (task: Task): TaskContext => {
    const run = current(task.id);
    return {
      ...(contexts.get(task.id) ?? fallbackContext(task)),
      task,
      docsPath: ports.docsPath,
      attempts: run?.attempts ?? [],
      answers: run?.answers ?? [],
    };
  };

  /** Runs one agent. A plan usage limit stops the run, putting the task back, not counting a round (FR-AUTO-025). */
  const callAgent = async <T>(request: AgentRequest<T>): Promise<AgentOutcome<T>> => {
    const { task, attempt, step, role, schema, trace } = request;
    if (isStopped()) throw new TaskStop("open", "The run was stopped.");
    if (isLimitReached) throw new TaskStop("open", limitReason());
    const name = logName(task.id, attempt, step);
    let reply: AgentReply;
    try {
      reply = await ports.runAgent({
        taskId: task.id,
        attempt,
        step,
        role,
        cwd: request.cwd,
        prompt: request.prompt,
        ...(schema === undefined ? {} : { schema }),
      });
    } catch (error) {
      if (error instanceof CancelledError || isStopped()) throw new TaskStop("open", "The run was stopped.");
      if (error instanceof AgentCallError && error.isUsageLimit) {
        isLimitReached = true;
        limitResetsAt = error.resetsAt ?? limitResetsAt;
        addCost(task.id, error.costUsd);
        await ports.saveLog(name, `STOPPED: ${error.message}`);
        throw new TaskStop("open", limitReason());
      }
      addCost(task.id, error instanceof AgentCallError ? error.costUsd : null);
      const message = error instanceof Error ? error.message : String(error);
      await ports.saveLog(name, `FAILED: ${message}`);
      trace?.logs.push({ name, text: redact(`FAILED: ${message}`).text });
      return { isOk: false, reason: `The ${role} agent failed: ${message}` };
    }
    addCost(task.id, reply.costUsd);
    // The call's own work counts; the limit only stops the agents after it.
    if (reply.limitReached !== undefined && reply.limitReached !== null) {
      isLimitReached = true;
      limitResetsAt = reply.limitReached.resetsAt ?? limitResetsAt;
    }
    const denials = reply.permissionDenials ?? [];
    const log = [
      reply.finalMessage,
      "",
      JSON.stringify(reply.output ?? null),
      ...(denials.length === 0 ? [] : ["", "Denied by Claude Code:", ...denials.map((denied) => `- ${denied}`)]),
    ].join("\n");
    await ports.saveLog(name, log);
    trace?.logs.push({ name, text: redact(log).text });
    trace?.permissionDenials.push(...denials);
    if (reply.transcriptPath !== undefined) trace?.transcriptPaths.push(reply.transcriptPath);
    await save();
    if (schema === undefined) return { isOk: true, value: undefined as T, denials };
    const parsed = schema.safeParse(reply.output);
    if (!parsed.success) return { isOk: false, reason: `The ${role} agent's reply wasn't a valid verdict.` };
    return { isOk: true, value: parsed.data, denials };
  };

  /**
   * FR-AUTO-023: a step whose agent couldn't do its work, or was denied a tool, runs again without counting a
   * round, up to 3 times in a row. After that, its last problem is the rejected round's reason.
   */
  const callStep = async <T>(request: AgentRequest<T>): Promise<AgentOutcome<T>> => {
    for (let rerun = 0; ; rerun += 1) {
      const step = rerun === 0 ? request.step : `${request.step}-rerun-${rerun}`;
      const reply = await callAgent({ ...request, step });
      if (reply.isOk && reply.denials.length === 0) return reply;
      if (rerun >= AUTO_LIMITS.stepReruns) {
        const denied = reply.isOk ? reply.denials : [];
        return {
          isOk: false,
          reason: reply.isOk ? `Claude Code denied the ${request.role} agent: ${denied.join("; ")}` : reply.reason,
        };
      }
    }
  };

  const addRound = (taskId: number, stage: keyof StageRounds): number => {
    const before = current(taskId)?.rounds ?? NO_ROUNDS;
    const rounds = { ...before, [stage]: before[stage] + 1 };
    update(taskId, { rounds });
    return rounds[stage];
  };

  const limitReached = (failedStep: FailedStep, stage: string, reason: string): AttemptFailed =>
    new AttemptFailed(failedStep, `Stopped after ${AUTO_LIMITS.roundsPerStage} ${stage}. Last: ${reason}`);

  /** One attempt at a task, through spec, implementation, QA and the PM's review (FR-AUTO-019 to FR-AUTO-024). */
  const runAttempt = async (
    task: Task,
    attempt: number,
    worktree: string,
    trace: AttemptTrace,
  ): Promise<readonly string[]> => {
    const context = contextFor(task);
    const developerRole: AgentRole = task.role === "devops" ? "devops" : "developer";
    const call = <T>(step: string, role: AgentRole, prompt: string, schema?: ReplySchema<T>) =>
      callStep<T>({
        task,
        attempt,
        step,
        role,
        cwd: worktree,
        prompt,
        trace,
        ...(schema === undefined ? {} : { schema }),
      });
    const develop = (step: string, stage: DeveloperStage) =>
      call(step, developerRole, buildDeveloperPrompt(context, stage));

    // FR-AUTO-063: with the workflow off, the developer's own "done" is the only step before the merge.
    if (task.workflow === "off") {
      let workFeedback: string | null = null;
      for (let round = 1; ; round += 1) {
        const worked = await call(
          `work-${round}`,
          developerRole,
          buildDeveloperPrompt(context, { kind: "direct", feedback: workFeedback }),
          directWorkSchema,
        );
        if (worked.isOk && worked.value.result === "done") return [];
        const reason: string = worked.isOk ? worked.value.summary : worked.reason;
        if (round >= AUTO_LIMITS.roundsPerStage) throw limitReached("work", "work rounds", reason);
        workFeedback = reason;
      }
    }

    // Spec, approved by the PM before any implementation (FR-AUTO-019, FR-AUTO-020).
    let feedback: string | null = null;
    for (;;) {
      const round = addRound(task.id, "specReviews");
      const developed = await develop(`spec-${round}`, { kind: "spec", feedback });
      let rejection: string;
      if (developed.isOk) {
        const specDiff = await ports.git.diff(worktree, [ports.docsPath]);
        const review = await call(
          `spec-review-${round}`,
          "pm",
          buildSpecReviewPrompt(context, specDiff),
          specReviewSchema,
        );
        if (review.isOk && review.value.verdict === "approve") break;
        rejection = review.isOk ? review.value.feedback : review.reason;
      } else {
        rejection = developed.reason;
      }
      if (round >= AUTO_LIMITS.roundsPerStage) throw limitReached("spec-review", "spec reviews", rejection);
      feedback = rejection;
    }

    let stage: DeveloperStage = { kind: "implement" };
    for (let step = 1; ; step += 1) {
      const developed = await develop(`implement-${step}`, stage);
      if (!developed.isOk) {
        const runs = addRound(task.id, "qaRuns");
        if (runs >= AUTO_LIMITS.roundsPerStage) throw limitReached("qa", "QA runs", developed.reason);
        continue;
      }
      const qaRun = addRound(task.id, "qaRuns");
      const qa = await call(`qa-${qaRun}`, "qa", buildQaPrompt(context), qaResultSchema);
      if (!qa.isOk || qa.value.result === "fail") {
        const failed: QaResult = qa.isOk ? qa.value : { result: "fail", failures: [], summary: qa.reason };
        if (qaRun >= AUTO_LIMITS.roundsPerStage) {
          const failures = failed.failures.map((item) => `${item.testCase}: ${item.output}`).join("; ");
          throw limitReached("qa", "QA runs", `${failures === "" ? "" : `${failures}. `}${failed.summary}`);
        }
        stage = { kind: "fix-qa", qa: failed };
        continue;
      }
      const reviewRound = addRound(task.id, "implementationReviews");
      const review = await call(
        `review-${reviewRound}`,
        "pm",
        buildImplementationReviewPrompt(context, await ports.git.diff(worktree), qa.value),
        implementationReviewSchema,
      );
      if (review.isOk && review.value.verdict === "approve") return review.value.requirementIds;
      const rejection = review.isOk ? review.value.feedback : review.reason;
      if (reviewRound >= AUTO_LIMITS.roundsPerStage) {
        throw limitReached("review", "implementation reviews", rejection);
      }
      stage = { kind: "fix-review", feedback: rejection };
    }
  };

  /** Merges one task at a time, so the run branch is never merged into twice at once (FR-AUTO-013). */
  const mergeTask = (task: Task, branch: string, worktree: string, requirementIds: readonly string[]) => {
    const merged = merging.then(async () => {
      await ports.git.commitAll(worktree, commitMessage(task, requirementIds, false));
      return ports.git.mergeIntoRun(branch, taskMergeMessage(task));
    });
    merging = merged.catch(() => undefined);
    return merged;
  };

  const skipDependents = (taskId: number): void => {
    for (const id of dependentsOf(
      taskId,
      state.tasks.map((run) => ({ id: run.taskId, dependsOn: run.dependsOn })),
    )) {
      if (current(id)?.status === "waiting") {
        update(id, { status: "skipped", reason: `Blocked by task #${taskId}, which didn't finish.` });
      }
    }
  };

  /** FR-AUTO-050: the task waits for the user's answer; the run goes on with the tasks that don't need it. */
  const askUser = (taskId: number, question: string): void => {
    const asked = boundedText(question);
    update(taskId, { status: "needs-you", question: asked, reason: boundedText(`Needs your answer: ${asked}`) });
    ports.tasks.setStatus(taskId, "blocked");
  };

  /** Back in the queue for a new attempt, once what it depends on is done. */
  const requeue = (taskId: number, dependsOn?: readonly number[]): void => {
    update(taskId, { status: "waiting", ...(dependsOn === undefined ? {} : { dependsOn }) });
    ports.tasks.setStatus(taskId, "open");
  };

  /** FR-AUTO-048: up to 3 reruns when the diagnosis fails or isn't valid; null when none came back. */
  const diagnose = async (task: Task, attempt: number, worktree: string, failed: FailedAttempt) => {
    const prompt = buildDiagnosisPrompt(contextFor(task), failed);
    for (let run = 1; run <= AUTO_LIMITS.diagnosisReruns + 1; run += 1) {
      const step = `diagnosis-${run}`;
      const reply = await callAgent({
        task,
        attempt,
        step,
        role: "diagnosis",
        cwd: worktree,
        prompt,
        schema: diagnosisSchema,
      });
      if (reply.isOk) {
        const diagnosis = boundedDiagnosis(reply.value);
        await ports.saveLog(logName(task.id, attempt, step), diagnosisLog(diagnosis));
        return diagnosis;
      }
    }
    return null;
  };

  /** FR-AUTO-051: links the failing task to the task that does its missing work, or says why it can't. */
  const applyMissingWork = (task: Task, work: MissingWork): "applied" | "invalid" | "limit" => {
    const run = current(task.id);
    if (run === undefined) return "invalid";
    if (work.kind === "existing") {
      // Only a task of this roadmap that no one else is working on (code review runs 2 and 3): this run's own
      // in-progress tasks, such as a DevOps task the PM added for another task, may be named.
      const existing = ports.tasks.listRoadmap().find((item) => item.id === work.taskId);
      const isWorkedOnElsewhere = existing?.status === "in-progress" && current(existing.id)?.status !== "running";
      if (existing === undefined || existing.id === task.id || isWorkedOnElsewhere) return "invalid";
      try {
        ports.tasks.addDependency(task.id, existing.id);
      } catch {
        // A dependency that would make a cycle isn't work this task can wait for, so the PM is asked again.
        return "invalid";
      }
      if (existing.status === "done") doneIds.add(existing.id);
      else if (current(existing.id) === undefined) {
        contexts.set(existing.id, contexts.get(task.id) ?? fallbackContext(task));
        state = { ...state, tasks: [newTaskRun(existing, "waiting", null), ...state.tasks] };
      }
      requeue(task.id, [...new Set([...run.dependsOn, existing.id])]);
      return "applied";
    }
    if (!canAddTaskFor(task.id, state.tasks)) return "limit";
    const added = ports.tasks.add({
      title: work.title,
      description: work.description,
      spec: work.spec,
      milestoneId: task.milestoneId,
      origin: { addedBy: "auto-run", addedInRun: state.runId, addedForTask: task.id, role: work.role },
    });
    ports.tasks.addDependency(task.id, added.id);
    contexts.set(added.id, contexts.get(task.id) ?? fallbackContext(task));
    // First in the run, so it starts before every task waiting for it.
    state = { ...state, tasks: [newTaskRun(added, "waiting", null, task.id), ...state.tasks] };
    requeue(task.id, [...run.dependsOn, added.id]);
    return "applied";
  };

  /** FR-AUTO-051: the PM names or adds the task that does the missing work, asked again up to 3 times. */
  const addMissingWork = async (task: Task, attempt: number, worktree: string, diagnosis: Diagnosis) => {
    for (let run = 1; run <= AUTO_LIMITS.missingWorkReruns + 1; run += 1) {
      const reply = await callAgent({
        task,
        attempt,
        step: `missing-work-${run}`,
        role: "pm",
        cwd: worktree,
        prompt: buildMissingWorkPrompt(contextFor(task), diagnosis, ports.tasks.listRoadmap()),
        schema: missingWorkSchema,
      });
      const work = reply.isOk ? parseMissingWork(reply.value) : undefined;
      if (work === undefined) continue;
      const outcome = applyMissingWork(task, work);
      if (outcome === "applied") return;
      if (outcome === "limit") break;
    }
    // FR-AUTO-051: no task could be added, so the task tries again with the diagnosis's fix instead of asking.
    requeue(task.id);
  };

  /**
   * FR-AUTO-059: the PM answers the question in the user's place, and the task gets a new set of attempts with it. The
   * task asks the user only when the PM has answered 3 times already, or gives no valid answer in 3 tries.
   */
  const answerByPm = async (task: Task, attempt: number, worktree: string, question: string): Promise<void> => {
    const run = current(task.id);
    const pmAnswers = run?.answers.filter((answer) => answer.by === "pm").length ?? 0;
    if (run === undefined || pmAnswers >= AUTO_LIMITS.pmAnswersPerTask) {
      askUser(task.id, question);
      return;
    }
    const prompt = buildPmAnswerPrompt(contextFor(task), question, ports.tasks.listRoadmap());
    for (let tryNumber = 1; tryNumber <= AUTO_LIMITS.pmAnswerTries; tryNumber += 1) {
      const reply = await callAgent({
        task,
        attempt,
        step: `pm-answer-${pmAnswers + 1}${tryNumber > 1 ? `-rerun-${tryNumber - 1}` : ""}`,
        role: "pm",
        cwd: worktree,
        prompt,
        schema: pmAnswerSchema,
      });
      if (!reply.isOk) continue;
      const given = {
        question: boundedText(question),
        answer: boundedText(reply.value.answer),
        afterAttempt: attempt,
        by: "pm" as const,
      };
      update(task.id, { answers: [...(current(task.id)?.answers ?? []), given] });
      requeue(task.id);
      return;
    }
    askUser(task.id, question);
  };

  /** FR-AUTO-047: keeps the work as WIP, finds out why, and decides what happens next. */
  const failAttempt = async (
    task: Task,
    attempt: number,
    worktree: string,
    failure: AttemptFailed,
    trace: AttemptTrace,
  ): Promise<void> => {
    const run = current(task.id);
    const branch = run?.branch ?? taskBranchName(state.runId, task.id, attempt);
    // A diff or WIP commit that fails leaves the diagnosis less to read, but mustn't stop the attempt being recorded.
    const diff = await ports.git.diff(worktree).catch(() => "");
    // Unapproved work stays on the attempt's own branch only (FR-AUTO-015, FR-AUTO-031).
    await ports.git.commitAll(worktree, commitMessage(task, [], true)).catch(() => false);
    const record: AttemptRecord = {
      number: attempt,
      branch,
      failedStep: failure.failedStep,
      reason: boundedText(failure.reason),
      rounds: run?.rounds ?? NO_ROUNDS,
      permissionDenials: trace.permissionDenials.map(boundedText),
      diagnosis: null,
    };
    const earlier = run?.attempts ?? [];
    // Saved before the diagnosis, so the attempt is recorded even when the run stops during it (code review run 1).
    update(task.id, { attempts: [...earlier, record], reason: record.reason });
    await save();
    const diagnosis = await diagnose(task, attempt, worktree, {
      number: attempt,
      branch,
      failedStep: failure.failedStep,
      reason: failure.reason,
      permissionDenials: trace.permissionDenials,
      logs: trace.logs,
      transcriptPaths: trace.transcriptPaths,
      diff,
    });
    update(task.id, { attempts: [...earlier, { ...record, diagnosis }] });
    const after = current(task.id);
    const decision = after === undefined ? { kind: "retry" as const } : decideAfterAttempt(after, state.maxAttempts);
    if (decision.kind === "needs-user") await answerByPm(task, attempt, worktree, decision.question);
    else if (decision.kind === "luseen-problem") {
      // FR-AUTO-055: the user can't change luseen, so nothing is asked; the rest of the roadmap goes on.
      update(task.id, { status: "blocked", reason: decision.reason });
      ports.tasks.setStatus(task.id, "blocked");
      skipDependents(task.id);
    } else if (decision.kind === "missing-work") await addMissingWork(task, attempt, worktree, decision.diagnosis);
    else requeue(task.id);
  };

  /** FR-AUTO-059: an answer the user gave to a task the PM answered is used in place of the PM's from now on. */
  const takeUserAnswerInPmPlace = async (taskId: number): Promise<void> => {
    const run = current(taskId);
    const latest = run?.answers.at(-1);
    if (run === undefined || latest?.by !== "pm") return;
    const answer = await ports.takeAnswer(taskId);
    if (answer === undefined || answer.trim() === "") return;
    const given = { question: latest.question, answer, afterAttempt: run.attempts.length, by: "user" as const };
    update(taskId, { answers: [...run.answers, given] });
  };

  const startTask = async (taskId: number): Promise<void> => {
    const task = ports.tasks.get(taskId);
    // The task list can change during a run, so each task is read again before it starts. One set in progress with
    // no open workflow change has nobody working on it, so it starts (FR-AUTO-057).
    const isFree =
      task !== undefined &&
      (task.status === "open" ||
        task.status === "blocked" ||
        (task.status === "in-progress" && !(await ports.tasks.hasOpenChange(taskId))));
    if (task?.status === "done") {
      // Finished outside the run, such as by hand: what waits for it can go on (FR-AUTO-001).
      doneIds.add(taskId);
      update(taskId, { status: "done", reason: "Done outside this run." });
      await save();
      return;
    }
    if (task === undefined || !isFree) {
      update(taskId, { status: "skipped", reason: "It was removed or changed while the run was going." });
      skipDependents(taskId);
      await save();
      return;
    }
    await takeUserAnswerInPmPlace(taskId);
    const attempt = (current(taskId)?.attempt ?? 0) + 1;
    const branch = taskBranchName(state.runId, taskId, attempt);
    update(taskId, { status: "running", branch, rounds: NO_ROUNDS, attempt, reason: null, question: null });
    ports.tasks.setStatus(taskId, "in-progress");
    await save();
    const worktree = await ports.git.createTaskWorktree(branch);
    const trace: AttemptTrace = { logs: [], transcriptPaths: [], permissionDenials: [] };
    try {
      let requirementIds: readonly string[];
      try {
        requirementIds = await runAttempt(task, attempt, worktree, trace);
        const merged = await mergeTask(task, branch, worktree, requirementIds);
        if (!merged.isMerged) {
          throw new AttemptFailed("merge", `Merging into the run branch conflicted in: ${merged.conflicts.join(", ")}`);
        }
      } catch (error) {
        if (!(error instanceof AttemptFailed)) throw error;
        await failAttempt(task, attempt, worktree, error, trace);
        return;
      }
      doneIds.add(taskId);
      mergedCount += 1;
      update(taskId, { status: "done", requirementIds, reason: null });
      ports.tasks.setStatus(taskId, "done");
    } catch (error) {
      const stop =
        error instanceof TaskStop
          ? error
          : new TaskStop(isStopped() ? "open" : "blocked", error instanceof Error ? error.message : String(error));
      // Unapproved work stays on the task branch only (FR-AUTO-015, FR-AUTO-031).
      await ports.git.commitAll(worktree, commitMessage(task, [], true)).catch(() => false);
      update(taskId, { status: stop.status, reason: stop.reason });
      ports.tasks.setStatus(taskId, stop.status);
      if (stop.status === "blocked") skipDependents(taskId);
    } finally {
      await ports.git.removeWorktree(worktree);
      await save();
    }
  };

  /** FR-AUTO-050: a task the user answered gets a new attempt, with the answer, in this run. */
  const takeAnswers = async (): Promise<void> => {
    for (const run of state.tasks.filter((item) => item.status === "needs-you")) {
      const answer = await ports.takeAnswer(run.taskId);
      if (answer === undefined || answer.trim() === "") continue;
      const given = { question: run.question ?? "", answer, afterAttempt: run.attempts.length };
      update(run.taskId, { status: "waiting", question: null, reason: null, answers: [...run.answers, given] });
      await save();
    }
  };

  /** An earlier run's integration, worked on by agents like a task with ID 0 (FR-AUTO-054). */
  const integrationTask = (earlier: EarlierRun): Task => ({
    id: 0,
    title: `Bring in run ${earlier.runId}`,
    description: null,
    status: "in-progress",
    milestoneId: null,
    spec: null,
    dependsOn: [],
    createdAt: state.startedAt,
    updatedAt: state.startedAt,
    addedBy: "auto-run",
    addedInRun: state.runId,
    addedForTask: null,
    role: "developer",
    workflow: "on",
    qa: "ask",
  });

  const setEarlierRun = (runId: string, change: Partial<EarlierRunResult>): void => {
    state = {
      ...state,
      earlierRuns: (state.earlierRuns ?? []).map((run) => (run.runId === runId ? { ...run, ...change } : run)),
    };
  };

  /**
   * FR-AUTO-054: a developer resolves the conflicts, QA runs the checks, and luseen commits the merge. Each failed
   * attempt's reason is given to the next one. Returns null when it's integrated, or why it couldn't be.
   */
  const integrate = async (earlier: EarlierRun, message: string): Promise<string | null> => {
    const task = integrationTask(earlier);
    let feedback: string | null = null;
    for (let attempt = 1; attempt <= AUTO_LIMITS.integrationAttempts; attempt += 1) {
      const branch = integrationBranchName(state.runId, earlier.runId, attempt);
      const { worktree, conflicts } = await ports.git.startIntegration(earlier.branch, branch);
      const context: IntegrationContext = { earlier, runBranch: state.runBranch, conflicts, feedback };
      const request = { task, attempt, cwd: worktree };
      try {
        const developed = await callStep({
          ...request,
          step: `integrate-${earlier.runId}`,
          role: "developer",
          prompt: buildIntegrationPrompt(context),
        });
        if (!developed.isOk) {
          feedback = developed.reason;
          continue;
        }
        let unresolved: string[];
        try {
          unresolved = await ports.git.finishIntegration(worktree, conflicts, message);
        } catch (error) {
          // A merge Git couldn't start or commit leaves this earlier run out, but never stops the run (FR-AUTO-054).
          feedback = error instanceof Error ? error.message : String(error);
          continue;
        }
        if (unresolved.length > 0) {
          feedback = `These files still had conflict markers, or weren't written: ${unresolved.join(", ")}`;
          continue;
        }
        const qa = await callStep({
          ...request,
          step: `integrate-${earlier.runId}-qa`,
          role: "qa",
          prompt: buildIntegrationQaPrompt(context),
          schema: qaResultSchema,
        });
        if (!qa.isOk || qa.value.result === "fail") {
          feedback = qa.isOk
            ? [...qa.value.failures.map((item) => `${item.testCase}: ${item.output}`), qa.value.summary].join("; ")
            : qa.reason;
          continue;
        }
        const merged = await ports.git.mergeIntoRun(branch, message);
        if (merged.isMerged) return null;
        feedback = `Merging into the run branch conflicted in: ${merged.conflicts.join(", ")}`;
      } finally {
        await ports.git.removeWorktree(worktree);
      }
    }
    return boundedText(feedback ?? "It couldn't be integrated.");
  };

  /** Waits, ending early when the user stops the run. */
  const rest = (ms: number): Promise<void> =>
    isStopped()
      ? Promise.resolve()
      : new Promise((resolve) => {
          const onAbort = (): void => {
            resolve();
          };
          ports.signal.addEventListener("abort", onAbort, { once: true });
          void ports.pause(ms).then(() => {
            ports.signal.removeEventListener("abort", onAbort);
            resolve();
          });
        });

  const setWaiting = async (waiting: RunWaiting | null): Promise<void> => {
    const before = state.waiting ?? null;
    if (before?.reason === waiting?.reason && before?.until === waiting?.until) return;
    state = { ...state, waiting };
    await save();
  };

  /** FR-AUTO-061: no agent starts until the usage limit resets; then the tasks it put back go on. */
  const waitForLimit = async (): Promise<void> => {
    const resetsAt = limitResetsAt === null ? Number.NaN : Date.parse(limitResetsAt);
    const nowMs = ports.now().getTime();
    // A reset time that's unknown, or already past while Claude still refuses, waits a while, so no agent restarts at once.
    const untilMs = Number.isNaN(resetsAt) || resetsAt <= nowMs ? nowMs + LIMIT_CHECK_MS : resetsAt;
    await setWaiting({
      reason: `Claude's usage limit is reached. The run goes on when it resets.`,
      until: new Date(untilMs).toISOString(),
    });
    while (!isStopped() && ports.now().getTime() < untilMs) {
      await rest(Math.min(IDLE_CHECK_MS, Math.max(untilMs - ports.now().getTime(), 0)));
    }
    if (isStopped()) return;
    isLimitReached = false;
    limitResetsAt = null;
    await setWaiting(null);
    await bringInEarlierRuns();
  };

  /**
   * FR-AUTO-060: reads the roadmap again. New and reopened tasks join the run; tasks put back go on; a task that
   * stopped gets a new set of attempts once something changed since. Returns true when every task is done.
   */
  const refreshRoadmap = async (): Promise<boolean> => {
    const roadmap = ports.tasks.listRoadmap();
    for (const task of roadmap.filter((item) => item.status === "done")) {
      doneIds.add(task.id);
      // Finished outside the run, such as by hand: it's never worked on again (FR-AUTO-001).
      const run = current(task.id);
      if (run !== undefined && run.status !== "done" && run.status !== "running") {
        update(task.id, { status: "done", reason: "Done outside this run." });
      }
    }
    if (roadmap.length > 0 && roadmap.every((task) => task.status === "done")) return true;
    for (const task of roadmap) {
      const run = current(task.id);
      if (run?.status === "running" || task.status === "done") continue;
      // Someone works on it by hand: the run leaves it alone and never changes its status (FR-AUTO-057).
      if (task.status === "in-progress" && (await ports.tasks.hasOpenChange(task.id))) continue;
      // Left in progress by hand and nobody works on it now: taken back, and retried like a changed task.
      const isTakenBack = task.status === "in-progress";
      if (isTakenBack) takeBack(task);
      if (run === undefined) {
        contexts.set(task.id, contexts.get(task.id) ?? fallbackContext(task));
        state = { ...state, tasks: [...state.tasks, newTaskRun(task, "waiting", null, task.addedForTask)] };
        continue;
      }
      if (run.status === "done") {
        // Done in this run, then set open again in the task list: it's new work, so the run takes it in again.
        doneIds.delete(task.id);
        update(task.id, { status: "waiting", dependsOn: task.dependsOn, reason: null, retriedAfter: run.attempt });
        continue;
      }
      if (run.status === "open" || run.status === "skipped") {
        // Put back by a limit, or skipped: it starts once what it waits for is done.
        update(task.id, { status: "waiting", dependsOn: task.dependsOn, reason: null });
        continue;
      }
      if (run.status !== "blocked" && run.status !== "needs-you") continue;
      const mark = stopMarks.get(task.id);
      const hasChanged =
        isTakenBack || mark === undefined || mark.merged < mergedCount || mark.signature !== signatureOf(task);
      if (!hasChanged) continue;
      update(task.id, {
        status: "waiting",
        dependsOn: task.dependsOn,
        reason: null,
        question: null,
        retriedAfter: run.attempt,
      });
      ports.tasks.setStatus(task.id, "open");
    }
    return false;
  };

  /** FR-AUTO-057: a task left in progress that nobody works on joins the run as open, and the report says so. */
  const takeBack = (task: Task): void => {
    ports.tasks.setStatus(task.id, "open");
    const takenBack = state.takenBack ?? [];
    if (takenBack.some((item) => item.taskId === task.id)) return;
    state = { ...state, takenBack: [...takenBack, { taskId: task.id, title: task.title }] };
  };

  /** FR-AUTO-053: the work of earlier runs, brought onto the run branch by luseen before any task starts. */
  const bringInEarlierRuns = async (): Promise<void> => {
    for (const earlier of input.earlierRuns ?? []) {
      if (isStopped() || isLimitReached) return;
      // FR-AUTO-061: after waiting for a usage limit, only the runs not brought in yet are tried again.
      const saved = (state.earlierRuns ?? []).find((run) => run.runId === earlier.runId);
      if (saved !== undefined && saved.result !== "waiting") continue;
      const message = bringInMessage(earlier);
      const merged = await ports.git.mergeIntoRun(earlier.branch, message);
      if (merged.isMerged) {
        setEarlierRun(earlier.runId, { result: "merged", reason: null });
      } else {
        let reason: string | null;
        try {
          reason = await integrate(earlier, message);
        } catch (error) {
          // A stop or a usage limit ends the run; it isn't integrated, and no task starts.
          if (error instanceof TaskStop) return;
          throw error;
        }
        setEarlierRun(
          earlier.runId,
          reason === null
            ? { result: "integrated", reason: null }
            : { result: "left-out", reason: `Its conflicts couldn't be resolved: ${reason}` },
        );
      }
      await save();
    }
  };

  await save();
  await bringInEarlierRuns();
  const running = new Map<number, Promise<void>>();
  for (;;) {
    const canStartMore = !isStopped() && !isLimitReached;
    if (canStartMore) {
      for (const run of readyTasks(state.tasks, doneIds, state.developers - running.size)) {
        update(run.taskId, { status: "running" });
        running.set(
          run.taskId,
          startTask(run.taskId).finally(() => running.delete(run.taskId)),
        );
      }
    }
    if (running.size > 0) {
      const isAnyAsking = state.tasks.some((run) => run.status === "needs-you");
      await Promise.race([...running.values(), ...(isAnyAsking ? [ports.pause(ANSWER_POLL_MS)] : [])]);
      if (isAnyAsking && canStartMore) await takeAnswers();
      continue;
    }
    // FR-AUTO-060: without --keep-going, or once stopped, the run ends when nothing is running.
    if (state.keepGoing !== true || isStopped()) break;
    // Read through a function: agents running in other tasks set it.
    if (hasReachedLimit()) {
      await waitForLimit();
      continue;
    }
    await takeAnswers();
    if (await refreshRoadmap()) {
      isRoadmapDone = true;
      break;
    }
    if (readyTasks(state.tasks, doneIds, 1).length > 0) {
      await setWaiting(null);
      continue;
    }
    await setWaiting({ reason: idleReason(state.tasks), until: null });
    await rest(IDLE_CHECK_MS);
  }
  if (state.waiting !== undefined && state.waiting !== null) state = { ...state, waiting: null };

  // Tasks that never started keep their status in the task list. Those waiting for an answer keep waiting.
  const wasCutShort = isStopped() || isLimitReached;
  state = { ...state, tasks: markWaitingFor(state.tasks) };
  for (const run of state.tasks.filter((item) => item.status === "waiting")) {
    if (run.waitingFor !== null && !wasCutShort) {
      update(run.taskId, { reason: `Waiting for task #${run.waitingFor}, which needs your answer.` });
      continue;
    }
    update(run.taskId, {
      status: wasCutShort ? "open" : "skipped",
      reason: wasCutShort ? "The run ended before it started." : "Its dependencies didn't finish.",
    });
  }
  state = {
    ...state,
    spentUsd,
    limitResetsAt,
    finishedAt: ports.now().toISOString(),
    outcome: isRoadmapDone ? "completed" : decideOutcome(state.tasks, isStopped(), isLimitReached),
  };
  await ports.saveState(state);
  return state;
}

function fallbackContext(task: Task): TaskPlace {
  return { roadmapTitle: "", roadmapGoal: null, milestoneTitle: `#${task.milestoneId ?? "none"}`, milestoneGoal: null };
}
