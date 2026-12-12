/**
 * The process snapshot `luseen process` prints and the process pane draws: who does each step of a change, what
 * each step produced, every QA and review round, the planning flow and a timeline (spec: process-pane). Pure: no I/O.
 */
import { buildCanvas, type CanvasSources, type SessionView, type TaskView } from "./canvas.js";
import { STEP_ROLES, type ChangeEvent, type ProcessRole } from "./change-events.js";
import { AUTO_FOLDER, RUN_REPORT_FILE } from "./constants/agents.js";
import { REVIEWS_FOLDER, SPEC_FILES, SPECS_FOLDER_NAME } from "./constants/paths.js";
import {
  PROCESS_SNAPSHOT_VERSION,
  SNAPSHOT_MAX_BYTES,
  SNAPSHOT_TRIM_EVENTS,
  TEXT_COLUMNS,
  TIMELINE_MAX_EVENTS,
} from "./constants/process.js";
import { DESIGN_FOLDER } from "./constants/design.js";
import type { PlanSession } from "./planning.js";
import { workflowSteps, type StepRow, type StepStatus } from "./task-steps.js";
import type { TaskStatus } from "./tasks.js";
import type { WorkflowSwitch } from "./tasks.js";
import {
  answerChoices,
  isOpenChange,
  stateKey,
  type RequirementChange,
  type ReviewItem,
  type WorkflowState,
} from "./workflow.js";

/** What luseen read for a change besides its state: from Git and the review doc's folder. */
export interface ChangeFacts {
  /** FR-PANE-014: requirements changed since `baseCommit`, or null when that can't be worked out. */
  readonly requirementChanges: readonly RequirementChange[] | null;
  readonly hasReviewDoc: boolean;
  /** FR-PANE-014: the commit that holds the change, once it's committed. */
  readonly commit: { readonly hash: string; readonly subject: string } | null;
}

export interface ProcessSources {
  readonly canvas: CanvasSources;
  /** FR-PANE-019: each change's events by its key, and the lines that couldn't be read. */
  readonly events: ReadonlyMap<string, { readonly events: readonly ChangeEvent[]; readonly skipped: number }>;
  /** By `factsKey`, as an open change and a kept ended one can share a key. */
  readonly facts: ReadonlyMap<string, ChangeFacts>;
  readonly plans: readonly PlanSession[];
  /** Runs whose folder has its report. */
  readonly runReports: ReadonlySet<string>;
  readonly currentBranch: string | null;
  readonly workflow: WorkflowSwitch;
  /** Where the specs are, relative to the project, such as `.luseen/sdd`. */
  readonly documentsFolder: string;
}

export interface ProcessDocument {
  readonly label: string;
  /** Relative to the project; null for what isn't a file, such as a preview link. */
  readonly path: string | null;
  readonly detail: string | null;
}

export interface FlowRound {
  readonly round: number;
  readonly state: StepStatus;
  readonly at: string | null;
  readonly roles: readonly ProcessRole[];
  /** QA: whether it passed, and its failing test cases. */
  readonly passed?: boolean;
  readonly failures?: readonly string[];
  /** Review: its verdict, finding counts and, when recorded, the findings' text (FR-PANE-021). */
  readonly verdict?: string;
  readonly findings?: { readonly blocking: number; readonly shouldFix: number; readonly nit: number };
  readonly items?: readonly ReviewItem[];
  /** FR-PANE-012: where the work went back to after this round. */
  readonly loopsBackTo: "implement" | "spec" | null;
}

export interface FlowStep {
  readonly step: string;
  readonly state: StepStatus;
  readonly roles: readonly ProcessRole[];
  readonly rounds: readonly FlowRound[];
  readonly documents: readonly ProcessDocument[];
}

export interface ProcessFlow {
  readonly source: "workflow" | "run";
  readonly runId: string | null;
  readonly steps: readonly FlowStep[];
}

export interface ChangeSnapshot {
  readonly key: string;
  readonly title: string | null;
  readonly taskId: number | null;
  readonly spec: string;
  readonly changeType: string;
  readonly qa: string;
  readonly status: string;
  readonly step: string;
  readonly reason: string | null;
  readonly waiting: { readonly question: string; readonly answers: readonly string[] } | null;
  readonly startedAt: string;
  readonly updatedAt: string;
  /** Null once left out to keep the snapshot small (FR-PANE-018). */
  readonly flow: ProcessFlow | null;
}

export interface TaskSnapshot {
  readonly id: number;
  readonly title: string;
  readonly status: TaskStatus;
  readonly spec: string | null;
  readonly dependsOn: readonly number[];
  /** FR-PANE-015: where its newest change or run is, and who works on it now. */
  readonly now: { readonly step: string; readonly state: StepStatus; readonly role: ProcessRole | null } | null;
  readonly flow: ProcessFlow | null;
}

export interface RoadmapSnapshot {
  readonly id: number;
  readonly title: string;
  readonly goal: string | null;
  readonly status: string;
  readonly done: number;
  readonly total: number;
  readonly runId: string | null;
  readonly milestones: readonly {
    readonly id: number;
    readonly title: string;
    readonly tasks: readonly TaskSnapshot[];
  }[];
}

export type PhaseState = "done" | "current" | "not-started";

export interface PlanningSnapshot {
  readonly id: string;
  readonly target: string;
  readonly status: string;
  readonly summary: string;
  readonly phases: readonly { readonly name: string; readonly state: PhaseState; readonly startedAt: string | null }[];
  readonly waiting: readonly { readonly question: string; readonly options: readonly string[] }[] | null;
}

export interface TimelineEvent {
  readonly at: string;
  readonly role: ProcessRole;
  readonly step: string;
  readonly text: string;
}

export interface ProcessSnapshot {
  readonly version: typeof PROCESS_SNAPSHOT_VERSION;
  readonly generatedAt: string;
  readonly workflow: WorkflowSwitch;
  /** FR-PANE-010: the change shown first, or null when the project has never had one. */
  readonly change: ChangeSnapshot | null;
  /** Every change in the workflow folder, the shown one first, so the pane can pick another. */
  readonly changes: readonly ChangeSnapshot[];
  readonly roadmaps: readonly RoadmapSnapshot[];
  readonly unassigned: readonly TaskSnapshot[];
  readonly planning: readonly PlanningSnapshot[];
  readonly timeline: readonly TimelineEvent[];
  /** FR-PANE-018: what was left out to keep the snapshot small. */
  readonly omitted: { readonly events: number; readonly changes: number };
  readonly skippedEventLines: number;
  readonly problems: readonly string[];
}

/** One change among those sharing a key: its key and when it started. */
export function factsKey(state: Pick<WorkflowState, "key" | "startedAt">): string {
  return `${state.key}@${state.startedAt}`;
}

function unique<T>(values: readonly T[]): T[] {
  return [...new Set(values)];
}

function approverRole(state: WorkflowState): ProcessRole {
  return state.approverMode === "pm-agent" ? "pm" : "you";
}

/** FR-PANE-013: who did each step of a change the user or the PM agent approves. */
function changeRoles(state: WorkflowState, step: string): ProcessRole[] {
  const approver = approverRole(state);
  const gates = new Set(state.decisions.map((decision) => decision.gate));
  const isAsked = (gate: string): boolean => gates.has(gate as never) || state.pending?.gate === gate;
  switch (step) {
    case "spec":
      return unique<ProcessRole>([
        "developer",
        ...(state.files.some((file) => file.startsWith(`${DESIGN_FOLDER}/`)) ? (["designer"] as const) : []),
        ...(isAsked("G1") ? [approver] : []),
      ]);
    case "commit":
      return unique<ProcessRole>(["developer", ...(isAsked("G6") ? [approver] : [])]);
    case "approval":
      return [approver];
    default:
      return [STEP_ROLES[step as keyof typeof STEP_ROLES]];
  }
}

function specDocuments(
  state: WorkflowState,
  facts: ChangeFacts | undefined,
  documentsFolder: string,
): ProcessDocument[] {
  const folder = `${documentsFolder}/${SPECS_FOLDER_NAME}/${state.spec}`;
  const changed = facts?.requirementChanges ?? null;
  const ids =
    changed === null ? [] : unique(changed.filter((one) => one.kind !== "removed").map((one) => one.id)).sort();
  return [
    { label: SPEC_FILES.SPEC, path: `${folder}/${SPEC_FILES.SPEC}`, detail: ids.length === 0 ? null : ids.join(", ") },
    { label: SPEC_FILES.VALIDATION, path: `${folder}/${SPEC_FILES.VALIDATION}`, detail: null },
    { label: SPEC_FILES.VERIFICATION, path: `${folder}/${SPEC_FILES.VERIFICATION}`, detail: null },
    ...(facts?.hasReviewDoc === true
      ? [{ label: "Review doc", path: `${REVIEWS_FOLDER}/${state.spec}/review.md`, detail: null }]
      : []),
  ];
}

function changeDocuments(
  state: WorkflowState,
  step: string,
  facts: ChangeFacts | undefined,
  documentsFolder: string,
): ProcessDocument[] {
  if (step === "spec") return specDocuments(state, facts, documentsFolder);
  if (step === "preview" && state.preview !== null)
    return [
      {
        label: state.preview.isRunning ? "Preview" : "Preview (not running)",
        path: null,
        detail: state.preview.detail,
      },
    ];
  if (step === "commit" && facts?.commit != null)
    return [{ label: "Commit", path: null, detail: `${facts.commit.hash} ${facts.commit.subject}` }];
  return [];
}

function changeRound(state: WorkflowState, row: StepRow): FlowRound {
  const round = row.round ?? 1;
  const roles = changeRoles(state, row.step);
  if (row.step === "qa") {
    const run = state.qaRuns[round - 1];
    if (run === undefined) return { round, state: row.status, at: null, roles, loopsBackTo: null };
    return {
      round,
      state: row.status,
      at: run.at,
      roles,
      passed: run.passed,
      failures: run.failures,
      loopsBackTo: run.passed ? null : "implement",
    };
  }
  const review = state.reviews[round - 1];
  if (review === undefined) return { round, state: row.status, at: null, roles, loopsBackTo: null };
  return {
    round,
    state: row.status,
    at: review.at,
    roles,
    verdict: review.verdict,
    findings: review.findings,
    ...(review.items === undefined ? {} : { items: review.items }),
    loopsBackTo: review.verdict === "changes" ? "implement" : null,
  };
}

/** FR-PANE-011 to FR-PANE-014: a change's steps from spec to commit, as `workflowSteps` works them out. */
export function changeFlow(state: WorkflowState, facts: ChangeFacts | undefined, documentsFolder: string): ProcessFlow {
  const rows = workflowSteps(state).rows;
  const steps = unique(rows.map((row) => row.step)).map((step): FlowStep => {
    const own = rows.filter((row) => row.step === step);
    const rounds = own.some((row) => row.round !== null) ? own.map((row) => changeRound(state, row)) : [];
    return {
      step,
      state: own.at(-1)?.status ?? "not-started",
      roles: changeRoles(state, step),
      rounds,
      documents: changeDocuments(state, step, facts, documentsFolder),
    };
  });
  return { source: "workflow", runId: null, steps };
}

/** Review steps whose round sending work back returns it to this step. */
const LOOPS_BACK: Readonly<Record<string, "implement" | "spec">> = {
  qa: "implement",
  review: "implement",
  "spec-review": "spec",
};

/** FR-PANE-011, FR-PANE-013: a task's steps in an auto run, one round per agent session, with its roles. */
export function runFlow(
  rows: readonly StepRow[],
  sessions: readonly SessionView[],
  runId: string,
  hasReport: boolean,
): ProcessFlow {
  const roleOf = new Map(sessions.map((session) => [session.id, session.role as ProcessRole]));
  const steps = unique(rows.map((row) => row.step)).map((step): FlowStep => {
    const own = rows.filter((row) => row.step === step);
    const rounds = own.map((row, index): FlowRound => {
      const role = row.sessionId === null ? undefined : roleOf.get(row.sessionId);
      const isSentBack = row.status === "sent-back" || (row.status === "failed" && step in LOOPS_BACK);
      return {
        round: row.round ?? index + 1,
        state: row.status,
        at: row.endedAt ?? row.startedAt,
        roles: role === undefined ? [] : [role],
        loopsBackTo: isSentBack ? (LOOPS_BACK[step] ?? null) : null,
      };
    });
    return {
      step,
      state: own.at(-1)?.status ?? "not-started",
      roles: unique(rounds.flatMap((round) => round.roles)),
      rounds: own.length > 1 || own[0]?.round != null ? rounds : [],
      documents:
        step === "merge" && hasReport
          ? [{ label: "Run report", path: `${AUTO_FOLDER}/${runId}/${RUN_REPORT_FILE}`, detail: null }]
          : [],
    };
  });
  return { source: "run", runId, steps };
}

function openThenNewest(a: WorkflowState, b: WorkflowState): number {
  return Number(isOpenChange(b)) - Number(isOpenChange(a)) || b.updatedAt.localeCompare(a.updatedAt);
}

function changeSnapshot(state: WorkflowState, sources: ProcessSources): ChangeSnapshot {
  const pending = state.pending;
  return {
    key: state.key,
    title: state.title,
    taskId: state.taskId,
    spec: state.spec,
    changeType: state.changeType,
    qa: state.qa,
    status: state.status,
    step: state.step,
    reason: state.reason,
    waiting:
      pending === null || pending.answer !== null
        ? null
        : {
            question: pending.question,
            answers: answerChoices(pending, pending.answers).map((choice) => choice.label),
          },
    startedAt: state.startedAt,
    updatedAt: state.updatedAt,
    flow: changeFlow(state, sources.facts.get(factsKey(state)), sources.documentsFolder),
  };
}

/** States in which a step's agent is still at work, or waiting for an answer. */
const ACTIVE_STATES: ReadonlySet<StepStatus> = new Set(["running", "waiting"]);

function taskSnapshot(task: TaskView, sources: ProcessSources): TaskSnapshot {
  let flow: ProcessFlow | null = null;
  if (task.steps?.source === "workflow") {
    const state = sources.canvas.workflows.filter((one) => one.taskId === task.id).sort(openThenNewest)[0];
    if (state !== undefined) flow = changeFlow(state, sources.facts.get(factsKey(state)), sources.documentsFolder);
  } else if (task.steps?.source === "run" && task.run !== null) {
    flow = runFlow(task.steps.rows, task.sessions, task.run.runId, sources.runReports.has(task.run.runId));
  }
  const current = flow?.steps.filter((step) => step.state !== "not-started").at(-1);
  const live = task.sessions.find((session) => session.isLive);
  return {
    id: task.id,
    title: task.title,
    status: task.status,
    spec: task.spec,
    dependsOn: task.dependsOn,
    now:
      current === undefined
        ? null
        : {
            step: current.step,
            state: current.state,
            role:
              (live?.role as ProcessRole | undefined) ??
              (ACTIVE_STATES.has(current.state) ? (current.roles[0] ?? null) : null),
          },
    flow,
  };
}

const PROJECT_FLOW = ["interview", "brief", "specs", "roadmap", "design"] as const;

/** FR-PANE-016: a new project's phases, from the session's phase and whether a brief is waiting. */
function projectPhases(session: PlanSession): PlanningSnapshot["phases"] {
  const project = session.project;
  if (project === null) return [];
  const reached =
    project.phase === "brief"
      ? project.brief === null
        ? 0
        : 1
      : project.phase === "done"
        ? PROJECT_FLOW.length
        : PROJECT_FLOW.indexOf(project.phase);
  return PROJECT_FLOW.map((name, index) => ({
    name,
    state: index < reached ? "done" : index === reached ? "current" : "not-started",
    startedAt: name === "interview" ? session.createdAt : (project.phaseStartedAt[name] ?? null),
  }));
}

/** FR-PANE-016: a roadmap or task session: the interview, the proposal, then how it ended. */
function proposalPhases(session: PlanSession): PlanningSnapshot["phases"] {
  const hasProposal = session.proposal !== null;
  const phases: { name: string; state: PhaseState; startedAt: string | null }[] = [
    {
      name: "interview",
      state: hasProposal || session.status !== "open" ? "done" : "current",
      startedAt: session.createdAt,
    },
    {
      name: "proposal",
      state: session.status !== "open" ? "done" : hasProposal ? "current" : "not-started",
      startedAt: session.proposal?.proposedAt ?? null,
    },
  ];
  if (session.status !== "open") phases.push({ name: session.status, state: "done", startedAt: session.updatedAt });
  return phases;
}

function planningSnapshot(session: PlanSession): PlanningSnapshot {
  const questions = session.questions;
  const isWaiting =
    session.status === "open" && questions !== null && questions.answers.every((answer) => answer === null);
  return {
    id: session.id,
    target: session.target.kind,
    status: session.status,
    summary: session.summary,
    phases: session.target.kind === "new-project" ? projectPhases(session) : proposalPhases(session),
    waiting: isWaiting
      ? questions.questions.map((question) => ({
          question: question.question,
          options: question.options.map((option) => option.label),
        }))
      : null,
  };
}

const ROLE_NAMES: Readonly<Record<ProcessRole, string>> = {
  pm: "PM",
  developer: "Developer",
  designer: "Designer",
  qa: "QA",
  reviewer: "Reviewer",
  devops: "DevOps",
  diagnosis: "Diagnosis",
  you: "You",
};

export function roleName(role: ProcessRole): string {
  return ROLE_NAMES[role];
}

/** FR-PANE-017: what the live run's agents did, as timeline events. */
function runEvents(sources: ProcessSources): TimelineEvent[] {
  const live = sources.canvas.runs.find((run) => run.isLive);
  if (live === undefined) return [];
  return live.sessions.flatMap((session): TimelineEvent[] => {
    const role = session.role as ProcessRole;
    const who = `${roleName(role)} (task ${session.taskId})`;
    const started = { at: session.startedAt, role, step: session.step, text: `${who} started ${session.step}` };
    if (session.endedAt === null) return [started];
    const result = session.exitCode === 0 ? "finished" : "failed";
    return [started, { at: session.endedAt, role, step: session.step, text: `${who} ${result} ${session.step}` }];
  });
}

/** FR-PANE-010, edge case: the open change of the current branch first, then other open ones, then the newest. */
function shownOrder(states: readonly WorkflowState[], currentBranch: string | null): WorkflowState[] {
  const branchKey = currentBranch === null ? undefined : stateKey(null, currentBranch);
  const isBranchOpen = (state: WorkflowState): number => Number(isOpenChange(state) && state.key === branchKey);
  return [...states].sort((a, b) => isBranchOpen(b) - isBranchOpen(a) || openThenNewest(a, b));
}

function sizeOf(snapshot: ProcessSnapshot): number {
  return Buffer.byteLength(JSON.stringify(snapshot));
}

/** FR-PANE-018: the oldest timeline events, then the oldest ended changes' flows, left out until it fits. */
function withinSize(snapshot: ProcessSnapshot, maxBytes: number): ProcessSnapshot {
  let fitted = snapshot;
  while (sizeOf(fitted) > maxBytes && fitted.timeline.length > 0) {
    const dropped = Math.min(SNAPSHOT_TRIM_EVENTS, fitted.timeline.length);
    fitted = {
      ...fitted,
      timeline: fitted.timeline.slice(0, fitted.timeline.length - dropped),
      omitted: { ...fitted.omitted, events: fitted.omitted.events + dropped },
    };
  }
  const changes = [...fitted.changes];
  for (let index = changes.length - 1; index > 0 && sizeOf(fitted) > maxBytes; index -= 1) {
    const change = changes[index];
    if (change === undefined || change.flow === null || isOpenStatus(change.status)) continue;
    changes[index] = { ...change, flow: null };
    fitted = { ...fitted, changes: [...changes], omitted: { ...fitted.omitted, changes: fitted.omitted.changes + 1 } };
  }
  return fitted;
}

function isOpenStatus(status: string): boolean {
  return status === "open" || status === "stopped";
}

/** FR-PANE-009 to FR-PANE-018: the whole snapshot. */
export function buildProcess(
  sources: ProcessSources,
  now: Date,
  maxBytes: number = SNAPSHOT_MAX_BYTES,
): ProcessSnapshot {
  const canvas = buildCanvas(sources.canvas, now);
  const taskById = new Map(canvas.tasks.map((task) => [task.id, taskSnapshot(task, sources)]));
  const tasksOf = (ids: readonly number[]): TaskSnapshot[] =>
    ids.flatMap((id) => {
      const task = taskById.get(id);
      return task === undefined ? [] : [task];
    });
  const ordered = shownOrder(sources.canvas.workflows, sources.currentBranch);
  const changes = ordered.map((state) => changeSnapshot(state, sources));
  const shown = ordered[0];
  const ownEvents =
    shown === undefined
      ? []
      : (sources.events.get(shown.key)?.events ?? []).filter((event) => event.change === shown.startedAt);
  const allEvents = [
    ...ownEvents.map((event) => ({ at: event.at, role: event.role, step: event.step, text: event.text })),
    ...runEvents(sources),
  ].sort((a, b) => b.at.localeCompare(a.at));
  const snapshot: ProcessSnapshot = {
    version: PROCESS_SNAPSHOT_VERSION,
    generatedAt: now.toISOString(),
    workflow: sources.workflow,
    change: changes[0] ?? null,
    changes,
    roadmaps: canvas.roadmaps.map((roadmap) => ({
      id: roadmap.id,
      title: roadmap.title,
      goal: roadmap.goal,
      status: roadmap.status,
      done: roadmap.done,
      total: roadmap.total,
      runId: roadmap.runId,
      milestones: roadmap.milestones.map((milestone) => ({
        id: milestone.id,
        title: milestone.title,
        tasks: tasksOf(milestone.taskIds),
      })),
    })),
    unassigned: tasksOf(canvas.unassigned),
    planning: [...sources.plans]
      .sort(
        (a, b) => Number(b.status === "open") - Number(a.status === "open") || b.updatedAt.localeCompare(a.updatedAt),
      )
      .map(planningSnapshot),
    timeline: allEvents.slice(0, TIMELINE_MAX_EVENTS),
    omitted: { events: 0, changes: 0 },
    skippedEventLines: [...sources.events.values()].reduce((sum, file) => sum + file.skipped, 0),
    problems: canvas.problems,
  };
  const fitted = withinSize(snapshot, maxBytes);
  return { ...fitted, change: fitted.changes[0] ?? null };
}

/** FR-PANE-026: each state's mark, as the terminal pane and the text output show it. */
export const STATE_MARKS: Readonly<Record<StepStatus, string>> = {
  passed: "✓",
  running: "●",
  waiting: "…",
  failed: "✗",
  "sent-back": "↺",
  skipped: "–",
  "not-started": "○",
};

function stepLines(flow: ProcessFlow): string[] {
  return flow.steps.flatMap((step) => {
    const roles = step.roles.map(roleName).join(", ");
    const documents = step.documents.map((document) =>
      [document.path ?? document.label, document.detail === null ? "" : ` (${document.detail})`].join(""),
    );
    const head = `  ${STATE_MARKS[step.state]} ${step.step.padEnd(TEXT_COLUMNS.step)} ${step.state.padEnd(TEXT_COLUMNS.state)} ${roles}`;
    const rounds = step.rounds.flatMap((round) => [
      `      ${STATE_MARKS[round.state]} round ${round.round} ${round.state}${round.failures?.length ? `: ${round.failures.join(", ")}` : ""}`,
      ...(round.loopsBackTo === null ? [] : [`      ↺ back to ${round.loopsBackTo === "spec" ? "Spec" : "Implement"}`]),
    ]);
    return [head, ...documents.map((line) => `      ${line}`), ...rounds];
  });
}

/** FR-PANE-009: the snapshot as readable text. */
export function renderProcessText(snapshot: ProcessSnapshot): string {
  const lines: string[] = [];
  const change = snapshot.change;
  if (change === null) lines.push("No change yet.");
  else {
    lines.push(
      `Change: ${change.title ?? change.key} (spec ${change.spec}${change.taskId === null ? "" : `, task ${change.taskId}`}): ${change.status} at ${change.step}`,
    );
    if (change.flow !== null) lines.push(...stepLines(change.flow));
    if (change.waiting !== null)
      lines.push(
        `Waiting for you: ${change.waiting.question.split("\n")[0] ?? ""} (${change.waiting.answers.join(" / ")})`,
      );
  }
  for (const plan of snapshot.planning)
    lines.push(
      `Planning ${plan.id} (${plan.target}, ${plan.status}): ${plan.phases.map((phase) => `${phase.name} ${phase.state === "done" ? "✓" : phase.state === "current" ? "●" : "○"}`).join(" → ")}`,
    );
  if (snapshot.roadmaps.length === 0) lines.push("No roadmap yet.");
  for (const roadmap of snapshot.roadmaps) {
    lines.push(`Roadmap ${roadmap.id}: ${roadmap.title} (${roadmap.done}/${roadmap.total} done)`);
    for (const task of roadmap.milestones.flatMap((milestone) => milestone.tasks))
      lines.push(
        `  ${task.id}. ${task.title} [${task.status}]${task.now === null ? "" : ` ${task.now.step} ${task.now.state}${task.now.role === null ? "" : ` · ${roleName(task.now.role)}`}`}`,
      );
  }
  if (snapshot.timeline.length > 0) {
    lines.push("Timeline, newest first:");
    for (const event of snapshot.timeline)
      lines.push(`  ${event.at}  ${roleName(event.role).padEnd(TEXT_COLUMNS.role)} ${event.text}`);
  }
  return lines.join("\n");
}
