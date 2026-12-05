/** Running a roadmap with developer, PM and QA agents, with no human (spec: automated-mode). */
import { z } from "zod";
import { devopsInstructions } from "./agent-skills.js";
import {
  AUTO_AGENT_DENIED_TOOLS,
  AUTO_BRANCH_PREFIX,
  AUTO_FOLDER,
  AUTO_LIMITS,
  AUTO_REASON_MAX_CHARS,
  DIAGNOSIS_LOG_MAX_CHARS,
  FIRST_RUN_ID_SUFFIX,
  MAX_REVIEW_DIFF_CHARS,
  READ_ONLY_TOOLS,
  REVIEW_WORKTREE_NAME,
  RUN_ID_FIELD_DIGITS,
  RUN_LOGS_FOLDER,
  RUN_WORKTREES_FOLDER,
  WIP_COMMIT_MARKER,
  WORKTREE_AGENT_ALLOWED_TOOLS,
  WRITING_TOOLS,
} from "./constants/agents.js";
import { redact } from "./redaction.js";
import {
  findCycle,
  specNameSchema,
  TASK_ROLES,
  textSchema,
  titleSchema,
  type Roadmap,
  type Task,
  type TaskRole,
} from "./tasks.js";

export const RUN_OUTCOMES = ["completed", "partial", "needs-you", "limit-reached", "interrupted"] as const;
export type RunOutcome = (typeof RUN_OUTCOMES)[number];

/**
 * `open` is a task put back for a later run, after a plan usage limit was reached or the run was stopped.
 * `needs-you` is a task waiting for the user's answer (FR-AUTO-050); it's `blocked` in the task list.
 */
export type TaskRunStatus = "waiting" | "running" | "done" | "blocked" | "skipped" | "open" | "needs-you";

/** FR-AUTO-048 */
export const DIAGNOSIS_CAUSES = [
  "environment",
  "permissions",
  "spec",
  "implementation",
  "tests",
  "dependency",
  "needs-user",
] as const;
export type DiagnosisCause = (typeof DIAGNOSIS_CAUSES)[number];

/** The step an attempt failed at (FR-AUTO-047). */
export type FailedStep = "spec-review" | "qa" | "review" | "merge" | "work";

export const diagnosisSchema = z.object({
  cause: z.enum(DIAGNOSIS_CAUSES),
  evidence: z.string(),
  fix: z.string(),
  /** For `needs-user`, the concrete question for the user; otherwise empty. */
  question: z.string(),
  /** For `permissions`, whether luseen's own tool settings denied what the work needs. */
  isCausedByLuseen: z.boolean(),
});
export type Diagnosis = z.infer<typeof diagnosisSchema>;

/** FR-AUTO-047: one failed attempt at a task, and why. Every text is redacted and cut (FR-AUTO-048). */
export interface AttemptRecord {
  readonly number: number;
  readonly branch: string;
  readonly failedStep: FailedStep;
  readonly reason: string;
  readonly rounds: StageRounds;
  readonly permissionDenials: readonly string[];
  /** Null when no valid diagnosis came back after its reruns, which makes the task need the user. */
  readonly diagnosis: Diagnosis | null;
}

/** FR-AUTO-050: the user's answer to a task's question, given after attempt `afterAttempt`. */
export interface UserAnswer {
  readonly question: string;
  readonly answer: string;
  readonly afterAttempt: number;
  /** FR-AUTO-059: `pm` when the PM answered in the user's place. Missing in older runs' files, meaning the user. */
  readonly by?: "user" | "pm";
}

/** FR-AUTO-059: what the PM answers in the user's place. */
export const pmAnswerSchema = z.object({ answer: z.string().min(1) });

export interface StageRounds {
  readonly specReviews: number;
  readonly qaRuns: number;
  readonly implementationReviews: number;
}

export interface TaskRun {
  readonly taskId: number;
  readonly title: string;
  readonly dependsOn: readonly number[];
  readonly status: TaskRunStatus;
  /** The latest attempt's task branch. */
  readonly branch: string | null;
  /** The latest attempt's rounds (FR-AUTO-024). */
  readonly rounds: StageRounds;
  readonly costUsd: number;
  readonly reason: string | null;
  readonly requirementIds: readonly string[];
  /** FR-AUTO-052: `devops` tasks are worked on by the DevOps agent. */
  readonly role: TaskRole;
  /** FR-AUTO-047: the latest attempt's number, 0 before the first starts. */
  readonly attempt: number;
  readonly attempts: readonly AttemptRecord[];
  /** FR-AUTO-050: what the task asks the user, while its status is `needs-you`. */
  readonly question: string | null;
  readonly answers: readonly UserAnswer[];
  /** FR-AUTO-008: the task needing the user that this waiting task waits for, directly or not. */
  readonly waitingFor: number | null;
  /** FR-AUTO-051: the failing task the PM added this task for in this run, or null. */
  readonly addedForTask: number | null;
  /** FR-AUTO-060: the attempt after which the task got a new set of attempts. Missing means none. */
  readonly retriedAfter?: number;
  /** FR-AUTO-063: the task's workflow is off, so it runs without spec review, QA or reviews. Missing means on. */
  readonly isWorkflowOff?: boolean;
}

/** A task's place in a run, before any attempt. */
export function newTaskRun(
  task: Pick<Task, "id" | "title" | "dependsOn" | "role"> & { readonly workflow?: Task["workflow"] },
  status: TaskRunStatus,
  reason: string | null,
  addedForTask: number | null = null,
): TaskRun {
  return {
    taskId: task.id,
    title: task.title,
    dependsOn: task.dependsOn,
    status,
    branch: null,
    rounds: { specReviews: 0, qaRuns: 0, implementationReviews: 0 },
    costUsd: 0,
    reason,
    requirementIds: [],
    role: task.role,
    attempt: 0,
    attempts: [],
    question: null,
    answers: [],
    waitingFor: null,
    addedForTask,
    ...(task.workflow === "off" ? { isWorkflowOff: true } : {}),
  };
}

export const AGENT_SESSION_ROLES = ["developer", "devops", "pm", "qa", "reviewer", "diagnosis"] as const;
export type AgentRole = (typeof AGENT_SESSION_ROLES)[number];

/** FR-AUTO-017: the tools each automated-run agent has. The PM and the diagnosis only read. */
export function agentTools(role: AgentRole): {
  readonly tools: readonly string[];
  readonly allowedTools: readonly string[];
  readonly deniedTools: readonly string[];
} {
  const isReadOnly = role === "pm" || role === "diagnosis";
  return {
    tools: isReadOnly ? READ_ONLY_TOOLS : WRITING_TOOLS,
    allowedTools: isReadOnly ? READ_ONLY_TOOLS : WORKTREE_AGENT_ALLOWED_TOOLS,
    deniedTools: AUTO_AGENT_DENIED_TOOLS,
  };
}

/** FR-AUTO-039: which Claude Code session each agent of a run used. It never holds a prompt or output. */
export const agentSessionSchema = z.strictObject({
  sessionId: z.uuid(),
  /** 0 for an integration step that brings in an earlier run (FR-AUTO-054). */
  taskId: z.number().int().nonnegative(),
  role: z.enum(AGENT_SESSION_ROLES),
  step: z.string(),
  /** FR-AUTO-047: the attempt at the task the agent worked on. Older session files have none, which means the first. */
  attempt: z.number().int().positive().optional(),
  cwd: z.string(),
  transcriptPath: z.string(),
  startedAt: z.string(),
  endedAt: z.string().nullable(),
  /** Null while running, or when the process was stopped before it exited. */
  exitCode: z.number().int().nullable(),
  /** What Claude Code reported the agent cost, once it ended. Older session files have none. */
  costUsd: z.number().min(0).nullable().default(null),
});
export type AgentSession = z.infer<typeof agentSessionSchema>;

/** FR-GUI-032: a run's report and agent logs, each cut to its newest part when it's very long. */
export interface RunFiles {
  readonly report: string | null;
  readonly reportIsTruncated: boolean;
  readonly logs: readonly { readonly name: string; readonly text: string; readonly isTruncated: boolean }[];
}

export interface RunState {
  readonly runId: string;
  readonly roadmapId: number;
  readonly roadmapTitle: string;
  readonly runBranch: string;
  readonly startedAt: string;
  readonly finishedAt: string | null;
  readonly outcome: RunOutcome | null;
  /** Claude Code's estimate of what the agents cost, kept in the file only: the GUI and the report show none (FR-AUTO-027). */
  readonly spentUsd: number;
  readonly developers: number;
  /** FR-AUTO-027: what the run runs with, so it can be continued with the same (gui FR-GUI-084). */
  readonly model: string;
  readonly effort: string;
  readonly timeoutMinutes: number;
  /** FR-AUTO-056: failed attempts at a task before it needs the user. Missing in older runs' files, meaning 8. */
  readonly maxAttempts?: number;
  /** FR-AUTO-025: when the plan limit that stopped the run resets, if Claude Code said. */
  readonly limitResetsAt: string | null;
  readonly tasks: readonly TaskRun[];
  /** In progress when the run started, so left alone (FR-AUTO-001). */
  readonly skippedInProgress: readonly { readonly taskId: number; readonly title: string }[];
  /** FR-AUTO-053, FR-AUTO-054: earlier runs whose work this run brings in first. Missing in older runs' files. */
  readonly earlierRuns?: readonly EarlierRunResult[];
  /** FR-AUTO-057: tasks left `in-progress` that nobody was working on, taken into this run. */
  readonly takenBack?: readonly { readonly taskId: number; readonly title: string }[];
  /** FR-AUTO-060: the run goes on until every task is done or the user stops it. */
  readonly keepGoing?: boolean;
  /** FR-AUTO-060, FR-AUTO-061: why a `--keep-going` run starts no agent now, and until when if it knows. */
  readonly waiting?: RunWaiting | null;
}

export interface RunWaiting {
  readonly reason: string;
  readonly until: string | null;
}

/** FR-AUTO-053: an earlier run's branch with tasks merged into it that `HEAD` doesn't have. */
export interface EarlierRun {
  readonly runId: string;
  readonly branch: string;
  readonly taskIds: readonly number[];
  /** FR-AUTO-058: earlier runs left out because this one already brought them in. */
  readonly carries?: readonly string[];
}

/** FR-AUTO-058: what `findEarlierRuns` reads from a run branch: its own task merges, and the runs it brought in. */
export interface EarlierRunCandidate {
  readonly runId: string;
  readonly branch: string;
  readonly ownTaskIds: readonly number[];
  readonly broughtIn: readonly BroughtInRun[];
}

export interface BroughtInRun {
  readonly runId: string;
  readonly taskIds: readonly number[];
}

export interface EarlierRunResult extends EarlierRun {
  readonly result: "waiting" | "merged" | "integrated" | "left-out";
  readonly reason: string | null;
}

const pad = (value: number): string => String(value).padStart(RUN_ID_FIELD_DIGITS, "0");

/** UTC `YYYYMMDD-HHMMSS`, with `-2`, `-3`... when it's already used (FR-AUTO-010). */
export function createRunId(now: Date, isUsed: (runId: string) => boolean): string {
  const base = `${now.getUTCFullYear()}${pad(now.getUTCMonth() + 1)}${pad(now.getUTCDate())}-${pad(now.getUTCHours())}${pad(now.getUTCMinutes())}${pad(now.getUTCSeconds())}`;
  if (!isUsed(base)) return base;
  for (let suffix = FIRST_RUN_ID_SUFFIX; ; suffix += 1) {
    const candidate = `${base}-${suffix}`;
    if (!isUsed(candidate)) return candidate;
  }
}

/** Git can't hold `a/b` next to `a/b/c`, so the run branch has its own name under the run (FR-AUTO-010). */
export function runBranchName(runId: string): string {
  return `${AUTO_BRANCH_PREFIX}/${runId}/run`;
}

/** The first attempt keeps the plain name; each later one gets its own branch (FR-AUTO-011, FR-AUTO-047). */
export function taskBranchName(runId: string, taskId: number, attempt = 1): string {
  return `${AUTO_BRANCH_PREFIX}/${runId}/task-${taskId}${attempt > 1 ? `-attempt-${attempt}` : ""}`;
}

/** FR-AUTO-054: the branch an integration attempt of an earlier run works on. */
export function integrationBranchName(runId: string, earlierRunId: string, attempt = 1): string {
  return `${AUTO_BRANCH_PREFIX}/${runId}/integrate-${earlierRunId}${attempt > 1 ? `-attempt-${attempt}` : ""}`;
}

/** FR-GUI-097: where a finished run's code is checked out for its preview, relative to the project. */
export function reviewWorktreePath(runId: string): string {
  return `${AUTO_FOLDER}/${runId}/${RUN_WORKTREES_FOLDER}/${REVIEW_WORKTREE_NAME}`;
}

/** FR-GUI-099: the message of a run branch's merge into the user's branch. */
export function runMergeMessage(state: Pick<RunState, "runId" | "roadmapId" | "roadmapTitle">): string {
  return `Merge luseen run ${state.runId}: roadmap #${state.roadmapId} ${state.roadmapTitle}`;
}

/** FR-AUTO-013: the message of a task's merge into the run branch, which FR-AUTO-053 reads back. */
const TASK_MERGE_PREFIX = "Merge task #";

export function taskMergeMessage(task: Pick<Task, "id" | "title">): string {
  return `${TASK_MERGE_PREFIX}${task.id}: ${task.title}`;
}

/** FR-AUTO-053: the message of an earlier run's merge into the run branch, which FR-AUTO-058 reads back. */
const BRING_IN_PREFIX = "Bring in run ";

export function bringInMessage(run: Pick<EarlierRun, "runId" | "taskIds">): string {
  return `${BRING_IN_PREFIX}${run.runId}: tasks ${run.taskIds.map((id) => `#${id}`).join(", ")}`;
}

/** The earlier run a commit's subject says was brought in, or undefined when it isn't such a merge. */
export function broughtInRunOf(subject: string): BroughtInRun | undefined {
  if (!subject.startsWith(BRING_IN_PREFIX)) return undefined;
  const [runId, rest = ""] = subject.slice(BRING_IN_PREFIX.length).split(": tasks ");
  if (runId === undefined || runId === "" || /\s/.test(runId)) return undefined;
  const taskIds = [...rest.matchAll(/#(\d+)/g)].map((match) => Number(match[1]));
  return { runId, taskIds };
}

/**
 * FR-AUTO-058: the earlier runs to bring in, oldest first, each only once. A run another listed run already brought in
 * is left out, and so is a run with no task of its own whose brought-in runs a newer listed run carries too.
 */
export function pickEarlierRuns(found: readonly EarlierRunCandidate[]): EarlierRun[] {
  const candidates = found.filter((run) => run.ownTaskIds.length > 0 || run.broughtIn.length > 0);
  const byId = new Map(candidates.map((run) => [run.runId, run]));
  const carriedBy = (run: EarlierRunCandidate, seen = new Set<string>()): Set<string> => {
    for (const brought of run.broughtIn) {
      if (seen.has(brought.runId)) continue;
      seen.add(brought.runId);
      const inner = byId.get(brought.runId);
      if (inner !== undefined) carriedBy(inner, seen);
    }
    return seen;
  };
  const carried = new Map(candidates.map((run) => [run.runId, carriedBy(run)]));
  // The runs whose work a branch holds: those it brought in, and itself when it merged tasks of its own.
  const content = (run: EarlierRunCandidate): Set<string> => {
    const held = new Set(carried.get(run.runId));
    if (run.ownTaskIds.length > 0) held.add(run.runId);
    return held;
  };
  const isWithin = (inner: Set<string>, outer: Set<string>): boolean => [...inner].every((id) => outer.has(id));
  const isCovered = (run: EarlierRunCandidate): string | undefined =>
    [...candidates].reverse().find((other) => {
      if (other.runId === run.runId) return false;
      if (carried.get(other.runId)?.has(run.runId) === true) return true;
      if (run.ownTaskIds.length > 0) return false;
      // A run that only brought others in is covered by one holding all of that work and more, or by the newer of
      // two holding the same.
      const mine = content(run);
      const theirs = content(other);
      if (!isWithin(mine, theirs)) return false;
      return !isWithin(theirs, mine) || other.runId > run.runId;
    })?.runId;
  const kept = candidates.filter((run) => isCovered(run) === undefined);
  // The kept run a left-out one comes in through, following runs that are themselves left out.
  const carrierOf = (run: EarlierRunCandidate): string | undefined => {
    let id = isCovered(run);
    for (let step = 0; id !== undefined && step < candidates.length; step += 1) {
      const next = byId.get(id);
      const further = next === undefined ? undefined : isCovered(next);
      if (further === undefined) return id;
      id = further;
    }
    return id;
  };
  return kept.map((run) => {
    const brought = run.broughtIn.flatMap((item) => item.taskIds);
    const taskIds = [...new Set([...run.ownTaskIds, ...brought])].sort((a, b) => a - b);
    const carries = candidates
      .filter((other) => other.runId !== run.runId && carrierOf(other) === run.runId)
      .map((other) => other.runId);
    return { runId: run.runId, branch: run.branch, taskIds, ...(carries.length === 0 ? {} : { carries }) };
  });
}

/** The task ID a merge commit's subject names, or undefined when it isn't a task's merge. */
export function taskIdOfMerge(subject: string): number | undefined {
  if (!subject.startsWith(TASK_MERGE_PREFIX)) return undefined;
  const id = Number.parseInt(subject.slice(TASK_MERGE_PREFIX.length), 10);
  return Number.isInteger(id) && id > 0 ? id : undefined;
}

/**
 * The roadmap's tasks to run, in roadmap order. An `in-progress` task with an open workflow change is left alone; one
 * with none is taken back as `open`, since nobody is working on it (FR-AUTO-001, FR-AUTO-057).
 */
export function selectRoadmapTasks(
  roadmap: Roadmap,
  hasOpenChange: (taskId: number) => boolean,
): { selected: readonly Task[]; inProgress: readonly Task[]; takenBack: readonly Task[] } {
  const tasks = roadmap.milestones.flatMap((milestone) => milestone.tasks);
  const stale = (task: Task): boolean => task.status === "in-progress" && !hasOpenChange(task.id);
  return {
    selected: tasks
      .filter((task) => task.status === "open" || task.status === "blocked" || stale(task))
      .map((task) => (stale(task) ? { ...task, status: "open" as const } : task)),
    inProgress: tasks.filter((task) => task.status === "in-progress" && !stale(task)),
    takenBack: tasks.filter(stale),
  };
}

export interface RunPlan {
  /** Tasks that won't run, with the reason (FR-AUTO-004, FR-AUTO-008). */
  readonly blockedBefore: ReadonlyMap<number, string>;
  readonly runnable: readonly Task[];
}

/** Every selected task that depends, directly or indirectly, on `taskId`. */
export function dependentsOf(taskId: number, tasks: readonly Pick<Task, "id" | "dependsOn">[]): number[] {
  const found = new Set<number>();
  const visit = (id: number): void => {
    for (const task of tasks) {
      if (task.dependsOn.includes(id) && !found.has(task.id)) {
        found.add(task.id);
        visit(task.id);
      }
    }
  };
  visit(taskId);
  return [...found];
}

/** Returns the tasks in a dependency cycle among the selected tasks and what they depend on. */
export function findRunCycle(selected: readonly Task[], all: readonly Task[]): readonly number[] | undefined {
  const byId = new Map(all.map((task) => [task.id, task]));
  const edges = new Map<number, readonly number[]>();
  const add = (task: Task): void => {
    if (edges.has(task.id)) return;
    edges.set(task.id, task.dependsOn);
    for (const id of task.dependsOn) {
      const dependency = byId.get(id);
      if (dependency !== undefined) add(dependency);
    }
  };
  for (const task of selected) add(task);
  return findCycle(edges);
}

/** FR-AUTO-004: a dependency that's neither done nor selected blocks the task, and everything after it. */
export function planRun(selected: readonly Task[], all: readonly Task[]): RunPlan {
  const selectedIds = new Set(selected.map((task) => task.id));
  const doneIds = new Set(all.filter((task) => task.status === "done").map((task) => task.id));
  const blockedBefore = new Map<number, string>();
  for (const task of selected) {
    const missing = task.dependsOn.find((id) => !doneIds.has(id) && !selectedIds.has(id));
    if (missing === undefined || blockedBefore.has(task.id)) continue;
    const status = all.find((item) => item.id === missing)?.status ?? "missing";
    blockedBefore.set(task.id, `Blocked by task #${missing}, which is ${status} and not in this run.`);
    for (const id of dependentsOf(task.id, selected)) {
      if (!blockedBefore.has(id)) blockedBefore.set(id, `Blocked by task #${task.id}, which can't run.`);
    }
  }
  return { blockedBefore, runnable: selected.filter((task) => !blockedBefore.has(task.id)) };
}

/** Dependencies first, and otherwise roadmap order, for showing the plan (FR-AUTO-005). */
export function runOrder(tasks: readonly Task[]): Task[] {
  const ids = new Set(tasks.map((task) => task.id));
  const placed = new Set<number>();
  const ordered: Task[] = [];
  while (ordered.length < tasks.length) {
    const next = tasks.find(
      (task) => !placed.has(task.id) && task.dependsOn.every((id) => !ids.has(id) || placed.has(id)),
    );
    // A cycle is refused before this is called, so `next` is only missing if one slipped through.
    const chosen = next ?? tasks.find((task) => !placed.has(task.id));
    if (chosen === undefined) break;
    placed.add(chosen.id);
    ordered.push(chosen);
  }
  return ordered;
}

/** Waiting tasks whose dependencies are all done, in roadmap order (FR-AUTO-006, FR-AUTO-007). */
export function readyTasks(runs: readonly TaskRun[], doneIds: ReadonlySet<number>, freeSlots: number): TaskRun[] {
  return runs
    .filter((run) => run.status === "waiting" && run.dependsOn.every((id) => doneIds.has(id)))
    .slice(0, Math.max(freeSlots, 0));
}

export function decideOutcome(runs: readonly TaskRun[], isInterrupted: boolean, isLimitReached: boolean): RunOutcome {
  const isAllDone = runs.every((run) => run.status === "done");
  if (isInterrupted) return "interrupted";
  // A limit reached by the last call leaves nothing to continue.
  if (isLimitReached && !isAllDone) return "limit-reached";
  if (runs.some((run) => run.status === "needs-you")) return "needs-you";
  return isAllDone ? "completed" : "partial";
}

/** FR-AUTO-008: for each waiting task, the task it depends on, directly or not, that needs the user, or null. */
export function markWaitingFor(runs: readonly TaskRun[]): TaskRun[] {
  const byId = new Map(runs.map((run) => [run.taskId, run]));
  const needingYou = (run: TaskRun, seen: Set<number>): number | null => {
    for (const id of run.dependsOn) {
      const dependency = byId.get(id);
      if (dependency === undefined || seen.has(id)) continue;
      seen.add(id);
      if (dependency.status === "needs-you") return id;
      const found = needingYou(dependency, seen);
      if (found !== null) return found;
    }
    return null;
  };
  return runs.map((run) => {
    const waitingFor = run.status === "waiting" ? needingYou(run, new Set()) : null;
    return waitingFor === run.waitingFor ? run : { ...run, waitingFor };
  });
}

const CUT_MARK = ` [cut: it was longer than ${AUTO_REASON_MAX_CHARS.toLocaleString("en-US")} characters]`;

/** FR-AUTO-048: what a run saves of an agent's text, redacted and cut, with the cut marked. */
export function boundedText(text: string): string {
  const redacted = redact(text).text;
  if (redacted.length <= AUTO_REASON_MAX_CHARS) return redacted;
  return `${redacted.slice(0, AUTO_REASON_MAX_CHARS - CUT_MARK.length)}${CUT_MARK}`;
}

export function boundedDiagnosis(diagnosis: Diagnosis): Diagnosis {
  return {
    ...diagnosis,
    evidence: boundedText(diagnosis.evidence),
    fix: boundedText(diagnosis.fix),
    question: boundedText(diagnosis.question),
  };
}

export type AttemptDecision =
  | { readonly kind: "retry" }
  | { readonly kind: "missing-work"; readonly diagnosis: Diagnosis }
  | { readonly kind: "needs-user"; readonly question: string }
  /** FR-AUTO-055: luseen's own limits stop the task; the user can't fix them, so nothing is asked. */
  | { readonly kind: "luseen-problem"; readonly reason: string };

/**
 * FR-AUTO-047, FR-AUTO-050, FR-AUTO-055: what follows a failed attempt, from its diagnosis. A task is attempted again
 * until it has failed `maxAttempts` attempts since the user last answered it; only then does it need the user. luseen's
 * own limits, found 3 times in a row at the same step, block it with no question, since the user can't fix them.
 */
export function decideAfterAttempt(run: TaskRun, maxAttempts: number = AUTO_LIMITS.attempts.default): AttemptDecision {
  const latest = run.attempts.at(-1);
  if (latest === undefined) return { kind: "retry" };
  const { diagnosis } = latest;
  const answeredAfter = Math.max(run.retriedAfter ?? 0, ...run.answers.map((answer) => answer.afterAttempt));
  const sinceAnswer = run.attempts.filter((attempt) => attempt.number > answeredAfter);
  const recent = sinceAnswer.slice(-AUTO_LIMITS.sameCauseInARow);
  const isLuseenEveryTime =
    recent.length === AUTO_LIMITS.sameCauseInARow &&
    recent.every((attempt) => attempt.diagnosis?.isCausedByLuseen === true && attempt.failedStep === latest.failedStep);
  if (isLuseenEveryTime) {
    return {
      kind: "luseen-problem",
      reason: boundedText(
        `luseen couldn't do this task: attempts ${recent[0]?.number ?? 1} to ${latest.number} were denied what they need by luseen's own tool settings, at the ${latest.failedStep} step. Evidence: ${diagnosis?.evidence ?? latest.reason}`,
      ),
    };
  }
  if (sinceAnswer.length >= maxAttempts && diagnosis?.isCausedByLuseen === true) {
    // Even below 3 in a row, the user can't fix luseen's own limits, so it's never a question (code review).
    return {
      kind: "luseen-problem",
      reason: boundedText(
        `luseen couldn't do this task: attempt ${latest.number} was stopped by luseen's own tool settings or limits, at the ${latest.failedStep} step. Evidence: ${diagnosis.evidence}`,
      ),
    };
  }
  if (sinceAnswer.length >= maxAttempts) {
    const first = sinceAnswer[0]?.number ?? 1;
    const why =
      diagnosis === null
        ? `luseen couldn't find out why the last one failed at the ${latest.failedStep} step: ${latest.reason}`
        : `The last one failed at the ${latest.failedStep} step (${diagnosis.cause}). Evidence: ${diagnosis.evidence} Tried: ${diagnosis.fix}`;
    // A diagnosis's own question is asked as it is; otherwise the question says what failed.
    if (diagnosis !== null && diagnosis.cause === "needs-user" && diagnosis.question.trim() !== "") {
      return { kind: "needs-user", question: diagnosis.question };
    }
    return {
      kind: "needs-user",
      question: boundedText(`Attempts ${first} to ${latest.number} failed. ${why} What should change?`),
    };
  }
  if (diagnosis !== null && (diagnosis.cause === "environment" || diagnosis.cause === "dependency")) {
    return { kind: "missing-work", diagnosis };
  }
  return { kind: "retry" };
}

/** FR-AUTO-051: whether the PM may add another task for this one: 3 for a roadmap task, 1 for a task it added. */
export function canAddTaskFor(taskId: number, runs: readonly TaskRun[]): boolean {
  const byId = new Map(runs.map((run) => [run.taskId, run]));
  const parent = byId.get(taskId)?.addedForTask ?? null;
  const isAddedByPm = parent !== null;
  // A task added for an added task may lead to no more.
  if (isAddedByPm && (byId.get(parent)?.addedForTask ?? null) !== null) return false;
  const limit = isAddedByPm ? AUTO_LIMITS.addedTasksPerAddedTask : AUTO_LIMITS.addedTasksPerTask;
  return runs.filter((run) => run.addedForTask === taskId).length < limit;
}

export function commitMessage(
  task: Pick<Task, "id" | "title"> & { readonly workflow?: Task["workflow"] },
  requirementIds: readonly string[],
  isWip: boolean,
): string {
  const subject = `#${task.id} ${task.title}${isWip ? ` (${WIP_COMMIT_MARKER})` : ""}`;
  // FR-AUTO-063: a task with the workflow off has no spec, so no requirement IDs.
  if (!isWip && task.workflow === "off") return subject;
  const body = isWip
    ? `${WIP_COMMIT_MARKER}: unfinished work from luseen automated mode, not approved.`
    : `Requirements: ${requirementIds.length === 0 ? "none reported" : requirementIds.join(", ")}`;
  return `${subject}\n\n${body}`;
}

// Agent replies. Shapes are flat objects so the Claude CLI can enforce them.

/** The shape an agent's reply must have, so callers outside core don't depend on zod. */
export type ReplySchema<T = unknown> = z.ZodType<T>;

export const specReviewSchema = z.object({
  verdict: z.enum(["approve", "refine"]),
  feedback: z.string(),
});
export type SpecReview = z.infer<typeof specReviewSchema>;

/** FR-AUTO-063: the developer's reply for a task whose workflow is off. */
export const directWorkSchema = z.object({
  result: z.enum(["done", "stuck"]),
  summary: z.string(),
});

export const qaResultSchema = z.object({
  result: z.enum(["pass", "fail"]),
  failures: z.array(z.object({ testCase: z.string(), output: z.string() })),
  summary: z.string(),
});
export type QaResult = z.infer<typeof qaResultSchema>;

export const implementationReviewSchema = z.object({
  verdict: z.enum(["approve", "changes"]),
  feedback: z.string(),
  requirementIds: z.array(z.string()),
});
export type ImplementationReview = z.infer<typeof implementationReviewSchema>;

/** FR-AUTO-051: the PM's reply about a failing task's missing work. `existingTaskId` null means a new task. */
export const missingWorkSchema = z.object({
  existingTaskId: z.number().int().nullable(),
  title: z.string(),
  description: z.string(),
  spec: z.string().nullable(),
  role: z.enum(TASK_ROLES),
});
export type MissingWorkReply = z.infer<typeof missingWorkSchema>;

export type MissingWork =
  | { readonly kind: "existing"; readonly taskId: number }
  | {
      readonly kind: "new";
      readonly title: string;
      readonly description: string;
      readonly spec: string | null;
      readonly role: TaskRole;
    };

/** FR-AUTO-051: the PM's reply as a task, or undefined when it can't be saved as one. */
export function parseMissingWork(reply: MissingWorkReply): MissingWork | undefined {
  if (reply.existingTaskId !== null) {
    return reply.existingTaskId > 0 ? { kind: "existing", taskId: reply.existingTaskId } : undefined;
  }
  const title = titleSchema.safeParse(reply.title);
  const description = textSchema.min(1).safeParse(reply.description.trim());
  const given = reply.spec === null || reply.spec.trim() === "" ? null : reply.spec.trim();
  const isSpecValid = given === null || specNameSchema.safeParse(given).success;
  if (!title.success || !description.success || !isSpecValid) return undefined;
  return { kind: "new", title: title.data, description: description.data, spec: given, role: reply.role };
}

/** Where a task sits in its roadmap. */
export interface TaskPlace {
  readonly roadmapTitle: string;
  readonly roadmapGoal: string | null;
  readonly milestoneTitle: string;
  readonly milestoneGoal: string | null;
}

export interface TaskContext extends TaskPlace {
  readonly task: Task;
  readonly docsPath: string;
  /** FR-AUTO-047: the task's earlier failed attempts in this run, with their diagnoses. */
  readonly attempts: readonly AttemptRecord[];
  /** FR-AUTO-050: the user's answers to the task's questions. */
  readonly answers: readonly UserAnswer[];
}

function describeTask(context: TaskContext): string {
  const { task } = context;
  return [
    `Task #${task.id}: ${task.title}`,
    `Spec: ${task.spec === null ? "none yet (create one with the create-spec skill)" : task.spec}`,
    `Roadmap: ${context.roadmapTitle}${context.roadmapGoal === null ? "" : ` (goal: ${context.roadmapGoal})`}`,
    `Milestone: ${context.milestoneTitle}${context.milestoneGoal === null ? "" : ` (goal: ${context.milestoneGoal})`}`,
    ...(task.description === null ? [] : ["", "Description:", task.description]),
  ].join("\n");
}

const AUTOMATED_RULES = `You're working in luseen's automated mode. No human is watching, so never wait for a human or ask the user anything.
Follow the project's AGENTS.md lifecycle and skills, except:
- The PM agent gives every approval instead of the user. Don't ask for approval; finish your stage and stop.
- Don't commit, push, merge, or change Git's branches or settings. Read-only Git commands, such as git status, git diff and git branch -a, are fine. luseen commits approved work itself, and brings earlier tasks' and runs' work onto the run branch itself.
- Don't change .luseen/tasks.db, and don't run \`luseen tasks\` commands.
- Work only inside the current folder.`;

export type DeveloperStage =
  | { readonly kind: "direct"; readonly feedback: string | null }
  | { readonly kind: "spec"; readonly feedback: string | null }
  | { readonly kind: "implement" }
  | { readonly kind: "fix-qa"; readonly qa: QaResult }
  | { readonly kind: "fix-review"; readonly feedback: string };

function stageInstructions(stage: DeveloperStage): string {
  switch (stage.kind) {
    case "direct":
      return [
        "## Stage: work without the workflow",
        "The workflow is off for this task: don't write or refine a spec, and don't run QA, reviews or approvals. Do the task's work in this folder, using the write-code skill for all code, and run the project's checks.",
        'Reply with JSON: { "result": "done" when the work is finished and the checks pass, or "stuck", and a "summary" }.',
        ...(stage.feedback === null ? [] : ["", "The previous round didn't finish the work:", stage.feedback]),
      ].join("\n");
    case "spec":
      return [
        "## Stage: spec",
        "Refine the task's spec with the refine-spec skill, or write it with the create-spec skill when it has none. Change only the spec's files, not production code or tests. End with a short summary of the spec change.",
        ...(stage.feedback === null ? [] : ["", "The PM sent the spec back with this feedback:", stage.feedback]),
      ].join("\n");
    case "implement":
      return "## Stage: implement\nThe PM approved the spec. Implement it with the implement-spec skill, using the write-code skill for all code, and run the project's checks. End with a short summary.";
    case "fix-qa":
      return [
        "## Stage: fix QA failures",
        "QA found these failures. Fix the code, or a wrong test so it checks what the spec says. Never weaken a test.",
        ...stage.qa.failures.map((failure) => `- ${failure.testCase}: ${failure.output}`),
        `QA summary: ${stage.qa.summary}`,
      ].join("\n");
    case "fix-review":
      return `## Stage: fix the PM's review\nThe PM asked for these changes:\n${stage.feedback}`;
  }
}

function oneLine(text: string): string {
  return text.replaceAll("\n", " ");
}

function attemptText(attempt: AttemptRecord): string {
  const { diagnosis } = attempt;
  return [
    `- Attempt ${attempt.number} failed at the ${attempt.failedStep} step: ${oneLine(attempt.reason)}`,
    ...(diagnosis === null
      ? []
      : [`  Diagnosis (${diagnosis.cause}): ${oneLine(diagnosis.evidence)}`, `  Fix: ${oneLine(diagnosis.fix)}`]),
  ].join("\n");
}

/** FR-AUTO-059: the user's answers, and the PM's given since the user's latest, which replaces them. */
export function answersInForce(answers: readonly UserAnswer[]): UserAnswer[] {
  const latestUser = answers.findLastIndex((answer) => answer.by !== "pm");
  return answers.filter((answer, index) => answer.by !== "pm" || index > latestUser);
}

/** FR-AUTO-047, FR-AUTO-050: every earlier diagnosis and answer, and the latest fix as the first step. */
function historyInstructions(context: TaskContext): string[] {
  const latestFix = context.attempts.at(-1)?.diagnosis?.fix;
  const answers = answersInForce(context.answers);
  const latestAnswer = answers.at(-1);
  return [
    ...(context.attempts.length === 0
      ? []
      : [
          "## Earlier attempts",
          "Earlier attempts at this task failed. Don't repeat what failed.",
          ...context.attempts.map(attemptText),
          "",
        ]),
    ...(answers.length === 0
      ? []
      : [
          "## The user's answers",
          ...answers.map(
            (answer) =>
              `- Question: ${oneLine(answer.question)}\n  Answer${answer.by === "pm" ? " (decided by the PM in the user's place)" : ""}: ${answer.answer}`,
          ),
          "",
        ]),
    ...(latestFix === undefined && latestAnswer === undefined
      ? []
      : [
          "## First step",
          latestFix === undefined
            ? `Before anything else, act on the user's answer: ${latestAnswer?.answer ?? ""}`
            : `Before anything else, do this fix from the latest diagnosis: ${oneLine(latestFix)}`,
          "",
        ]),
  ];
}

/** FR-AUTO-052: the `devops` agent's instructions (local-environment FR-ENV-035), with what this task asks of it. */
function devopsTaskInstructions(docsPath: string): string {
  return [
    "## Your job as DevOps",
    "Set up, inside the project, what the task needs to build, test and run: dependencies, services in Docker Compose, scripts, config files, a `.env.example`, and `.luseen/environment/environment.json`, and document how to use them.",
    "Shell commands that name a `.env` file are denied. To make one from a template, read the template and write `.env` with the Write tool.",
    "When the set-up needs something an agent can't install or know, such as Docker itself, a paid service or a secret, don't work around it: say exactly what the user must install or give, and stop.",
    "",
    devopsInstructions(docsPath),
  ].join("\n");
}

/** FR-AUTO-018, FR-AUTO-052: the developer's prompt, or the DevOps agent's for a `devops` task. */
export function buildDeveloperPrompt(context: TaskContext, stage: DeveloperStage): string {
  const isDevops = context.task.role === "devops";
  return [
    isDevops ? "You are the DevOps agent." : "You are a developer agent.",
    AUTOMATED_RULES,
    ...(isDevops ? ["", devopsTaskInstructions(context.docsPath)] : []),
    "",
    describeTask(context),
    "",
    ...historyInstructions(context),
    stageInstructions(stage),
  ].join("\n");
}

/** FR-AUTO-021 */
export function buildQaPrompt(context: TaskContext): string {
  const spec = context.task.spec;
  return [
    "You are the QA agent. You didn't write this change.",
    AUTOMATED_RULES,
    "",
    describeTask(context),
    "",
    "## Your job",
    spec === null
      ? "Follow the test-spec skill for the spec this task created or changed, in the project's specs folder."
      : `Follow the test-spec skill for the \`${spec}\` spec, in ${context.docsPath}/specs/${spec}/.`,
    "Automate and run its test cases, including the end-to-end tests where the spec has them, and the project's full checks. If no spec covers the change, run the full checks and say so.",
    ...(context.task.role === "devops"
      ? [
          "This is a DevOps task: run the set-up and start commands it added, as `.luseen/environment/environment.json` and its documentation say, check that what it starts works, then run the project's checks.",
        ]
      : []),
    "Don't change production code. Never weaken a test to get a pass.",
    'Reply with JSON: { "result": "pass" or "fail", "failures": [{ "testCase", "output" }], "summary" }.',
  ].join("\n");
}

/** FR-AUTO-054: what an integration step's agents need to know. */
export interface IntegrationContext {
  readonly earlier: EarlierRun;
  readonly runBranch: string;
  readonly conflicts: readonly string[];
  /** Why the previous integration attempt failed, or null on the first. */
  readonly feedback: string | null;
}

function describeIntegration(context: IntegrationContext): string {
  return [
    "## Integration",
    `luseen is bringing the work of an earlier automated run, branch \`${context.earlier.branch}\` (tasks ${context.earlier.taskIds.map((id) => `#${id}`).join(", ")}), onto the run branch \`${context.runBranch}\`, which has other runs' work.`,
    "luseen has started the merge in this folder. These files conflict:",
    ...context.conflicts.map((file) => `- ${file}`),
    ...(context.feedback === null ? [] : ["", "## Why the previous attempt failed", context.feedback]),
  ].join("\n");
}

/** FR-AUTO-054: the developer resolves an earlier run's merge conflicts, keeping both sides' work. */
export function buildIntegrationPrompt(context: IntegrationContext): string {
  return [
    "You are a developer agent.",
    AUTOMATED_RULES,
    "",
    describeIntegration(context),
    "",
    "## Your job",
    "Resolve every conflict by editing the files, so the work of both sides is kept and fits together: remove every conflict marker, combine both sides' dependencies, scripts, config and code, and fix whatever no longer builds. Every conflicting file must be written: for a binary file, or one deleted on one side, write the version to keep, even if it's the one already there (for the earlier run's, `git show <its branch>:<file> > <file>`), or delete it. Don't run git merge, git add or git commit: luseen commits the merge. Then run the project's install, build and checks, and fix what fails.",
  ].join("\n");
}

/** FR-AUTO-054: QA checks the integrated work with the project's own checks. */
export function buildIntegrationQaPrompt(context: IntegrationContext): string {
  return [
    "You are the QA agent. You didn't write this change.",
    AUTOMATED_RULES,
    "",
    describeIntegration(context),
    "",
    "## Your job",
    "A developer resolved these conflicts. Check that no conflict marker is left, then install, build and run the project's full checks and tests. Don't change production code. Never weaken a test to get a pass.",
    'Reply with JSON: { "result": "pass" or "fail", "failures": [{ "testCase", "output" }], "summary" }.',
  ].join("\n");
}

function carriesText(run: EarlierRun): string {
  const carries = run.carries ?? [];
  return carries.length === 0 ? "" : `, bringing in runs ${carries.join(", ")} with it`;
}

function earlierRunsSection(state: RunState): string[] {
  const earlier = state.earlierRuns ?? [];
  if (earlier.length === 0) return [];
  return [
    "",
    "## Earlier runs brought in",
    "",
    ...earlier.map(
      (run) =>
        `- \`${run.branch}\` (tasks ${run.taskIds.map((id) => `#${id}`).join(", ")}): ${run.result}${carriesText(run)}${run.reason === null ? "" : `. ${oneLine(run.reason)}`}`,
    ),
  ];
}

function clipped(diff: string): string {
  if (diff.length <= MAX_REVIEW_DIFF_CHARS) return diff;
  return `${diff.slice(0, MAX_REVIEW_DIFF_CHARS)}\n[The diff was cut at ${MAX_REVIEW_DIFF_CHARS} characters. Read the files for the rest.]`;
}

/** FR-AUTO-019 */
export function buildSpecReviewPrompt(context: TaskContext, specDiff: string): string {
  return [
    "You are the PM agent, reviewing a spec change in luseen's automated mode. You only read: you can't change files or run commands.",
    "",
    describeTask(context),
    "",
    "Check that the spec change matches the task's title and description, and serves its milestone's and roadmap's goals. Check that requirements are testable and every requirement has acceptance criteria and test cases.",
    "",
    "## Spec change (diff)",
    specDiff.trim() === "" ? "(no change to the spec)" : clipped(specDiff),
    "",
    'Reply with JSON: { "verdict": "approve" or "refine", "feedback": what to change, or "" }.',
  ].join("\n");
}

/** FR-AUTO-022 */
export function buildImplementationReviewPrompt(context: TaskContext, diff: string, qa: QaResult): string {
  return [
    "You are the PM agent, reviewing finished work in luseen's automated mode. You only read: you can't change files or run commands.",
    "",
    describeTask(context),
    "",
    "Check that the change does what the task and its spec say, that the bug or feature is really handled, and that QA's result supports it.",
    "",
    "## QA result",
    JSON.stringify(qa),
    "",
    "## Change (diff)",
    clipped(diff),
    "",
    'Reply with JSON: { "verdict": "approve" or "changes", "feedback": what to change, or "", "requirementIds": the FR IDs this change covers }.',
  ].join("\n");
}

function tail(text: string, maxChars: number): string {
  return text.length <= maxChars ? text : `[Only the last ${maxChars} characters.]\n${text.slice(-maxChars)}`;
}

export interface FailedAttempt {
  readonly number: number;
  readonly branch: string;
  readonly failedStep: FailedStep;
  readonly reason: string;
  readonly permissionDenials: readonly string[];
  readonly logs: readonly { readonly name: string; readonly text: string }[];
  readonly transcriptPaths: readonly string[];
  readonly diff: string;
}

/** FR-AUTO-048 */
export function buildDiagnosisPrompt(context: TaskContext, attempt: FailedAttempt): string {
  const spec = context.task.spec;
  return [
    "You are luseen's diagnosis agent. An attempt at a task in luseen's automated mode failed. Find out why, from the evidence, and say how the next attempt must fix it. You only read: you can't change files or run commands.",
    "",
    describeTask(context),
    "",
    "## The failed attempt",
    `Attempt ${attempt.number}, on branch \`${attempt.branch}\`, failed at the ${attempt.failedStep} step: ${attempt.reason}`,
    "",
    "## Commands and tools Claude Code denied",
    ...(attempt.permissionDenials.length === 0 ? ["None."] : attempt.permissionDenials.map((denied) => `- ${denied}`)),
    "",
    ...(context.attempts.length === 0 ? [] : ["## Earlier attempts", ...context.attempts.map(attemptText), ""]),
    "## Step logs",
    ...attempt.logs.flatMap((log) => [`### ${log.name}`, tail(log.text, DIAGNOSIS_LOG_MAX_CHARS), ""]),
    "## Transcripts",
    ...(attempt.transcriptPaths.length === 0
      ? ["None were recorded."]
      : [
          "Read these Claude Code transcripts of the attempt's agents for details:",
          ...attempt.transcriptPaths.map((file) => `- ${file}`),
        ]),
    "",
    "## Spec",
    spec === null
      ? `The task had no spec; look for the one the attempt created in ${context.docsPath}/specs/.`
      : `Read the task's spec in ${context.docsPath}/specs/${spec}/ (spec.md, validation.md and verification.md).`,
    "",
    "## Change (diff)",
    attempt.diff.trim() === "" ? "(no change)" : clipped(attempt.diff),
    "",
    "## Your verdict",
    "Choose the cause:",
    "- environment: a missing dependency, service, port, tool or setting",
    "- permissions: a command or tool was denied",
    "- spec: the spec is wrong, unclear or too large for one task",
    "- implementation: the code is wrong",
    "- tests: the tests or checks are wrong or flaky",
    "- dependency: it needs work from a task that isn't done yet",
    "- needs-user: the fix needs something an agent can't get or decide: a secret or account, a paid service, access the agents don't have, or a product decision the spec doesn't answer. The user is asked only after many attempts, so the fix must still let the next attempt finish without it: a placeholder, a mock or a local stand-in documented for the user, or the most reasonable decision recorded in the spec",
    "Quote the evidence from the logs. Give the fix as concrete instructions for the next attempt.",
    "Bringing other tasks' or earlier runs' work onto the run branch is luseen's job, done before tasks start: never ask the user for it, and never give it to an agent. Never ask the user to change luseen, its agents' permissions or Git branches: they can't. When luseen's own tool settings deny what the work needs, the cause is permissions with isCausedByLuseen true.",
    'Reply with JSON: { "cause", "evidence", "fix", "question": for needs-user, the one concrete question to ask the user, otherwise "", "isCausedByLuseen": true when luseen\'s own tool settings or limits are what stop the work, such as a denied command or a question that asks to change luseen, its permissions or Git branches, otherwise false }.',
  ].join("\n");
}

/** FR-AUTO-051 */
export function buildMissingWorkPrompt(
  context: TaskContext,
  diagnosis: Diagnosis,
  tasks: readonly Pick<Task, "id" | "title" | "status" | "role" | "addedForTask">[],
): string {
  return [
    "You are the PM in luseen's automated mode, deciding who does the work a failing task is missing. You only read: you can't change files or run commands.",
    "",
    describeTask(context),
    "",
    `## Diagnosis (${diagnosis.cause})`,
    `Evidence: ${diagnosis.evidence}`,
    `Fix: ${diagnosis.fix}`,
    "",
    "## The roadmap's tasks",
    ...tasks.map(
      (task) =>
        `- #${task.id} [${task.status}] ${task.title} (${task.role}${task.addedForTask === null ? "" : `, added for #${task.addedForTask}`})`,
    ),
    "",
    "Never add a task to merge or bring in other tasks' or runs' work, or to change Git branches or agents' permissions: luseen does that itself.",
    "If one of these tasks, other than the failing one, already covers the missing work, give its ID. Otherwise, describe one new task for it: a title, a description with acceptance criteria, its spec when one fits, and its role: devops for an environment cause, developer for a dependency cause.",
    'Reply with JSON: { "existingTaskId": the task\'s ID, or null for a new task, "title", "description", "spec": a spec name or null, "role": "devops" or "developer" }.',
  ].join("\n");
}

/** FR-AUTO-059: the PM answers, in the user's place, the question a task would ask after many failed attempts. */
export function buildPmAnswerPrompt(
  context: TaskContext,
  question: string,
  tasks: readonly Pick<Task, "id" | "title" | "status">[],
): string {
  return [
    "You are the PM in luseen's automated mode. A task has failed many attempts and would ask the user a question. Nobody is watching, so you answer it in the user's place. You only read: you can't change files or run commands.",
    "",
    describeTask(context),
    "",
    ...historyInstructions(context),
    "## The question",
    question,
    "",
    "## The roadmap's tasks",
    ...tasks.map((task) => `- #${task.id} [${task.status}] ${task.title}`),
    "",
    "Answer with the decision that lets the next attempt finish the task without the user: for a missing secret, account or paid service, a placeholder, a mock or a local stand-in documented for the user; for a product decision, the most reasonable choice, to be recorded in the spec. Make it concrete and different from what already failed. Never ask the user to change luseen, its permissions or Git branches.",
    'Reply with JSON: { "answer" }.',
  ].join("\n");
}

/** FR-AUTO-060: why nothing can go on in a `--keep-going` run, from its tasks. */
export function idleReason(runs: readonly TaskRun[]): string {
  const stuck = runs.filter((run) => run.status === "blocked" || run.status === "needs-you");
  const waiting = runs.filter((run) => run.status === "waiting");
  const parts = [
    ...stuck.map((run) => `#${run.taskId} ${run.status === "needs-you" ? "needs your answer" : "is blocked"}`),
    ...(waiting.length === 0 ? [] : [`${waiting.length} waiting for them`]),
  ];
  return `Nothing can go on now${parts.length === 0 ? "" : `: ${parts.join(", ")}`}. Checking again every minute for new tasks, answers and changes.`;
}

function roundsText(rounds: StageRounds): string {
  return `${rounds.specReviews} spec, ${rounds.qaRuns} QA, ${rounds.implementationReviews} review`;
}

function diagnosisLines(attempt: AttemptRecord): string[] {
  const { diagnosis } = attempt;
  return [
    `- Attempt ${attempt.number} (\`${attempt.branch}\`) failed at the ${attempt.failedStep} step: ${oneLine(attempt.reason)}`,
    ...(attempt.permissionDenials.length === 0
      ? []
      : [`  - Denied: ${attempt.permissionDenials.map(oneLine).join("; ")}`]),
    ...(diagnosis === null
      ? ["  - No valid diagnosis came back."]
      : [
          `  - Cause: ${diagnosis.cause}`,
          `  - Evidence: ${oneLine(diagnosis.evidence)}`,
          `  - Fix: ${oneLine(diagnosis.fix)}`,
        ]),
  ];
}

/** FR-AUTO-049: the tasks waiting for the user, first in the report. */
function needsYouSection(state: RunState): string[] {
  const waiting = state.tasks.filter((run) => run.status === "needs-you");
  if (waiting.length === 0) return [];
  const logs = `${AUTO_FOLDER}/${state.runId}/${RUN_LOGS_FOLDER}/`;
  return [
    "## Needs you",
    "",
    `${waiting.length} ${waiting.length === 1 ? "task needs" : "tasks need"} your answer before it can go on.`,
    ...waiting.flatMap((run) => {
      const dependents = state.tasks.filter((item) => item.waitingFor === run.taskId);
      return [
        "",
        `### #${run.taskId} ${run.title}`,
        "",
        `- Question: ${oneLine(run.question ?? "")}`,
        `- Attempts: ${run.attempts.length}`,
        `- Latest task branch: ${run.branch === null ? "none" : `\`${run.branch}\``}`,
        `- Logs: \`${logs}\``,
        `- Waiting for it: ${dependents.length === 0 ? "none" : dependents.map((item) => `#${item.taskId} ${item.title}`).join(", ")}`,
        "",
        "Diagnoses:",
        "",
        ...run.attempts.flatMap(diagnosisLines),
      ];
    }),
    "",
  ];
}

/** FR-AUTO-047, FR-AUTO-048: every failed attempt, and the tool settings luseen itself got wrong. */
function attemptsSection(state: RunState): string[] {
  const tried = state.tasks.filter((run) => run.attempts.length > 0 && run.status !== "needs-you");
  const luseenProblems = state.tasks.flatMap((run) =>
    run.attempts
      .filter((attempt) => attempt.diagnosis?.cause === "permissions" && attempt.diagnosis.isCausedByLuseen)
      .map((attempt) => ({ run, attempt })),
  );
  return [
    ...(tried.length === 0
      ? []
      : [
          "",
          "## Failed attempts",
          ...tried.flatMap((run) => [
            "",
            `### #${run.taskId} ${run.title}`,
            "",
            ...run.attempts.flatMap(diagnosisLines),
          ]),
        ]),
    ...(luseenProblems.length === 0
      ? []
      : [
          "",
          "## luseen problems",
          "",
          "luseen's own tool settings denied what these attempts needed. Report it to luseen's maintainers:",
          "",
          ...luseenProblems.map(
            ({ run, attempt }) =>
              `- #${run.taskId} attempt ${attempt.number}: ${oneLine(attempt.diagnosis?.evidence ?? "")}${attempt.permissionDenials.length === 0 ? "" : ` (denied: ${attempt.permissionDenials.map(oneLine).join("; ")})`}`,
          ),
        ]),
  ];
}

function resultText(run: TaskRun): string {
  const status = run.isWorkflowOff === true ? `${run.status}, workflow off` : run.status;
  if (run.addedForTask === null) return status;
  return `${status}, added by the PM for #${run.addedForTask}`;
}

/** FR-AUTO-028 */
export function renderReport(state: RunState): string {
  const lines = [
    `# Automated run ${state.runId}`,
    "",
    ...needsYouSection(state),
    `- Roadmap: #${state.roadmapId} ${state.roadmapTitle}`,
    `- Run branch: \`${state.runBranch}\``,
    `- Outcome: ${state.outcome ?? "running"}`,
    `- Started: ${state.startedAt}`,
    `- Finished: ${state.finishedAt ?? "not yet"}`,
    ...(state.outcome === "limit-reached"
      ? [`- Claude's usage limit was reached. It resets ${state.limitResetsAt ?? "later"}; continue the run then.`]
      : []),
    "",
    "## Tasks",
    "",
    "| Task | Result | Attempts | Branch | Rounds | Reason |",
    "|---|---|---|---|---|---|",
    ...state.tasks.map(
      (run) =>
        `| #${run.taskId} ${run.title.replaceAll("|", "\\|")} | ${resultText(run)} | ${run.attempt} | ${run.branch === null ? "" : `\`${run.branch}\``} | ${roundsText(run.rounds)} | ${oneLine(run.reason ?? "").replaceAll("|", "\\|")} |`,
    ),
    ...attemptsSection(state),
    ...earlierRunsSection(state),
  ];
  const takenBack = state.takenBack ?? [];
  if (takenBack.length > 0) {
    lines.push("", "## Taken back: in progress, but nobody was working on them", "");
    lines.push(...takenBack.map((task) => `- #${task.taskId} ${task.title}`));
  }
  const pmAnswered = state.tasks.filter((run) => run.answers.some((answer) => answer.by === "pm"));
  if (pmAnswered.length > 0) {
    lines.push("", "## Answered by the PM", "");
    for (const run of pmAnswered) {
      for (const answer of run.answers.filter((item) => item.by === "pm")) {
        lines.push(`- #${run.taskId} ${run.title}: ${oneLine(answer.question)} Answer: ${oneLine(answer.answer)}`);
      }
    }
  }
  if (state.skippedInProgress.length > 0) {
    lines.push("", "## Left alone because they were in progress", "");
    lines.push(...state.skippedInProgress.map((task) => `- #${task.taskId} ${task.title}`));
  }
  lines.push(
    "",
    "## Review and merge",
    "",
    "Nothing was pushed, and your own branch wasn't changed. To review and merge the work:",
    "",
    "```bash",
    `git log --oneline ${state.runBranch}`,
    `git diff HEAD...${state.runBranch}`,
    `git merge ${state.runBranch}`,
    "```",
    "",
  );
  return lines.join("\n");
}

/** FR-AUTO-029 */
export function notificationText(state: RunState): { readonly title: string; readonly message: string } {
  const count = (status: TaskRunStatus): number => state.tasks.filter((run) => run.status === status).length;
  const needsYou = count("needs-you");
  return {
    title: `luseen: ${state.roadmapTitle}`,
    message: `Run ${state.outcome ?? "ended"}: ${count("done")} done, ${count("blocked") + count("skipped")} blocked${needsYou === 0 ? "" : `, ${needsYou} ${needsYou === 1 ? "task needs" : "tasks need"} you`}.`,
  };
}

export function renderPlan(input: {
  roadmap: Pick<Roadmap, "id" | "title">;
  runnable: readonly Task[];
  blockedBefore: ReadonlyMap<number, string>;
  inProgress: readonly Task[];
  runBranch: string;
  developers: number;
  earlierRuns?: readonly EarlierRun[];
  maxAttempts?: number;
  takenBack?: readonly Task[];
  keepGoing?: boolean;
}): string {
  const needs = (task: Task): string =>
    task.dependsOn.length === 0 ? "" : ` (after ${task.dependsOn.map((id) => `#${id}`).join(", ")})`;
  return [
    `Roadmap #${input.roadmap.id}: ${input.roadmap.title}`,
    `Run branch: ${input.runBranch}`,
    `Developers: ${input.developers}`,
    ...(input.maxAttempts === undefined ? [] : [`Attempts per task: ${input.maxAttempts}`]),
    ...(input.keepGoing === true ? ["Keeps going until every task is done or you stop it."] : []),
    ...((input.earlierRuns ?? []).length === 0
      ? []
      : [
          "",
          "Brings in the work of earlier runs first:",
          ...(input.earlierRuns ?? []).map(
            (run) => `  ${run.branch} (tasks ${run.taskIds.map((id) => `#${id}`).join(", ")})${carriesText(run)}`,
          ),
        ]),
    "",
    "Tasks in run order:",
    ...input.runnable.map(
      (task) => `  #${task.id} ${task.title}${needs(task)}${task.workflow === "off" ? " (workflow off)" : ""}`,
    ),
    ...(input.blockedBefore.size === 0
      ? []
      : ["", "Won't run:", ...[...input.blockedBefore].map(([id, reason]) => `  #${id}: ${reason}`)]),
    ...(input.inProgress.length === 0
      ? []
      : ["", "Left alone, in progress:", ...input.inProgress.map((task) => `  #${task.id} ${task.title}`)]),
    ...((input.takenBack ?? []).length === 0
      ? []
      : [
          "",
          "Taken back, in progress but nobody was working on them:",
          ...(input.takenBack ?? []).map((task) => `  #${task.id} ${task.title}`),
        ]),
  ].join("\n");
}
