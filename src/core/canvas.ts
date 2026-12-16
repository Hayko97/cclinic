/**
 * The view model the process pane's snapshot is built from: roadmaps, tasks with their mode, agents and Claude Code
 * sessions, and the transcript entries of a session (gui FR-GUI-120, process-pane). Pure: no I/O.
 */
import { z } from "zod";
import type { AgentSession, RunState, TaskRun, UserAnswer } from "./automation.js";
import { SESSION_ACTIVITY_MS, TRANSCRIPT_MAX_TEXT_CHARS } from "./constants/sessions.js";
import { redact } from "./redaction.js";
import { runSteps, workflowSteps, type StepsView } from "./task-steps.js";
import type { RoadmapOverview, Task, TaskQa, TaskRole, TaskStatus, WorkflowSwitch } from "./tasks.js";
import { answerChoices, isNotesAnswer, isOpenChange, type WorkflowState } from "./workflow.js";

export interface RunSource {
  readonly state: RunState;
  readonly sessions: readonly AgentSession[];
  /** The run still holds the project's run lock. */
  readonly isLive: boolean;
  /** The process running a live run; null for a run that has ended. */
  readonly pid: number | null;
}

export interface CanvasSources {
  readonly overview: RoadmapOverview;
  readonly runs: readonly RunSource[];
  readonly workflows: readonly WorkflowState[];
  /** What couldn't be read, such as a damaged workflow state, shown instead of failing. */
  readonly problems: readonly string[];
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
  /** The answers the waiting question allows, and which of them carry notes for the agent. */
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
  /** Its dependencies that aren't done yet. */
  readonly waitingOn: readonly number[];
  readonly mode: TaskMode | null;
  readonly runId: string | null;
  readonly step: string | null;
  /** The sessions working on it now, and those that did before, newest first. */
  readonly sessions: readonly SessionView[];
  readonly needsYou: boolean;
  readonly change: ChangeView | null;
  /** Its workflow steps, from its run or its workflow state. */
  readonly steps: StepsView | null;
  /** FR-AUTO-052: `devops` tasks are worked on by the DevOps agent. */
  readonly role: TaskRole;
  /** Whether luseen's workflow applies to the task. */
  readonly workflow: WorkflowSwitch;
  /** Whether automated QA runs for the task (FR-MCP-082). */
  readonly qa: TaskQa;
  /** FR-AUTO-051: the failing task the PM added it for in a run, or null. */
  readonly addedForTask: number | null;
  /** Its place in the newest run it was in, with its attempts and its question. */
  readonly run: TaskRunView | null;
}

/** A failed attempt at a task, and its diagnosis, as the process pane shows them: redacted and cut. */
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
  readonly milestones: readonly {
    readonly id: number;
    readonly title: string;
    readonly goal: string | null;
    readonly taskIds: readonly number[];
  }[];
}

export interface CanvasView {
  readonly roadmaps: readonly RoadmapView[];
  readonly unassigned: readonly number[];
  /** Changes keyed by branch, with no task. */
  readonly changes: readonly ChangeView[];
  readonly tasks: readonly TaskView[];
  readonly problems: readonly string[];
}

/**
 * The question waiting for the user, as the process pane shows it: redacted and cut, like all shown text. An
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
 * Sessions working now first, as their step is the task's current one, then the newest. Nothing
 * here changes from one check to the next unless a session does, so an unchanged canvas isn't sent again.
 */
function liveThenNewest(a: SessionView, b: SessionView): number {
  return Number(b.isLive) - Number(a.isLive) || b.lastActivityAt.localeCompare(a.lastActivityAt);
}

function agentSessionView(session: AgentSession, run: RunSource): SessionView {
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
  };
}

function interactiveSessionViews(state: WorkflowState, now: Date): SessionView[] {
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
    };
  });
}

/** Every session luseen knows of: agents of runs (FR-AUTO-039) and the user's own (FR-MCP-045). */
export function allSessions(sources: Pick<CanvasSources, "runs" | "workflows">, now: Date): SessionView[] {
  return [
    ...sources.runs.flatMap((run) => run.sessions.map((session) => agentSessionView(session, run))),
    ...sources.workflows.flatMap((state) => interactiveSessionViews(state, now)),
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
 * The steps of the task's open change worked on by the user, else of the newest run it was in, else of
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
 * The task in the newest run it started in or waits for an answer in. Runs saved before attempts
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

/** Everything the canvas shows, from the task database, runs and workflow states. */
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
        // Asked in its newest run, and not done since, such as by hand.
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
    return {
      id: roadmap.id,
      title: shown(roadmap.title),
      goal: roadmap.goal === null ? null : shown(roadmap.goal),
      status: roadmap.status,
      mode: isRunning ? "ai" : null,
      runId: isRunning ? liveRun.state.runId : null,
      done: own.filter((task) => task.status === "done").length,
      total: own.length,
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
    // Every change keyed by a branch, open and stopped ones first, then the newest.
    changes: sources.workflows
      .filter((state) => state.taskId === null)
      .sort(openThenNewest)
      .map(changeView),
    tasks,
    problems: sources.problems,
  };
}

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
 * One transcript line's messages and tool calls, or that it was skipped. Each text is cut at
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
