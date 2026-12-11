/**
 * The canvas: roadmaps as frames, tasks as cards with their mode, agents and Claude Code sessions, the
 * transcript entries of a session, and the canvas layout (spec: gui). Pure: no I/O.
 */
import { z } from "zod";
import type { AgentSession, RunState, TaskRun, UserAnswer } from "./automation.js";
import {
  LAYOUT,
  LAYOUT_MAX_COORDINATE,
  LAYOUT_MAX_ITEMS,
  LAYOUT_VERSION,
  REVIEW_MAX_FILES,
  SESSION_ACTIVITY_MS,
  SESSION_STALL_MS,
  TOOL_INPUT_SHORT_CHARS,
  TRANSCRIPT_MAX_TEXT_CHARS,
} from "./constants/gui.js";
import { MS_PER_MINUTE } from "./constants/limits.js";
import { redact } from "./redaction.js";
import { runSteps, workflowSteps, type StepsView } from "./task-steps.js";
import type { RoadmapOverview, Task, TaskQa, TaskRole, TaskStatus, WorkflowSwitch } from "./tasks.js";
import { answerChoices, isNotesAnswer, isOpenChange, type WorkflowState } from "./workflow.js";

export interface RunSource {
  readonly state: RunState;
  readonly sessions: readonly AgentSession[];
  /** The run still holds the project's run lock. */
  readonly isLive: boolean;
  /** The process running a live run (FR-GUI-031); null for a run that has ended. */
  readonly pid: number | null;
}

export interface CanvasSources {
  readonly overview: RoadmapOverview;
  readonly runs: readonly RunSource[];
  readonly workflows: readonly WorkflowState[];
  /** What couldn't be read, such as a damaged workflow state, shown instead of failing (FR-GUI-014). */
  readonly problems: readonly string[];
  /** FR-GUI-057: what the transcripts of live sessions show, by session ID. */
  readonly activity?: ReadonlyMap<string, SessionActivity>;
  /** FR-GUI-095: what merging each roadmap's review run would bring, by run ID. */
  readonly reviews?: ReadonlyMap<string, RunReviewSource>;
}

/** FR-GUI-095: a run branch measured against the user's current branch. */
export interface RunReviewSource {
  /** The current branch, or null when `HEAD` is detached. */
  readonly currentBranch: string | null;
  /** Commits on the run branch that `HEAD` doesn't have. */
  readonly commits: number;
  /** Files merging would change. */
  readonly files: readonly string[];
}

export interface ToolCall {
  readonly name: string;
  /** Cut to the short-input length. */
  readonly input: string;
}

/** FR-GUI-057: when a live session's transcript was last written to, and its newest tool call. */
export interface SessionActivity {
  readonly modifiedAt: string;
  readonly currentTool: ToolCall | null;
}

export type SessionRole = AgentSession["role"] | "you";

export interface SessionView {
  readonly id: string;
  readonly source: "agent" | "interactive";
  readonly role: SessionRole;
  readonly step: string | null;
  readonly runId: string | null;
  readonly taskId: number | null;
  readonly startedAt: string;
  readonly lastActivityAt: string;
  readonly isLive: boolean;
  readonly transcriptPath: string;
  /** FR-GUI-057: a live session's newest tool call. */
  readonly currentTool: ToolCall | null;
  /** FR-GUI-057: whole minutes since a live session's transcript was written to, once that's the stall time. */
  readonly quietMinutes: number | null;
}

export type TaskMode = "ai" | "manual";

export interface ChangeView {
  readonly key: string;
  readonly taskId: number | null;
  readonly spec: string;
  readonly step: string;
  readonly status: string;
  readonly reason: string | null;
  readonly approverMode: string;
  readonly qaRuns: number;
  readonly reviews: number;
  readonly decisions: number;
  readonly skips: number;
  readonly pendingQuestion: string | null;
  /** FR-GUI-038: the answers the waiting question allows, and which of them carry notes for the agent. */
  readonly pendingAnswers:
    readonly { readonly value: string; readonly label: string; readonly needsNotes: boolean }[] | null;
  readonly sessions: number;
  readonly startedAt: string;
  readonly updatedAt: string;
}

export interface TaskView {
  readonly id: number;
  readonly title: string;
  readonly description: string | null;
  readonly status: TaskStatus;
  readonly spec: string | null;
  readonly milestoneId: number | null;
  readonly roadmapId: number | null;
  readonly dependsOn: readonly number[];
  /** Its dependencies that aren't done yet (FR-GUI-054). */
  readonly waitingOn: readonly number[];
  readonly mode: TaskMode | null;
  readonly runId: string | null;
  readonly step: string | null;
  /** FR-GUI-077: the sessions working on it now, and those that did before, newest first (FR-GUI-039). */
  readonly sessions: readonly SessionView[];
  readonly needsYou: boolean;
  readonly change: ChangeView | null;
  /** FR-GUI-056: its workflow steps, from its run or its workflow state. */
  readonly steps: StepsView | null;
  /** FR-AUTO-052: `devops` tasks are worked on by the DevOps agent. */
  readonly role: TaskRole;
  /** FR-GUI-104: whether luseen's workflow applies to the task. */
  readonly workflow: WorkflowSwitch;
  /** FR-GUI-112 */
  readonly qa: TaskQa;
  /** FR-AUTO-051: the failing task the PM added it for in a run, or null. */
  readonly addedForTask: number | null;
  /** FR-GUI-092: its place in the newest run it was in, with its attempts and its question. */
  readonly run: TaskRunView | null;
}

/** FR-GUI-092: a failed attempt at a task, and its diagnosis, as the page shows them: redacted and cut. */
export interface AttemptView {
  readonly number: number;
  readonly failedStep: string;
  readonly reason: string;
  readonly diagnosis: {
    readonly cause: string;
    readonly evidence: string;
    readonly fix: string;
  } | null;
}

export interface TaskRunView {
  readonly runId: string;
  readonly isLive: boolean;
  readonly status: TaskRun["status"];
  /** The latest attempt's number, 0 before the first starts. */
  readonly attempt: number;
  readonly attempts: readonly AttemptView[];
  /** FR-AUTO-050: what it asks the user, while its status is `needs-you`. */
  readonly question: string | null;
  /** FR-AUTO-008: the task needing the user that it waits for. */
  readonly waitingFor: number | null;
  /** FR-AUTO-059: the PM's answer in force, which the user may replace with their own. */
  readonly pmAnswer: { readonly question: string; readonly answer: string } | null;
}

export interface RoadmapView {
  readonly id: number;
  readonly title: string;
  readonly goal: string | null;
  readonly status: string;
  readonly mode: "ai" | null;
  readonly runId: string | null;
  readonly done: number;
  readonly total: number;
  /** FR-GUI-056: when its live run started. */
  readonly runStartedAt: string | null;
  /** FR-GUI-029: its live run, as `run.json` has it now. */
  readonly run: LiveRunView | null;
  /** FR-GUI-032: its finished runs, newest first. */
  readonly pastRuns: readonly PastRunView[];
  /** FR-GUI-094: the branch of its live run, else of its review run. */
  readonly branch: string | null;
  /** FR-GUI-095: its newest ended run, to review and merge, or null when there's none. */
  readonly review: ReviewView | null;
  /**
   * FR-GUI-084: the settings to continue with, when its newest run was stopped or reached a plan limit and it still
   * has tasks to do; otherwise null.
   */
  readonly continueWith: ContinueSettings | null;
  readonly milestones: readonly {
    readonly id: number;
    readonly title: string;
    readonly goal: string | null;
    readonly taskIds: readonly number[];
  }[];
}

/** FR-GUI-084: what a stopped run ran with; older runs saved only their developers. */
export interface ContinueSettings {
  readonly developers: number;
  readonly model?: string;
  readonly effort?: string;
  readonly timeoutMinutes?: number;
  readonly maxAttempts?: number;
}

export interface LiveRunView {
  readonly runId: string;
  readonly startedAt: string;
  readonly developers: number;
  readonly runBranch: string;
  /** FR-GUI-031: the process to stop, for a run the GUI didn't start. */
  readonly pid: number | null;
  /** FR-GUI-093: why the run starts no agent now, and until when if it knows. */
  readonly waiting: { readonly reason: string; readonly until: string | null } | null;
  readonly tasks: readonly {
    readonly taskId: number;
    readonly title: string;
    readonly status: string;
    readonly branch: string | null;
    readonly rounds: RunState["tasks"][number]["rounds"];
    readonly reason: string | null;
  }[];
}

export interface PastRunView {
  readonly runId: string;
  readonly startedAt: string;
  readonly finishedAt: string | null;
  readonly outcome: string | null;
  /** FR-AUTO-025: when the plan limit that stopped it resets, if Claude Code said. */
  readonly limitResetsAt: string | null;
  /** FR-GUI-096: its tasks done and blocked, for the notice when it ends. */
  readonly tasksDone: number;
  readonly tasksBlocked: number;
}

export interface ReviewView {
  readonly runId: string;
  readonly outcome: string | null;
  /** The run's own tasks done of its tasks (QA run 1, DEF-4). */
  readonly tasksDone: number;
  readonly tasksTotal: number;
  readonly runBranch: string;
  readonly currentBranch: string | null;
  readonly commits: number;
  readonly fileCount: number;
  /** The first REVIEW_MAX_FILES of the files merging would change. */
  readonly files: readonly string[];
  /** The run branch has nothing `HEAD` doesn't have. */
  readonly isMerged: boolean;
}

/**
 * FR-GUI-095: the runs that may be a roadmap's review run, newest first: its ended runs, or none while one of its
 * runs is live. The first whose branch still exists is the review run.
 */
export function reviewCandidates(runs: readonly RunSource[], roadmapId: number): RunSource[] {
  const own = runs.filter((run) => run.state.roadmapId === roadmapId);
  return own.some((run) => run.isLive) ? [] : own;
}

function reviewView(run: RunSource, source: RunReviewSource): ReviewView {
  return {
    runId: run.state.runId,
    outcome: run.state.outcome,
    tasksDone: run.state.tasks.filter((task) => task.status === "done").length,
    tasksTotal: run.state.tasks.length,
    runBranch: run.state.runBranch,
    currentBranch: source.currentBranch,
    commits: source.commits,
    fileCount: source.files.length,
    files: source.files.slice(0, REVIEW_MAX_FILES),
    isMerged: source.commits === 0,
  };
}

/** Statuses of a run that a user may continue with a new run (FR-GUI-084). */
const CONTINUABLE_OUTCOMES: ReadonlySet<string> = new Set(["interrupted", "limit-reached", "needs-you"]);

function continueSettings(state: RunState): ContinueSettings {
  // Read loosely, since runs saved before these fields existed have only their developers.
  const saved = state as Partial<RunState> & Pick<RunState, "developers">;
  return {
    developers: saved.developers,
    ...(typeof saved.model === "string" ? { model: saved.model } : {}),
    ...(typeof saved.effort === "string" ? { effort: saved.effort } : {}),
    ...(typeof saved.timeoutMinutes === "number" ? { timeoutMinutes: saved.timeoutMinutes } : {}),
    ...(typeof saved.maxAttempts === "number" ? { maxAttempts: saved.maxAttempts } : {}),
  };
}

function liveRunView(run: RunSource): LiveRunView {
  const { state } = run;
  return {
    runId: state.runId,
    startedAt: state.startedAt,
    developers: state.developers,
    runBranch: state.runBranch,
    pid: run.pid,
    waiting:
      state.waiting === undefined || state.waiting === null
        ? null
        : { reason: shown(state.waiting.reason), until: state.waiting.until },
    tasks: state.tasks.map((task) => ({
      taskId: task.taskId,
      title: shown(task.title),
      status: task.status,
      branch: task.branch,
      rounds: task.rounds,
      reason: task.reason === null ? null : shown(task.reason),
    })),
  };
}

export interface CanvasView {
  readonly roadmaps: readonly RoadmapView[];
  readonly unassigned: readonly number[];
  /** FR-GUI-037: changes keyed by branch, with no task. */
  readonly changes: readonly ChangeView[];
  readonly tasks: readonly TaskView[];
  readonly problems: readonly string[];
}

/**
 * FR-GUI-038: the question waiting for the user, as the page shows it: redacted and cut, like all shown text. An
 * answer names this text, so it's compared with what the page saw.
 */
export function waitingQuestion(state: WorkflowState): string | null {
  return state.pending !== null && state.pending.answer === null ? shown(state.pending.question) : null;
}

function changeView(state: WorkflowState): ChangeView {
  const question = waitingQuestion(state);
  return {
    key: state.key,
    taskId: state.taskId,
    spec: state.spec,
    step: state.step,
    status: state.status,
    reason: state.reason === null ? null : shown(state.reason),
    approverMode: state.approverMode,
    qaRuns: state.qaRuns.length,
    reviews: state.reviews.length,
    decisions: state.decisions.length,
    skips: state.skips.length,
    pendingQuestion: question,
    pendingAnswers:
      question === null || state.pending === null
        ? null
        : answerChoices(state.pending, state.pending.answers).map(({ answer, label }) => ({
            value: answer,
            label,
            needsNotes: isNotesAnswer(answer),
          })),
    sessions: state.sessions.length,
    startedAt: state.startedAt,
    updatedAt: state.updatedAt,
  };
}

/**
 * FR-GUI-039: sessions working now first, as their step is the task's current one, then the newest. Nothing
 * here changes from one check to the next unless a session does, so an unchanged canvas isn't sent again.
 */
function liveThenNewest(a: SessionView, b: SessionView): number {
  return Number(b.isLive) - Number(a.isLive) || b.lastActivityAt.localeCompare(a.lastActivityAt);
}

const NO_ACTIVITY = { currentTool: null, quietMinutes: null } as const;

function activityView(
  activity: SessionActivity | undefined,
  now: Date,
): Pick<SessionView, "currentTool" | "quietMinutes"> {
  if (activity === undefined) return NO_ACTIVITY;
  const quietMs = now.getTime() - Date.parse(activity.modifiedAt);
  return {
    currentTool: activity.currentTool,
    quietMinutes: quietMs >= SESSION_STALL_MS ? Math.floor(quietMs / MS_PER_MINUTE) : null,
  };
}

function agentSessionView(session: AgentSession, run: RunSource, activity: Activity, now: Date): SessionView {
  const isLive = run.isLive && session.endedAt === null;
  return {
    id: session.sessionId,
    source: "agent",
    role: session.role,
    step: session.step,
    runId: run.state.runId,
    taskId: session.taskId,
    startedAt: session.startedAt,
    lastActivityAt: session.endedAt ?? session.startedAt,
    isLive,
    transcriptPath: session.transcriptPath,
    ...(isLive ? activityView(activity?.get(session.sessionId), now) : NO_ACTIVITY),
  };
}

type Activity = CanvasSources["activity"];

function interactiveSessionViews(state: WorkflowState, activity: Activity, now: Date): SessionView[] {
  return state.sessions.map((session) => {
    const isLive = now.getTime() - Date.parse(session.lastSeenAt) <= SESSION_ACTIVITY_MS;
    return {
      id: session.sessionId,
      source: "interactive",
      role: "you",
      step: state.step,
      runId: null,
      taskId: state.taskId,
      startedAt: session.firstSeenAt,
      lastActivityAt: session.lastSeenAt,
      isLive,
      transcriptPath: session.transcriptPath,
      ...(isLive ? activityView(activity?.get(session.sessionId), now) : NO_ACTIVITY),
    };
  });
}

/** Every session luseen knows of: agents of runs (FR-AUTO-039) and the user's own (FR-MCP-045). */
export function allSessions(sources: Pick<CanvasSources, "runs" | "workflows" | "activity">, now: Date): SessionView[] {
  return [
    ...sources.runs.flatMap((run) =>
      run.sessions.map((session) => agentSessionView(session, run, sources.activity, now)),
    ),
    ...sources.workflows.flatMap((state) => interactiveSessionViews(state, sources.activity, now)),
  ].sort(liveThenNewest);
}

type TaskInRun = { readonly run: RunSource; readonly taskRun: TaskRun };

/** The newest run where the task's place passes `isShown`, and that place. */
function newestRunOf(
  taskId: number,
  runs: readonly RunSource[],
  isShown: (taskRun: TaskRun) => boolean,
): TaskInRun | undefined {
  const run = runs
    .filter((source) => source.state.tasks.some((item) => item.taskId === taskId && isShown(item)))
    .sort((a, b) => b.state.startedAt.localeCompare(a.state.startedAt))[0];
  const taskRun = run?.state.tasks.find((item) => item.taskId === taskId);
  return run === undefined || taskRun === undefined ? undefined : { run, taskRun };
}

const hasStarted = (taskRun: TaskRun): boolean => taskRun.status !== "waiting";
/** Started, or waiting for a task that needs the user (FR-AUTO-008). Runs saved before this have no `waitingFor`. */
const isStartedOrHeld = (taskRun: TaskRun): boolean => hasStarted(taskRun) || (taskRun.waitingFor ?? null) !== null;

/**
 * FR-GUI-056: the steps of the task's open change worked on by the user, else of the newest run it was in, else of
 * its newest change.
 */
function stepsOf(taskId: number, runs: readonly RunSource[], change: WorkflowState | undefined): StepsView | null {
  if (change !== undefined && isOpenChange(change) && change.approverMode === "user") return workflowSteps(change);
  const newest = newestRunOf(taskId, runs, hasStarted);
  if (newest !== undefined) {
    const { run, taskRun } = newest;
    return runSteps(
      run.sessions.filter((session) => session.taskId === taskId),
      taskRun,
      run.isLive,
    );
  }
  return change === undefined ? null : workflowSteps(change);
}

/** FR-AUTO-059: the PM's answer, when it's the latest; a user's answer after it replaces it. */
function pmAnswerOf(answers: readonly UserAnswer[]): TaskRunView["pmAnswer"] {
  const latest = answers.at(-1);
  return latest?.by === "pm" ? { question: shown(latest.question), answer: shown(latest.answer) } : null;
}

/**
 * FR-GUI-092: the task in the newest run it started in or waits for an answer in. Runs saved before attempts
 * have none.
 */
function taskRunView(taskId: number, runs: readonly RunSource[]): TaskRunView | null {
  const newest = newestRunOf(taskId, runs, isStartedOrHeld);
  if (newest === undefined) return null;
  const { run, taskRun } = newest;
  const saved = taskRun as Partial<TaskRun> & Pick<TaskRun, "status">;
  return {
    runId: run.state.runId,
    isLive: run.isLive,
    status: taskRun.status,
    attempt: saved.attempt ?? 0,
    attempts: (saved.attempts ?? []).map((attempt) => ({
      number: attempt.number,
      failedStep: attempt.failedStep,
      reason: shown(attempt.reason),
      diagnosis:
        attempt.diagnosis === null
          ? null
          : {
              cause: attempt.diagnosis.cause,
              evidence: shown(attempt.diagnosis.evidence),
              fix: shown(attempt.diagnosis.fix),
            },
    })),
    question: typeof saved.question === "string" ? shown(saved.question) : null,
    waitingFor: saved.waitingFor ?? null,
    pmAnswer: pmAnswerOf(saved.answers ?? []),
  };
}

function openThenNewest(a: WorkflowState, b: WorkflowState): number {
  return Number(isOpenChange(b)) - Number(isOpenChange(a)) || b.updatedAt.localeCompare(a.updatedAt);
}

/** FR-GUI-076, FR-GUI-077: everything the canvas shows, from the task database, runs and workflow states. */
export function buildCanvas(sources: CanvasSources, now: Date): CanvasView {
  const { overview } = sources;
  const liveRun = sources.runs.find((run) => run.isLive);
  const sessions = allSessions(sources, now);
  const roadmapOf = new Map<number, number>();
  for (const roadmap of overview.roadmaps)
    for (const milestone of roadmap.milestones) roadmapOf.set(milestone.id, roadmap.id);
  const allTasks: Task[] = [
    ...overview.roadmaps.flatMap((roadmap) => roadmap.milestones.flatMap((milestone) => milestone.tasks)),
    ...overview.unassigned,
  ];
  const statusOf = new Map(allTasks.map((task) => [task.id, task.status]));
  const changeOf = (taskId: number): WorkflowState | undefined =>
    sources.workflows.filter((state) => state.taskId === taskId).sort(openThenNewest)[0];

  const tasks = allTasks.map((task): TaskView => {
    const isInRun = liveRun?.state.tasks.some((run) => run.taskId === task.id && run.status === "running") === true;
    const change = changeOf(task.id);
    const isManual = change !== undefined && isOpenChange(change) && change.approverMode === "user";
    const own = sessions.filter((session) => session.taskId === task.id);
    const liveAgent = own.find((session) => session.source === "agent" && session.runId === liveRun?.state.runId);
    const run = taskRunView(task.id, sources.runs);
    return {
      id: task.id,
      title: shown(task.title),
      description: task.description === null ? null : shown(task.description),
      status: task.status,
      spec: task.spec,
      milestoneId: task.milestoneId,
      roadmapId: task.milestoneId === null ? null : (roadmapOf.get(task.milestoneId) ?? null),
      dependsOn: task.dependsOn,
      waitingOn: task.dependsOn.filter((id) => statusOf.get(id) !== "done"),
      mode: isInRun ? "ai" : isManual ? "manual" : null,
      runId: isInRun ? liveRun.state.runId : null,
      step: isInRun ? (liveAgent?.step ?? null) : isManual ? change.step : null,
      sessions: own,
      needsYou:
        (change?.pending !== null && change?.pending !== undefined && change.pending.answer === null) ||
        // FR-GUI-092: asked in its newest run, and not done since, such as by hand.
        (run?.status === "needs-you" && task.status !== "done"),
      change: change === undefined ? null : changeView(change),
      steps: stepsOf(task.id, sources.runs, change),
      role: task.role,
      workflow: task.workflow,
      qa: task.qa,
      addedForTask: task.addedForTask,
      run,
    };
  });

  const roadmaps = overview.roadmaps.map((roadmap): RoadmapView => {
    const isRunning = liveRun?.state.roadmapId === roadmap.id;
    const own = roadmap.milestones.flatMap((milestone) => milestone.tasks);
    // Listed newest first already (FR-GUI-032).
    const past = sources.runs.filter((run) => !run.isLive && run.state.roadmapId === roadmap.id);
    const newest = sources.runs.find((run) => run.state.roadmapId === roadmap.id);
    const reviewRun = reviewCandidates(sources.runs, roadmap.id).find((run) => sources.reviews?.has(run.state.runId));
    const reviewSource = reviewRun === undefined ? undefined : sources.reviews?.get(reviewRun.state.runId);
    const review = reviewRun === undefined || reviewSource === undefined ? null : reviewView(reviewRun, reviewSource);
    return {
      id: roadmap.id,
      title: shown(roadmap.title),
      goal: roadmap.goal === null ? null : shown(roadmap.goal),
      status: roadmap.status,
      mode: isRunning ? "ai" : null,
      runId: isRunning ? liveRun.state.runId : null,
      done: own.filter((task) => task.status === "done").length,
      total: own.length,
      runStartedAt: isRunning ? liveRun.state.startedAt : null,
      run: isRunning ? liveRunView(liveRun) : null,
      pastRuns: past.map(({ state }) => ({
        runId: state.runId,
        startedAt: state.startedAt,
        finishedAt: state.finishedAt,
        outcome: state.outcome,
        limitResetsAt: state.limitResetsAt ?? null,
        tasksDone: state.tasks.filter((task) => task.status === "done").length,
        tasksBlocked: state.tasks.filter((task) => task.status === "blocked").length,
      })),
      branch: isRunning ? liveRun.state.runBranch : (review?.runBranch ?? null),
      review,
      continueWith:
        !isRunning &&
        newest !== undefined &&
        CONTINUABLE_OUTCOMES.has(newest.state.outcome ?? "") &&
        // Tasks a new run takes; one in progress is left alone, as `luseen auto` leaves it.
        own.some((task) => task.status === "open" || task.status === "blocked")
          ? continueSettings(newest.state)
          : null,
      milestones: roadmap.milestones.map((milestone) => ({
        id: milestone.id,
        title: shown(milestone.title),
        goal: milestone.goal === null ? null : shown(milestone.goal),
        taskIds: milestone.tasks.map((task) => task.id),
      })),
    };
  });

  return {
    roadmaps,
    unassigned: overview.unassigned.map((task) => task.id),
    // FR-GUI-037: every change keyed by a branch, open and stopped ones first, then the newest.
    changes: sources.workflows
      .filter((state) => state.taskId === null)
      .sort(openThenNewest)
      .map(changeView),
    tasks,
    problems: sources.problems,
  };
}

/** FR-GUI-041: where a session's transcript may be read from, if anywhere. */
export type TranscriptLocation =
  { readonly kind: "found"; readonly file: string } | { readonly kind: "missing" } | { readonly kind: "refused" };

/** Where a transcript read got to, and which file it was, so a file replaced meanwhile is noticed. */
export interface TranscriptPosition {
  readonly offset: number;
  readonly fileId: string;
}

export interface TranscriptLines {
  readonly lines: string[];
  readonly next: TranscriptPosition;
  /** The file was replaced or shrank, so these lines start it again and replace what was read before. */
  readonly isRestart: boolean;
  /** Only the newest part was read, because the file was larger than the read limit. */
  readonly isTruncated: boolean;
}

export type TranscriptKind = "user" | "assistant" | "tool-call" | "tool-result";

export interface TranscriptEntry {
  readonly kind: TranscriptKind;
  readonly text: string;
  readonly tool: string | null;
  readonly at: string | null;
}

/** Lines Claude Code writes that aren't part of the conversation, so they're left out without counting as skipped. */
const NOT_CONVERSATION: ReadonlySet<string> = new Set([
  "summary",
  "system",
  "mode",
  "session-owner",
  "file-history-snapshot",
  "attachment",
  "progress",
  "queue-operation",
]);

const blockSchema = z.looseObject({
  type: z.string(),
  text: z.string().optional(),
  name: z.string().optional(),
  input: z.unknown().optional(),
  content: z.unknown().optional(),
});

/** Claude Code's transcript format isn't published, so only what's shown is checked, and anything else is skipped. */
const lineSchema = z.looseObject({
  type: z.string(),
  timestamp: z.string().optional(),
  message: z.looseObject({ content: z.union([z.string(), z.array(blockSchema)]) }).optional(),
});

function shown(text: string, maxChars: number = TRANSCRIPT_MAX_TEXT_CHARS): string {
  const clean = redact(text).text;
  return clean.length > maxChars ? `${clean.slice(0, maxChars)}…` : clean;
}

function resultText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((part) => blockSchema.safeParse(part))
    .map((parsed) => (parsed.success ? (parsed.data.text ?? "") : ""))
    .join("\n");
}

/**
 * FR-GUI-040, FR-GUI-043: one transcript line's messages and tool calls, or that it was skipped. Each text is cut at
 * `maxChars`; a planning conversation passes a larger cap, so a whole reply is shown (FR-PLAN-037).
 */
export function parseTranscriptLine(
  line: string,
  maxChars: number = TRANSCRIPT_MAX_TEXT_CHARS,
): {
  readonly entries: TranscriptEntry[];
  readonly isSkipped: boolean;
} {
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    return { entries: [], isSkipped: true };
  }
  const result = lineSchema.safeParse(parsed);
  if (!result.success) return { entries: [], isSkipped: true };
  const { type, timestamp, message } = result.data;
  if (NOT_CONVERSATION.has(type)) return { entries: [], isSkipped: false };
  if ((type !== "user" && type !== "assistant") || message === undefined) return { entries: [], isSkipped: true };
  const at = timestamp ?? null;
  if (typeof message.content === "string")
    return { entries: [{ kind: type, text: shown(message.content, maxChars), tool: null, at }], isSkipped: false };
  const entries = message.content.flatMap((block): TranscriptEntry[] => {
    if (block.type === "text" && block.text !== undefined)
      return [{ kind: type, text: shown(block.text, maxChars), tool: null, at }];
    if (block.type === "tool_use")
      return [
        { kind: "tool-call", text: shown(JSON.stringify(block.input ?? {}), maxChars), tool: block.name ?? null, at },
      ];
    if (block.type === "tool_result")
      return [{ kind: "tool-result", text: shown(resultText(block.content), maxChars), tool: null, at }];
    // Thinking and other blocks aren't part of what the user reads.
    return [];
  });
  return { entries, isSkipped: false };
}

/** FR-GUI-057: the newest tool call in a transcript's lines, its input cut to the short-input length. */
export function newestToolCall(lines: readonly string[]): ToolCall | null {
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const calls = parseTranscriptLine(lines[index] ?? "").entries.filter((entry) => entry.kind === "tool-call");
    const call = calls.at(-1);
    if (call !== undefined) {
      const input =
        call.text.length > TOOL_INPUT_SHORT_CHARS ? `${call.text.slice(0, TOOL_INPUT_SHORT_CHARS - 1)}…` : call.text;
      return { name: call.tool ?? "tool", input };
    }
  }
  return null;
}

const pointSchema = z.strictObject({
  x: z.number().min(-LAYOUT_MAX_COORDINATE).max(LAYOUT_MAX_COORDINATE),
  y: z.number().min(-LAYOUT_MAX_COORDINATE).max(LAYOUT_MAX_COORDINATE),
});
const layoutKeySchema = z
  .string()
  .regex(/^(roadmap-[1-9]\d{0,9}|task-[1-9]\d{0,9}|unassigned|changes|change-[\w.-]{1,300})$/);
const pointsSchema = z
  .record(layoutKeySchema, pointSchema)
  .refine((points) => Object.keys(points).length <= LAYOUT_MAX_ITEMS, "Too many positions.");

/** FR-GUI-073: frame positions on the canvas, and card positions inside their frame. */
export const layoutSchema = z.strictObject({
  version: z.literal(LAYOUT_VERSION),
  frames: pointsSchema,
  cards: pointsSchema,
});
export type Layout = z.infer<typeof layoutSchema>;
type Point = z.infer<typeof pointSchema>;

/** Within a column, a task comes after the tasks it depends on in that column. */
function inDependencyOrder(ids: readonly number[], tasks: ReadonlyMap<number, TaskView>): number[] {
  const inColumn = new Set(ids);
  const depth = new Map<number, number>();
  const depthOf = (id: number, seen: ReadonlySet<number>): number => {
    const known = depth.get(id);
    if (known !== undefined) return known;
    const parents = (tasks.get(id)?.dependsOn ?? []).filter((parent) => inColumn.has(parent) && !seen.has(parent));
    const value =
      parents.length === 0 ? 0 : 1 + Math.max(...parents.map((parent) => depthOf(parent, new Set([...seen, id]))));
    depth.set(id, value);
    return value;
  };
  return [...ids].sort((a, b) => depthOf(a, new Set()) - depthOf(b, new Set()) || a - b);
}

interface FramePlan {
  readonly key: string;
  readonly columns: readonly (readonly string[])[];
}

function framePlans(view: CanvasView): FramePlan[] {
  const tasks = new Map(view.tasks.map((task) => [task.id, task]));
  const cards = (ids: readonly number[]) => inDependencyOrder(ids, tasks).map((id) => `task-${id}`);
  return [
    ...view.roadmaps.map((roadmap) => ({
      key: `roadmap-${roadmap.id}`,
      columns: roadmap.milestones.map((milestone) => cards(milestone.taskIds)),
    })),
    ...(view.unassigned.length === 0 ? [] : [{ key: "unassigned", columns: [cards(view.unassigned)] }]),
    ...(view.changes.length === 0
      ? []
      : [{ key: "changes", columns: [view.changes.map((change) => `change-${change.key}`)] }]),
  ];
}

/** FR-GUI-080: every card, frame by frame, each frame's columns in order and each task after its dependencies. */
export function cardOrder(view: CanvasView): string[] {
  return framePlans(view).flatMap((plan) => plan.columns.flat());
}

export type NextStep =
  | { readonly kind: "new-project" }
  | { readonly kind: "first-task"; readonly taskId: number }
  | { readonly kind: "generate" }
  | { readonly kind: "plan" }
  | { readonly kind: "run"; readonly roadmapId: number }
  | { readonly kind: "open-run"; readonly roadmapId: number; readonly runId: string }
  | { readonly kind: "review"; readonly roadmapId: number; readonly runId: string };

/**
 * FR-GUI-053: the one step to suggest, checked in this order: not generated, no roadmap, a finished run to review
 * (FR-GUI-096), a roadmap with open tasks and no run, then a run going. Nothing when none applies.
 */
export function nextStep(
  view: CanvasView,
  hasDocuments: boolean,
  project: { readonly isEmpty: boolean; readonly firstTaskId: number | null } = { isEmpty: false, firstTaskId: null },
): NextStep | null {
  // FR-GUI-090: an empty folder starts a new project instead, and a new project's setup ends with its first task.
  if (!hasDocuments) return project.isEmpty ? { kind: "new-project" } : { kind: "generate" };
  if (project.firstTaskId !== null) return { kind: "first-task", taskId: project.firstTaskId };
  if (view.roadmaps.length === 0) return { kind: "plan" };
  // FR-GUI-096: a finished run waits to be reviewed and merged before anything else is suggested.
  const toReview = view.roadmaps.find((roadmap) => roadmap.review !== null && !roadmap.review.isMerged);
  if (toReview?.review !== undefined && toReview.review !== null)
    return { kind: "review", roadmapId: toReview.id, runId: toReview.review.runId };
  const statusOf = new Map(view.tasks.map((task) => [task.id, task.status]));
  const toRun = view.roadmaps.find(
    (roadmap) =>
      roadmap.mode === null &&
      roadmap.milestones.some((milestone) => milestone.taskIds.some((id) => statusOf.get(id) === "open")),
  );
  if (toRun !== undefined) return { kind: "run", roadmapId: toRun.id };
  const running = view.roadmaps.find((roadmap) => roadmap.mode === "ai" && roadmap.runId !== null);
  if (running?.runId !== undefined && running.runId !== null)
    return { kind: "open-run", roadmapId: running.id, runId: running.runId };
  return null;
}

/**
 * FR-GUI-074: a frame is as wide as its columns, each with the room beside it for session nodes (FR-GUI-070);
 * the page draws it and clamps drops to this same width.
 */
export function frameWidth(columnCount: number): number {
  const columns = Math.max(1, columnCount);
  return LAYOUT.framePadding + LAYOUT.framePadding + columns * (LAYOUT.cardWidth + LAYOUT.columnGap);
}

/** Each frame's width, by frame key, so the page never works it out again. */
export function frameWidths(view: CanvasView): Record<string, number> {
  return Object.fromEntries(framePlans(view).map((plan) => [plan.key, frameWidth(plan.columns.length)]));
}

/**
 * FR-GUI-074: frames side by side, each milestone a column, each task after the ones it depends on. A saved
 * position wins; keys of frames and cards that no longer exist are dropped (FR-GUI-075).
 */
export function resolveLayout(view: CanvasView, saved: Layout | undefined): Layout {
  const frames: Record<string, Point> = {};
  const cards: Record<string, Point> = {};
  const plans = framePlans(view);
  const widthOf = (plan: FramePlan) => frameWidth(plan.columns.length);
  // A new frame goes to the right of every frame already placed, by hand or automatically, so none overlap.
  let nextX = 0;
  for (const plan of plans) {
    const point = saved?.frames[plan.key];
    if (point !== undefined) nextX = Math.max(nextX, point.x + widthOf(plan) + LAYOUT.frameGap);
  }
  for (const plan of plans) {
    const point = saved?.frames[plan.key];
    if (point === undefined) {
      frames[plan.key] = { x: nextX, y: 0 };
      nextX += widthOf(plan) + LAYOUT.frameGap;
    } else frames[plan.key] = point;
    plan.columns.forEach((column, columnIndex) => {
      column.forEach((key, row) => {
        cards[key] = saved?.cards[key] ?? {
          x: LAYOUT.framePadding + columnIndex * (LAYOUT.cardWidth + LAYOUT.columnGap),
          y: LAYOUT.frameHeader + row * (LAYOUT.cardHeight + LAYOUT.rowGap),
        };
      });
    });
  }
  return { version: LAYOUT_VERSION, frames, cards };
}

/**
 * FR-GUI-075: only positions of frames and cards on the canvas now, so a removed task's position leaves
 * `layout.json` with the next save, whatever the page that saved it still had.
 */
export function pruneLayout(view: CanvasView, layout: Layout): Layout {
  const known = resolveLayout(view, undefined);
  const keep = (points: Layout["frames"], current: Layout["frames"]) =>
    Object.fromEntries(Object.entries(points).filter(([key]) => Object.hasOwn(current, key)));
  return { version: LAYOUT_VERSION, frames: keep(layout.frames, known.frames), cards: keep(layout.cards, known.cards) };
}

/** The frame Tidy up resets: a roadmap, Unassigned or Changes (FR-GUI-074). */
export const tidyRequestSchema = z.strictObject({
  frame: z.string().regex(/^(roadmap-[1-9]\d{0,9}|unassigned|changes)$/),
});

/** FR-GUI-074: Tidy up forgets a frame's saved positions, so it's placed automatically again. */
export function tidyFrame(view: CanvasView, saved: Layout, frameKey: string): Layout {
  const plan = framePlans(view).find((item) => item.key === frameKey);
  if (plan === undefined) return saved;
  const cardsOfFrame = new Set(plan.columns.flat());
  return {
    version: LAYOUT_VERSION,
    frames: Object.fromEntries(Object.entries(saved.frames).filter(([key]) => key !== frameKey)),
    cards: Object.fromEntries(Object.entries(saved.cards).filter(([key]) => !cardsOfFrame.has(key))),
  };
}
