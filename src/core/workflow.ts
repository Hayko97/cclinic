/** The steps and gates of one change, as the MCP server runs them (spec: mcp-server). Pure: no I/O. */
import { z } from "zod";
import { REVIEWS_FOLDER } from "./constants/paths.js";
import {
  APPROVAL_QUESTION_LIMITS,
  REVIEW_ITEM_LIMITS,
  WORKFLOW_LIMITS,
  WORKFLOW_STATE_VERSION,
} from "./constants/workflow.js";
import { redact } from "./redaction.js";
import { specNameSchema, TASK_LIMITS, textSchema } from "./tasks.js";

export const STEPS = ["spec", "implement", "qa", "review", "preview", "approval", "commit", "done"] as const;
export type Step = (typeof STEPS)[number];
export const CHANGE_TYPES = ["feature", "bug", "no-behaviour"] as const;
export type ChangeType = (typeof CHANGE_TYPES)[number];
export const APPROVERS = ["user", "pm-agent"] as const;
export type Approver = (typeof APPROVERS)[number];
export const GATES = ["G1", "G2", "G3", "G4", "G5", "G6"] as const;
export type Gate = (typeof GATES)[number];
/** Steps whose gate the user may agree to skip (FR-MCP-026). Approvals and the commit are never skipped. */
export const SKIPPABLE_STEPS = ["spec", "qa", "review", "preview"] as const;
export type SkippableStep = (typeof SKIPPABLE_STEPS)[number];
export const REVIEW_VERDICTS = ["approve", "changes"] as const;
export const CHANGE_STATUSES = ["open", "stopped", "blocked", "done"] as const;
/** FR-MCP-085: a change runs automated QA, or the user tests it by hand. */
export const CHANGE_QA_STATES = ["on", "off"] as const;
export type ChangeQa = (typeof CHANGE_QA_STATES)[number];

/** Gates that only an approver can pass, with the answers they accept (FR-MCP-018, FR-MCP-024, FR-MCP-025). */
export const GATE_ANSWERS = {
  G1: ["approve", "refine", "review-doc"],
  G5: ["approve", "request changes"],
  G6: ["yes", "no"],
} as const;
export type AskedGate = keyof typeof GATE_ANSWERS;
const ASKED_GATES = Object.keys(GATE_ANSWERS) as AskedGate[];
export const CONFIRM_ANSWERS = ["yes", "no"] as const;
/** Answers that carry the user's notes to the agent. */
const ANSWERS_WITH_NOTES: readonly string[] = ["refine", "request changes"];

/** The gate a change must pass to enter each step. */
const GATE_INTO: Readonly<Record<Step, Gate | undefined>> = {
  spec: undefined,
  implement: "G1",
  qa: undefined,
  review: "G2",
  preview: "G3",
  approval: "G4",
  commit: "G5",
  done: "G6",
};
const SKIPPED_GATE: Readonly<Record<SkippableStep, Gate>> = { spec: "G1", qa: "G2", review: "G3", preview: "G4" };
const GATE_TITLES: Readonly<Record<Gate, string>> = {
  G1: "G1 spec approved",
  G2: "G2 QA passed",
  G3: "G3 review approved",
  G4: "G4 preview tried",
  G5: "G5 change approved",
  G6: "G6 commit agreed",
};
/** Steps a wrong spec can be sent back from (FR-MCP-027). */
const RESETTABLE_STEPS: readonly Step[] = ["implement", "qa", "review", "preview", "approval"];

const reasonSchema = z.string().trim().min(1, "A reason is required.").max(TASK_LIMITS.text);
const taskIdSchema = z.number().int().positive();
const findingsSchema = z.strictObject({
  blocking: z.number().int().min(0),
  shouldFix: z.number().int().min(0),
  nit: z.number().int().min(0),
});

export const beginInputSchema = z.strictObject({
  changeType: z.enum(CHANGE_TYPES),
  spec: specNameSchema,
  taskId: taskIdSchema.optional(),
  /** FR-MCP-010: names the change, for the task its approval adds when it has none (FR-MCP-069). */
  title: z.string().trim().min(1).max(TASK_LIMITS.title).optional(),
});
export const advanceInputSchema = z.strictObject({
  to: z.enum(STEPS.slice(1) as [Step, ...Step[]]),
  summary: z.string().trim().min(1).max(APPROVAL_QUESTION_LIMITS.summaryChars).optional(),
});
export const skipInputSchema = z.strictObject({ step: z.enum(SKIPPABLE_STEPS), reason: reasonSchema });
export const resetInputSchema = z.strictObject({ reason: reasonSchema });
export const qaReportInputSchema = z.strictObject({
  passed: z.boolean(),
  failures: z.array(textSchema).default([]),
});
export const REVIEW_SEVERITIES = ["blocking", "should-fix", "nit"] as const;
/** FR-PANE-021: one finding of a code review, as text. */
const reviewItemSchema = z.strictObject({
  severity: z.enum(REVIEW_SEVERITIES),
  text: z.string().trim().min(1).max(REVIEW_ITEM_LIMITS.maxTextChars),
  file: z.string().trim().min(1).max(TASK_LIMITS.title).optional(),
  line: z.number().int().positive().optional(),
});
export type ReviewItem = z.infer<typeof reviewItemSchema>;
export const reviewReportInputSchema = z.strictObject({
  verdict: z.enum(REVIEW_VERDICTS),
  findings: findingsSchema,
  items: z.array(reviewItemSchema).max(REVIEW_ITEM_LIMITS.maxItems).optional(),
});
export const taskBlockInputSchema = z.strictObject({ id: taskIdSchema, reason: reasonSchema });
export const taskIdInputSchema = z.strictObject({ id: taskIdSchema });
export const tasksListInputSchema = z.strictObject({ includeDone: z.boolean().optional() });
/** FR-MCP-081: without a task, the project's switch. */
export const workflowSwitchInputSchema = z.strictObject({ enabled: z.boolean(), taskId: taskIdSchema.optional() });
export const autoStatusInputSchema = z.strictObject({
  runId: z
    .string()
    .regex(/^[\w-]+$/)
    .optional(),
});

const atSchema = z.string();
const pendingSchema = z.strictObject({
  kind: z.enum(["gate", "skip", "resume", "end", "end-files", "switch-off", "qa"]),
  gate: z.enum(ASKED_GATES as [AskedGate, ...AskedGate[]]).nullable(),
  step: z.enum(SKIPPABLE_STEPS).nullable(),
  reason: z.string().nullable(),
  question: z.string(),
  answers: z.array(z.string()),
  answer: z.string().nullable(),
  notes: z.string().nullable(),
  /** FR-MCP-059: asked as a question card. Older states have none. */
  isCard: z.boolean().optional(),
  /** FR-MCP-061: the card that gave `answer`, checked against its session's transcript (FR-MCP-062). */
  cardAnswer: z.strictObject({ toolUseId: z.string(), sessionId: z.string() }).nullable().optional(),
});

/** The saved state of one change. Parsed when read, so a damaged file is refused rather than trusted. */
export const workflowStateSchema = z.strictObject({
  version: z.literal(WORKFLOW_STATE_VERSION),
  key: z.string(),
  taskId: taskIdSchema.nullable(),
  spec: z.string(),
  changeType: z.enum(CHANGE_TYPES),
  approverMode: z.enum(APPROVERS),
  step: z.enum(STEPS),
  status: z.enum(CHANGE_STATUSES),
  reason: z.string().nullable(),
  qaRuns: z.array(z.strictObject({ passed: z.boolean(), failures: z.array(z.string()), at: atSchema })),
  reviews: z.array(
    z.strictObject({
      verdict: z.enum(REVIEW_VERDICTS),
      findings: findingsSchema,
      /** FR-PANE-021: the findings as text, when the review gave them. Older reviews have none. */
      items: z.array(reviewItemSchema).optional(),
      at: atSchema,
    }),
  ),
  /** Runs before these indexes don't count toward the limits, after the user replied (FR-INSTR-027). */
  qaCountFrom: z.number().int().min(0),
  reviewCountFrom: z.number().int().min(0),
  /** Results before these indexes were for code that changed since, so no gate accepts them. */
  qaValidFrom: z.number().int().min(0),
  reviewValidFrom: z.number().int().min(0),
  preview: z.strictObject({ isRunning: z.boolean(), detail: z.string(), at: atSchema }).nullable(),
  decisions: z.array(
    z.strictObject({
      gate: z.enum(GATES),
      answer: z.string(),
      approver: z.enum(APPROVERS),
      notes: z.string().nullable(),
      at: atSchema,
    }),
  ),
  skips: z.array(z.strictObject({ step: z.enum(SKIPPABLE_STEPS), reason: z.string(), at: atSchema })),
  resets: z.array(z.strictObject({ reason: z.string(), at: atSchema })),
  blockReasons: z.array(z.strictObject({ taskId: taskIdSchema, reason: z.string(), at: atSchema })),
  isReviewDocWritten: z.boolean(),
  isCommitted: z.boolean().nullable(),
  pending: pendingSchema.nullable(),
  costUsd: z.number().min(0),
  /** FR-MCP-045: the Claude Code sessions that worked on this change. Older states have none. */
  sessions: z
    .array(
      z.strictObject({
        sessionId: z.string(),
        transcriptPath: z.string(),
        firstSeenAt: atSchema,
        lastSeenAt: atSchema,
      }),
    )
    .default([]),
  /** FR-MCP-049: the commit HEAD pointed to when the change started. Older states have none. */
  baseCommit: z.string().nullable().default(null),
  /** FR-MCP-064: the files this change touched, relative to the project. Older states have none. */
  files: z.array(z.string()).default([]),
  /** FR-MCP-064: the files already uncommitted when the change started; null in older states. */
  filesAtStart: z.array(z.string()).nullable().default(null),
  /** FR-MCP-010: the change's name, secrets redacted; null in older states. */
  title: z.string().nullable().default(null),
  /** FR-MCP-072: its task was added by the workflow when the user approved it (FR-MCP-069, FR-MCP-070). */
  isTaskAdded: z.boolean().default(false),
  /** FR-MCP-085: whether automated QA runs for this change. Older states have none. */
  qa: z.enum(CHANGE_QA_STATES).default("on"),
  startedAt: atSchema,
  updatedAt: atSchema,
});
export type WorkflowState = z.infer<typeof workflowStateSchema>;
export type PendingQuestion = NonNullable<WorkflowState["pending"]>;
export type QaReport = z.output<typeof qaReportInputSchema>;
export type ReviewReport = z.output<typeof reviewReportInputSchema>;
/** The shape of every tool input schema, so callers outside core needn't import zod. */
export type InputSchema = z.ZodObject;

/** A step that changed the state, or a refusal that changed nothing. */
export type Outcome = { readonly state: WorkflowState; readonly message: string } | { readonly refusal: string };

type QuestionKind = Exclude<PendingQuestion["kind"], "gate">;

export interface Question {
  readonly question: string;
  readonly answers: readonly string[];
  readonly choices: readonly AnswerChoice[];
}

/** FR-MCP-038: by task, or by branch when there's no task. Safe as a file name. */
export function stateKey(taskId: number | null, branch: string): string {
  return taskId === null ? `branch-${branch.replace(/[^\w.-]/g, "-")}` : `task-${taskId}`;
}

export function isOpenChange(state: WorkflowState): boolean {
  return state.status === "open" || state.status === "stopped";
}

export function describeChange(state: WorkflowState): string {
  const task = state.taskId === null ? "" : `task #${state.taskId}, `;
  return `${state.key} (${task}spec "${state.spec}", at "${state.step}")`;
}

/** FR-MCP-052: names the change that is still open, and how to get past it. */
export function stillOpenRefusal(state: WorkflowState): string {
  const resume = state.status === "stopped" ? ", or answer no to workflow_resume" : "";
  return `Change ${describeChange(state)} is still open. Finish it, or call workflow_begin again and answer yes to end it${resume}.`;
}

/** FR-MCP-051: whether to end the open change so a new one can start. */
export function endQuestion(state: WorkflowState, uncommittedFiles: number): string {
  const files =
    uncommittedFiles === 0
      ? ""
      : ` ${uncommittedFiles} ${uncommittedFiles === 1 ? "file has" : "files have"} uncommitted changes, which stay as they are.`;
  return `Change ${state.key} is still open (${state.step}, ${state.status}). End it and start the new one?${files}`;
}

/** The fields luseen reads from Claude Code's `PostToolUse` hook input (FR-MCP-045). Others are ignored. */
export const hookInputSchema = z.object({
  session_id: z.string().min(1),
  transcript_path: z.string().min(1),
  cwd: z.string().min(1),
  tool_name: z.string().optional(),
  tool_use_id: z.string().optional(),
  tool_input: z.unknown().optional(),
  tool_response: z.unknown().optional(),
});

/** FR-MCP-045: adds a session once, and after that only moves its last-seen time. */
export function linkSession(
  state: WorkflowState,
  session: { readonly sessionId: string; readonly transcriptPath: string },
  now: string,
): WorkflowState {
  const isKnown = state.sessions.some((item) => item.sessionId === session.sessionId);
  return {
    ...state,
    sessions: isKnown
      ? state.sessions.map((item) => (item.sessionId === session.sessionId ? { ...item, lastSeenAt: now } : item))
      : [...state.sessions, { ...session, firstSeenAt: now, lastSeenAt: now }],
  };
}

/** FR-MCP-010: a feature or bug starts at the spec, a change with no new behaviour skips the spec gate. */
export function beginChange(
  input: z.output<typeof beginInputSchema>,
  context: {
    readonly key: string;
    readonly approverMode: Approver;
    readonly now: string;
    readonly baseCommit?: string | null;
    readonly filesAtStart?: readonly string[] | null;
  },
): WorkflowState {
  const isBehaviourKept = input.changeType === "no-behaviour";
  return {
    version: WORKFLOW_STATE_VERSION,
    key: context.key,
    taskId: input.taskId ?? null,
    title: input.title === undefined ? null : redact(input.title).text,
    isTaskAdded: false,
    qa: "on",
    spec: input.spec,
    changeType: input.changeType,
    approverMode: context.approverMode,
    step: isBehaviourKept ? "implement" : "spec",
    status: "open",
    reason: null,
    qaRuns: [],
    reviews: [],
    qaCountFrom: 0,
    reviewCountFrom: 0,
    qaValidFrom: 0,
    reviewValidFrom: 0,
    preview: null,
    decisions: [],
    skips: isBehaviourKept ? [{ step: "spec", reason: "No behaviour change.", at: context.now }] : [],
    resets: [],
    blockReasons: [],
    isReviewDocWritten: false,
    isCommitted: null,
    pending: null,
    costUsd: 0,
    sessions: [],
    baseCommit: context.baseCommit ?? null,
    files: [],
    filesAtStart:
      context.filesAtStart === undefined || context.filesAtStart === null ? null : [...context.filesAtStart],
    startedAt: context.now,
    updatedAt: context.now,
  };
}

/** FR-MCP-083: asked when a change starts, unless its task's QA switch is already on or off. */
export function qaQuestion(subject: string): string {
  return `Run automated QA for ${subject}?`;
}

export const QA_OFF_REASON = "Automated QA is off: the user tests this change by hand.";

/** FR-MCP-088: a change past `qa` keeps its QA as it is. */
const QA_SWITCH_STEPS: readonly Step[] = ["spec", "implement", "qa"];

/**
 * FR-MCP-085, FR-MCP-088: off records QA as skipped, so G2 passes with no run; on removes that skip again, so G2
 * needs a passing run. Unchanged when the change already has that QA or is past `qa`.
 */
export function withChangeQa(state: WorkflowState, qa: ChangeQa, now: string): WorkflowState {
  if (state.qa === qa || !QA_SWITCH_STEPS.includes(state.step)) return state;
  const skips =
    qa === "off"
      ? [...state.skips, { step: "qa" as const, reason: QA_OFF_REASON, at: now }]
      : state.skips.filter((skip) => skip.step !== "qa" || skip.reason !== QA_OFF_REASON);
  return touch({ ...state, qa, skips }, now);
}

export function qaRunsUsed(state: WorkflowState): number {
  return state.qaRuns.length - state.qaCountFrom;
}

export function codeReviewsUsed(state: WorkflowState): number {
  return state.reviews.length - state.reviewCountFrom;
}

function nextStep(step: Step): Step | undefined {
  return STEPS[STEPS.indexOf(step) + 1];
}

function isSkipped(state: WorkflowState, gate: Gate): boolean {
  return state.skips.some((skip) => SKIPPED_GATE[skip.step] === gate);
}

function closedReason(state: WorkflowState): string | undefined {
  if (state.status === "stopped")
    return `Change ${describeChange(state)} is stopped: ${state.reason ?? ""} Ask the user whether to continue with workflow_resume: yes continues it, no ends it.`;
  if (state.status === "blocked") return `The change is blocked: ${state.reason ?? ""}`;
  if (state.status === "done") return "The change is done. Start a new one with workflow_begin.";
  return undefined;
}

export type AdvanceCheck =
  { readonly refusal: string } | { readonly gate: Gate | undefined; readonly isAnswerNeeded: boolean };

/** FR-MCP-017: only the next step, and only when its gate has passed or needs only the approver's answer. */
export function checkAdvance(state: WorkflowState, to: Step, missingSpecFiles: readonly string[]): AdvanceCheck {
  const closed = closedReason(state);
  if (closed !== undefined) return { refusal: closed };
  const expected = nextStep(state.step);
  if (to !== expected)
    return { refusal: `Out of order: the change is at "${state.step}", so the next step is "${expected ?? "none"}".` };
  const gate = GATE_INTO[to];
  if (gate === undefined || isSkipped(state, gate)) return { gate, isAnswerNeeded: false };
  const title = GATE_TITLES[gate];
  if (gate === "G1" && missingSpecFiles.length > 0)
    return { refusal: `${title}: the spec is missing ${missingSpecFiles.join(", ")}.` };
  if (gate === "G2" && latestSince(state.qaRuns, state.qaValidFrom)?.passed !== true)
    return { refusal: `${title}: there's no passing QA run yet. Report each QA run with qa_report.` };
  if (gate === "G3" && latestSince(state.reviews, state.reviewValidFrom)?.verdict !== "approve")
    return { refusal: `${title}: the latest code review hasn't approved the change. Report it with review_report.` };
  if (gate === "G4" && state.preview === null)
    return { refusal: `${title}: start the preview with preview_start first.` };
  return { gate, isAnswerNeeded: gate in GATE_ANSWERS };
}

function latestSince<T>(items: readonly T[], from: number): T | undefined {
  return items.length > from ? items.at(-1) : undefined;
}

function touch(state: WorkflowState, now: string): WorkflowState {
  return { ...state, updatedAt: now };
}

/** FR-MCP-086, FR-MCP-087: what the agent does instead of QA when it's off. */
const QA_OFF_NOTES: Partial<Record<Step, string>> = {
  qa: "Automated QA is off for this change: don't run QA or the test-spec skill; advance to review.",
  preview:
    "Automated QA was off for this change: give the user steps to test by hand every test case in the spec's verification.md that covers a requirement this change touched, not only the manual ones.",
};

/** Moves into a step whose gate has passed. */
export function enterStep(state: WorkflowState, to: Step, now: string): Outcome {
  const entered = touch({ ...state, step: to, status: to === "done" ? "done" : state.status }, now);
  const note = state.qa === "off" ? QA_OFF_NOTES[to] : undefined;
  return { state: entered, message: `The change is now at "${to}".${note === undefined ? "" : ` ${note}`}` };
}

/** FR-MCP-086: QA tools are refused while a change's QA is off. */
export function qaOffRefusal(taskId: number | null): string {
  return `Automated QA is off for this change, so nothing changed. The user can turn it on with \`luseen tasks qa ${taskId ?? "<id>"} on\` or in the GUI.`;
}

/** FR-MCP-018: after a review doc, the spec is only approved or refined. */
function gateAnswers(state: WorkflowState, gate: AskedGate): readonly string[] {
  return gate === "G1" && state.isReviewDocWritten ? ["approve", "refine"] : GATE_ANSWERS[gate];
}

/** What luseen read for a gate question, besides the state (FR-MCP-054 to FR-MCP-056). */
export interface GateFacts {
  readonly summary: string | undefined;
  /** G1: the requirement changes since `baseCommit`, or null when they can't be worked out. */
  readonly requirementChanges: readonly RequirementChange[] | null;
  /** G1: the spec's files, and the review doc once written, as the user would open them. */
  readonly specPaths: readonly string[];
  /** G6: the change's own uncommitted files (FR-MCP-064), or every file Git shows as changed for an older change. */
  readonly changedFiles: readonly string[];
  /** G6: whether `changedFiles` are the change's own (FR-MCP-056). */
  readonly isOwnFiles: boolean;
  /** G6: uncommitted files that aren't the change's own, which stay out of the commit. */
  readonly otherUncommittedFiles: number;
}

export interface RequirementChange {
  readonly kind: "added" | "changed" | "removed";
  readonly id: string;
  readonly text: string;
}

const CHANGE_MARKS: Readonly<Record<RequirementChange["kind"], string>> = { added: "+", changed: "~", removed: "-" };
/** A requirement row's ID and text. The text may hold escaped pipes, such as `<user\|pm-agent>`. */
const REQUIREMENT_ROW = /^\|\s*(FR-[A-Z]+-\d+)\s*\|\s*((?:\\.|[^|\\])*?)\s*\|/;
const ESCAPED_PIPE = /\\\|/g;
const ELLIPSIS = "…";

function readRequirements(specText: string): ReadonlyMap<string, string> {
  const rows = specText.split("\n").map((line) => REQUIREMENT_ROW.exec(line));
  return new Map(
    rows.flatMap((row) => (row === null ? [] : [[row[1] ?? "", (row[2] ?? "").replace(ESCAPED_PIPE, "|")] as const])),
  );
}

/** FR-MCP-054: the requirements added, changed and removed between two versions of a `spec.md`. */
export function diffRequirements(before: string | undefined, after: string | undefined): RequirementChange[] {
  const old = readRequirements(before ?? "");
  const current = readRequirements(after ?? "");
  const added = [...current].filter(([id]) => !old.has(id));
  const changed = [...current].filter(([id, text]) => old.has(id) && old.get(id) !== text);
  const removed = [...old].filter(([id]) => !current.has(id));
  return [
    ...added.map(([id, text]) => ({ kind: "added" as const, id, text })),
    ...changed.map(([id, text]) => ({ kind: "changed" as const, id, text })),
    ...removed.map(([id, text]) => ({ kind: "removed" as const, id, text })),
  ];
}

function cut(text: string, maxChars: number): string {
  return text.length <= maxChars ? text : `${text.slice(0, Math.max(0, maxChars - ELLIPSIS.length))}${ELLIPSIS}`;
}

function capped(lines: readonly string[], maxLines: number): string[] {
  if (lines.length <= maxLines) return [...lines];
  return [...lines.slice(0, maxLines), `${ELLIPSIS} and ${lines.length - maxLines} more`];
}

function plural(count: number, word: string): string {
  return `${count} ${word}${count === 1 ? "" : "s"}`;
}

function requirementLines(changes: GateFacts["requirementChanges"]): string[] {
  if (changes === null) return ["Requirement changes: unknown (no starting commit)"];
  if (changes.length === 0) return ["No requirement changed in spec.md"];
  const lines = changes.map(
    (change) =>
      `${CHANGE_MARKS[change.kind]} ${change.id} ${cut(change.text, APPROVAL_QUESTION_LIMITS.requirementChars)}`,
  );
  return capped(lines, APPROVAL_QUESTION_LIMITS.requirementLines);
}

function resultLines(state: WorkflowState): string[] {
  const lastRun = state.qaRuns.at(-1);
  const review = state.reviews.at(-1);
  const preview = state.preview?.detail.split("\n")[0]?.trim();
  return [
    state.qa === "off"
      ? "QA: off, tested by hand"
      : lastRun === undefined
        ? "QA: none"
        : `QA: ${plural(state.qaRuns.length, "run")}, the last one ${lastRun.passed ? "passed" : "failed"}`,
    review === undefined
      ? "Code review: none"
      : `Code review: ${review.verdict}, open findings: ${review.findings.blocking} blocking, ${review.findings.shouldFix} should-fix, ${review.findings.nit} nit`,
    preview === undefined || preview === "" ? "Preview: none" : `Preview: ${preview}`,
    ...(state.skips.length === 0 ? [] : [`Skipped: ${state.skips.map((skip) => skip.step).join(", ")}`]),
  ];
}

function fileLines(facts: GateFacts): string[] {
  const files = facts.changedFiles;
  // A change saved before FR-MCP-064 lists whatever Git shows, as before.
  if (!facts.isOwnFiles) {
    if (files.length === 0) return ["Git shows no changed files"];
    return [`${plural(files.length, "file")}:`, ...capped(files, APPROVAL_QUESTION_LIMITS.fileLines)];
  }
  const others =
    facts.otherUncommittedFiles === 0
      ? []
      : [`${facts.otherUncommittedFiles} other uncommitted files stay out of this commit.`];
  if (files.length === 0) return ["This change has no uncommitted files", ...others];
  return [`${plural(files.length, "file")}:`, ...capped(files, APPROVAL_QUESTION_LIMITS.fileLines), ...others];
}

/**
 * FR-MCP-054 to FR-MCP-058: the question for a gate the user answers, with what they're approving. The agent's
 * summary is cut first when the question would be too long.
 */
export function gateQuestion(state: WorkflowState, gate: AskedGate, facts: GateFacts): Question {
  const answers = gateAnswers(state, gate);
  const subject = state.taskId === null ? `spec "${state.spec}"` : `task #${state.taskId} (spec "${state.spec}")`;
  const title = {
    G1: `Approve the spec change for ${subject}?`,
    G5: `Approve the implementation of ${subject}?`,
    G6: `Commit this change to ${subject}?`,
  }[gate];
  const details = {
    G1: [requirementLines(facts.requirementChanges).join("\n"), `Read it: ${facts.specPaths.join(", ")}`],
    G5: [resultLines(state).join("\n")],
    G6: [fileLines(facts).join("\n")],
  }[gate];
  const summary = facts.summary === undefined ? "The agent gave no summary." : redact(facts.summary).text;
  const fixedChars = [title, ...details].join(QUESTION_PART_SEPARATOR).length + QUESTION_PART_SEPARATOR.length;
  const summaryRoom = APPROVAL_QUESTION_LIMITS.questionChars - fixedChars - (gate === "G6" ? COMMIT_MESSAGE.length : 0);
  const shownSummary = cut(summary, Math.max(ELLIPSIS.length, summaryRoom));
  const parts = [title, gate === "G6" ? `${COMMIT_MESSAGE}${shownSummary}` : shownSummary, ...details];
  const question = cut(parts.join(QUESTION_PART_SEPARATOR), APPROVAL_QUESTION_LIMITS.questionChars);
  return { question, answers, choices: answerChoices({ kind: "gate", gate }, answers) };
}

const QUESTION_PART_SEPARATOR = "\n\n";
const COMMIT_MESSAGE = "Commit message:\n";

/** FR-MCP-057: what each answer is called, and what happens next, by question. The answer recorded is the key. */
const ANSWER_LABELS: Readonly<
  Record<AskedGate | QuestionKind, Readonly<Record<string, { label: string; description: string }>>>
> = {
  G1: {
    approve: { label: "Approve", description: "Start building it." },
    refine: { label: "Ask for changes", description: "Tell the agent what to change in the spec." },
    "review-doc": {
      label: "See a visual review first",
      description: "The agent writes a review doc with diagrams and mockups, then asks again.",
    },
  },
  G5: {
    approve: { label: "Approve", description: "Mark the task done and go on to commit." },
    "request changes": {
      label: "Request changes",
      description: "Tell the agent what to change; QA and the code review run again.",
    },
  },
  G6: {
    yes: { label: "Commit", description: "The agent commits this change's spec, code and tests." },
    no: { label: "Don't commit", description: "The change ends, and nothing is committed." },
  },
  skip: {
    yes: { label: "Skip it", description: "The step is recorded as skipped." },
    no: { label: "Don't skip", description: "The step runs as usual." },
  },
  resume: {
    yes: { label: "Continue", description: "Try again, with the QA and review counts started again." },
    no: { label: "End the change", description: "Nothing is committed, and the task stays as it is." },
  },
  end: {
    yes: { label: "End it and start the new one", description: "Its uncommitted files stay as they are." },
    no: { label: "Keep it", description: "The new change isn't started." },
  },
  "end-files": {
    commit: {
      label: "Commit its files first",
      description: "The agent commits that change's files; then the new change can start.",
    },
    task: {
      label: "Save it as a task",
      description: "A task records what's left and its files; the new change starts.",
    },
    yes: {
      label: "End it, leave the files",
      description: "Its files stay uncommitted and are reported until committed.",
    },
    no: { label: "Keep it", description: "The new change isn't started." },
  },
  "switch-off": {
    yes: { label: "Turn it off", description: "Agents work without luseen's spec, QA, review and approval steps." },
    no: { label: "Keep it on", description: "Nothing changes." },
  },
  qa: {
    yes: {
      label: "Run automated QA",
      description: "A QA agent tests the change against the spec before the code review.",
    },
    no: {
      label: "Skip it, I'll test by hand",
      description: "The change goes from implement to the code review, and you test it by hand at the preview.",
    },
  },
};

export interface AnswerChoice {
  readonly answer: string;
  readonly label: string;
  readonly description: string;
}

/** FR-MCP-057: the allowed answers of a waiting question, with their labels. */
export function answerChoices(
  question: Pick<PendingQuestion, "kind" | "gate">,
  answers: readonly string[],
): AnswerChoice[] {
  const labels =
    question.kind === "gate"
      ? question.gate === null
        ? {}
        : ANSWER_LABELS[question.gate]
      : ANSWER_LABELS[question.kind];
  return answers.map((answer) => ({
    answer,
    label: labels[answer]?.label ?? answer,
    description: labels[answer]?.description ?? "",
  }));
}

export function isNotesAnswer(answer: string): boolean {
  return ANSWERS_WITH_NOTES.includes(answer);
}

function restartCounts(state: WorkflowState): WorkflowState {
  return { ...state, qaCountFrom: state.qaRuns.length, reviewCountFrom: state.reviews.length };
}

/** The code is about to change, so earlier QA runs, reviews and the preview no longer count (FR-MCP-021, FR-MCP-024). */
function startRework(state: WorkflowState): WorkflowState {
  return { ...state, qaValidFrom: state.qaRuns.length, reviewValidFrom: state.reviews.length, preview: null };
}

/** Applies the approver's answer at G1, G5 or G6 (FR-MCP-018, FR-MCP-024, FR-MCP-025, FR-MCP-030). */
export function applyAnswer(
  state: WorkflowState,
  gate: AskedGate,
  answer: string,
  context: { readonly approver: Approver; readonly notes: string | null; readonly now: string },
): Outcome {
  if (!gateAnswers(state, gate).includes(answer))
    return { refusal: `"${answer}" isn't an answer to ${GATE_TITLES[gate]}.` };
  const decided = touch(
    {
      ...state,
      pending: null,
      decisions: [
        ...state.decisions,
        { gate, answer, approver: context.approver, notes: context.notes, at: context.now },
      ],
    },
    context.now,
  );
  const notes = context.notes === null ? "" : ` Their notes: ${context.notes}`;
  switch (`${gate}:${answer}`) {
    case "G1:approve":
      return {
        state: startRework(restartCounts({ ...decided, step: "implement", isReviewDocWritten: false })),
        message: "The spec is approved. Implement it.",
      };
    case "G1:refine":
      return { state: decided, message: `Refine the spec, then call workflow_advance again.${notes}` };
    case "G1:review-doc":
      return {
        state: { ...decided, isReviewDocWritten: true },
        message:
          "Write a review doc with the review-doc skill, give the user its path, then call workflow_advance again.",
      };
    case "G5:approve":
      return { state: { ...decided, step: "commit" }, message: "The implementation is approved." };
    case "G5:request changes":
      return {
        state: startRework(restartCounts({ ...decided, step: "implement" })),
        message: `Make the requested changes, then take them through QA and the review again.${notes}`,
      };
    case "G6:yes":
      return {
        state: { ...decided, step: "done", status: "done", isCommitted: true },
        message: `Commit the spec, code and tests of this change only, with the requirement IDs. Leave out ${REVIEWS_FOLDER}/ unless the user asks for it, and don't push.`,
      };
    default:
      return {
        state: { ...decided, step: "done", status: "done", isCommitted: false },
        message: "The change is done, with nothing committed.",
      };
  }
}

function requireOpenAt(state: WorkflowState, step: Step, tool: string): string | undefined {
  const closed = closedReason(state);
  if (closed !== undefined) return closed;
  if (state.step !== step)
    return `${tool} is only accepted at the "${step}" step, and the change is at "${state.step}".`;
  return undefined;
}

/** FR-MCP-019, FR-MCP-020, FR-MCP-047: one QA run, a fix after a failure, and a stop after the last allowed run fails. */
export function recordQaRun(state: WorkflowState, report: QaReport, now: string): Outcome {
  const refusal = requireOpenAt(state, "qa", "qa_report");
  if (refusal !== undefined) return { refusal };
  const recorded = touch(
    { ...state, qaRuns: [...state.qaRuns, { passed: report.passed, failures: report.failures, at: now }] },
    now,
  );
  const used = qaRunsUsed(recorded);
  if (report.passed) return { state: recorded, message: `QA run ${used} passed. Advance to "review".` };
  if (used >= WORKFLOW_LIMITS.qaRuns)
    return stop(
      recorded,
      `QA failed ${used} times. Report what fails, show the preview if it can start, and don't ask for approval.`,
    );
  const failures = report.failures.length > 0 ? ` Failures: ${report.failures.join("; ")}.` : "";
  return {
    state: startRework({ ...recorded, step: "implement" }),
    message: `QA run ${used} failed.${failures} Hand these bugs to the developer agent, and decide whether the code, the test or the spec is wrong. Fix wrong code or a wrong test with the write-code skill without asking the user anything, then advance to "qa" and report the next run. If the spec is wrong, call workflow_reset instead.`,
  };
}

function stop(state: WorkflowState, reason: string): Outcome {
  return { state: { ...state, status: "stopped", reason }, message: `The change is stopped: ${reason}` };
}

/** FR-MCP-021, FR-MCP-022: a code review, back to the build after changes, and a stop at the limits. */
export function recordReview(state: WorkflowState, report: ReviewReport, now: string): Outcome {
  const refusal = requireOpenAt(state, "review", "review_report");
  if (refusal !== undefined) return { refusal };
  const recorded = touch(
    {
      ...state,
      reviews: [
        ...state.reviews,
        {
          verdict: report.verdict,
          findings: report.findings,
          ...(report.items === undefined ? {} : { items: report.items }),
          at: now,
        },
      ],
    },
    now,
  );
  if (report.verdict === "approve")
    return { state: recorded, message: 'The review approved the change. Advance to "preview".' };
  const reworked = startRework({ ...recorded, step: "implement" });
  if (codeReviewsUsed(reworked) >= WORKFLOW_LIMITS.codeReviews)
    return stop(
      reworked,
      `${WORKFLOW_LIMITS.codeReviews} code reviews still found changes. Report what's left, show the preview if it can start, and don't ask for approval.`,
    );
  if (qaRunsUsed(reworked) >= WORKFLOW_LIMITS.qaRuns)
    return stop(
      reworked,
      `The review's fixes need QA, and the ${WORKFLOW_LIMITS.qaRuns} QA runs are used. Report the findings and the untested fixes, and don't ask for approval.`,
    );
  return { state: reworked, message: "Fix the findings, then take the change through QA and the review again." };
}

/**
 * FR-MCP-023: a preview at the "preview" step is recorded for G4. A stopped change may still show one in its
 * report, but it isn't recorded, since the code may change before the change goes on.
 */
export function checkPreview(state: WorkflowState): { readonly refusal: string } | { readonly isRecorded: boolean } {
  if (state.status === "stopped") return { isRecorded: false };
  const refusal = requireOpenAt(state, "preview", "preview_start");
  return refusal === undefined ? { isRecorded: true } : { refusal };
}

/** FR-MCP-023: the preview's result, whatever it was. */
export function recordPreview(state: WorkflowState, isRunning: boolean, detail: string, now: string): Outcome {
  const refusal = requireOpenAt(state, "preview", "preview_start");
  if (refusal !== undefined) return { refusal };
  return {
    state: touch({ ...state, preview: { isRunning, detail, at: now } }, now),
    message: isRunning
      ? 'The preview is ready. Advance to "approval".'
      : 'The preview couldn\'t start. Tell the user why, then advance to "approval".',
  };
}

/** FR-MCP-026: only a step not yet passed can be skipped. */
export function checkSkip(state: WorkflowState, step: SkippableStep): string | undefined {
  const closed = closedReason(state);
  if (closed !== undefined) return closed;
  if (STEPS.indexOf(step) < STEPS.indexOf(state.step)) return `The "${step}" step is already passed.`;
  return undefined;
}

export function skipStep(state: WorkflowState, step: SkippableStep, reason: string, now: string): Outcome {
  return {
    state: touch({ ...state, pending: null, skips: [...state.skips, { step, reason, at: now }] }, now),
    message: `The user agreed to skip "${step}". Say which stage was skipped.`,
  };
}

/** FR-MCP-027: back to the spec, which then needs approving again. */
export function resetToSpec(state: WorkflowState, reason: string, now: string): Outcome {
  const closed = closedReason(state);
  if (closed !== undefined) return { refusal: closed };
  if (!RESETTABLE_STEPS.includes(state.step))
    return { refusal: `A change at "${state.step}" can't go back to the spec.` };
  return {
    state: touch(
      {
        ...state,
        step: "spec",
        isReviewDocWritten: false,
        pending: null,
        skips: state.skips.filter((skip) => skip.step !== "spec"),
        resets: [...state.resets, { reason, at: now }],
      },
      now,
    ),
    message: "The change is back at the spec. Correct it, then ask for approval again with workflow_advance.",
  };
}

/** FR-MCP-020: the user agreed to continue, so the counts start again. */
export function resumeChange(state: WorkflowState, now: string): Outcome {
  if (state.status !== "stopped") return { refusal: "Only a stopped change can be resumed." };
  return {
    state: touch(restartCounts({ ...state, status: "open", reason: null, pending: null }), now),
    message: `The user agreed to continue. The change is at "${state.step}".`,
  };
}

function endChange(state: WorkflowState, ending: { isCommitted: boolean; reason: string }, now: string) {
  return touch({ ...state, status: "done", ...ending, pending: null }, now);
}

/** FR-MCP-043: the user chose not to continue, so the change ends, with nothing committed. */
export function endStoppedChange(state: WorkflowState, now: string): Outcome {
  if (state.status !== "stopped") return { refusal: "Only a stopped change can be ended this way." };
  return {
    state: endChange(state, { isCommitted: false, reason: "The user chose not to continue." }, now),
    message: "The user chose not to continue, so the change has ended with nothing committed. A new change can start.",
  };
}

/** FR-MCP-067: the user saved the open change as a task to finish later. */
export function endSavedAsTask(state: WorkflowState, taskId: number, now: string): WorkflowState {
  return endChange(state, { isCommitted: false, reason: `Saved as task #${taskId} to finish later.` }, now);
}

/** FR-MCP-051: the user ended an open change to start another, with nothing committed. */
export function endForNewChange(state: WorkflowState, now: string): WorkflowState {
  return endChange(state, { isCommitted: false, reason: "The user ended it to start another change." }, now);
}

/** FR-MCP-050: the change's work was committed outside the workflow, as `commit`. */
export function endCommittedChange(state: WorkflowState, commit: string, now: string): WorkflowState {
  return endChange(
    state,
    { isCommitted: true, reason: `Its work was committed outside the workflow (${commit}).` },
    now,
  );
}

export function recordBlockReason(state: WorkflowState, taskId: number, reason: string, now: string): WorkflowState {
  return touch({ ...state, blockReasons: [...state.blockReasons, { taskId, reason, at: now }] }, now);
}

export function withPending(state: WorkflowState, pending: PendingQuestion, now: string): WorkflowState {
  return touch({ ...state, pending }, now);
}

/** Whether `question` is still the one waiting for an answer, so an answer to it may be recorded (FR-GUI-038). */
export function isStillWaiting(state: WorkflowState | undefined, question: string): boolean {
  return state?.pending?.question === question && state.pending.answer === null;
}

/** Records the user's answer to a waiting question, from `luseen approve` or the GUI (FR-MCP-029, FR-GUI-038). */
export function answerPending(state: WorkflowState, answer: string, notes: string | null, now: string): Outcome {
  if (state.pending === null) return { refusal: "No question is waiting." };
  if (!state.pending.answers.includes(answer)) return { refusal: `"${answer}" isn't one of the answers.` };
  return {
    state: touch({ ...state, pending: { ...state.pending, answer, notes, cardAnswer: null } }, now),
    message: `Recorded "${answer}". The agent picks it up on its next call.`,
  };
}

/** What `workflow_status` returns (FR-MCP-009). */
export function summarizeState(state: WorkflowState) {
  return {
    step: state.step,
    status: state.status,
    reason: state.reason,
    taskId: state.taskId,
    isTaskAdded: state.isTaskAdded,
    title: state.title,
    spec: state.spec,
    changeType: state.changeType,
    approverMode: state.approverMode,
    qa: state.qa,
    qaRunsUsed: qaRunsUsed(state),
    codeReviewsUsed: codeReviewsUsed(state),
    preview: state.preview,
    decisions: state.decisions,
    skips: state.skips,
    waitingQuestion: state.pending === null ? null : state.pending.question,
  };
}

/** FR-MCP-059: the card's header for each question. */
const CARD_HEADERS: Readonly<Record<AskedGate | QuestionKind, string>> = {
  G1: "Spec",
  G5: "Approve",
  G6: "Commit",
  skip: "Skip step",
  resume: "Continue?",
  end: "Open change",
  "end-files": "Open change",
  "switch-off": "Workflow",
  qa: "QA",
};

/** FR-MCP-059: a question as a card for Claude Code's `AskUserQuestion`. */
export function questionCard(question: Pick<PendingQuestion, "kind" | "gate">, asked: Question) {
  const header = CARD_HEADERS[question.kind === "gate" ? (question.gate ?? "G1") : question.kind];
  return {
    questions: [
      {
        header,
        question: asked.question,
        multiSelect: false,
        options: asked.choices.map(({ label, description }) => ({ label, description })),
      },
    ],
  };
}

/** What luseen reads from an `AskUserQuestion` result: the picks and notes, by question text. */
export const cardResultSchema = z.object({
  answers: z.record(z.string(), z.string()),
  annotations: z.record(z.string(), z.object({ notes: z.string().optional() })).optional(),
});
export type CardResult = z.infer<typeof cardResultSchema>;

/** Typed text in place of an option means "change it", with the text as the notes (FR-MCP-061). */
const TYPED_ANSWERS: Readonly<Partial<Record<AskedGate, string>>> = { G1: "refine", G5: "request changes" };

/**
 * FR-MCP-061: records the user's pick on the change's waiting card question, when the card asked exactly that
 * question and came from a session working on the change. Undefined when there's nothing to record.
 */
export function recordCardAnswer(
  state: WorkflowState,
  card: { readonly sessionId: string; readonly toolUseId: string; readonly result: CardResult },
  now: string,
): WorkflowState | undefined {
  const pending = state.pending;
  if (pending === null || pending.isCard !== true || pending.answer !== null) return undefined;
  if (!state.sessions.some((session) => session.sessionId === card.sessionId)) return undefined;
  const picked = card.result.answers[pending.question];
  if (picked === undefined) return undefined;
  const note = card.result.annotations?.[pending.question]?.notes?.trim();
  const choice = answerChoices(pending, pending.answers).find((item) => item.label === picked);
  const typed = pending.kind === "gate" && pending.gate !== null ? TYPED_ANSWERS[pending.gate] : undefined;
  const answer = choice?.answer ?? (typed !== undefined && pending.answers.includes(typed) ? typed : undefined);
  if (answer === undefined) return undefined;
  const notes = choice === undefined ? picked : note === undefined || note === "" ? null : note;
  return touch(
    {
      ...state,
      pending: { ...pending, answer, notes, cardAnswer: { toolUseId: card.toolUseId, sessionId: card.sessionId } },
    },
    now,
  );
}

/**
 * FR-MCP-062: the `AskUserQuestion` result with `toolUseId` in a Claude Code transcript's lines, or undefined when
 * there's none.
 */
export function findCardResult(lines: readonly string[], toolUseId: string): CardResult | undefined {
  for (const line of lines) {
    if (!line.includes(toolUseId)) continue;
    let entry: unknown;
    try {
      entry = JSON.parse(line);
    } catch {
      continue;
    }
    const parsed = transcriptCardEntrySchema.safeParse(entry);
    if (!parsed.success) continue;
    const isThisCard = parsed.data.message.content.some(
      (part) => part.type === "tool_result" && part.tool_use_id === toolUseId,
    );
    if (isThisCard) return parsed.data.toolUseResult;
  }
  return undefined;
}

const transcriptCardEntrySchema = z.object({
  message: z.object({
    content: z.array(z.object({ type: z.string(), tool_use_id: z.string().optional() })),
  }),
  toolUseResult: cardResultSchema,
});

/** FR-MCP-062: whether the transcript's card result gave the answer that was recorded. */
export function isCardAnswerConfirmed(pending: PendingQuestion, result: CardResult | undefined): boolean {
  if (result === undefined || pending.answer === null) return false;
  const picked = result.answers[pending.question];
  if (picked === undefined) return false;
  const choice = answerChoices(pending, pending.answers).find((item) => item.label === picked);
  return choice === undefined ? pending.notes === picked : choice.answer === pending.answer;
}

const NO_SUMMARY = "The agent gave no summary.";

function cutText(text: string, maxChars: number): string {
  return text.length <= maxChars ? text : `${text.slice(0, maxChars - 1)}…`;
}

/**
 * FR-MCP-069, FR-MCP-070: the task approved work becomes when it has none: in manual mode, at G1, or at G5 for a
 * change that skipped the spec.
 */
export function taskToAdd(state: WorkflowState, gate: AskedGate, answer: string, summary: string | undefined) {
  if (state.approverMode !== "user" || state.taskId !== null || answer !== "approve") return undefined;
  const isAdded = gate === "G1" || (gate === "G5" && state.changeType === "no-behaviour");
  if (!isAdded) return undefined;
  return {
    title: state.title ?? `Change to ${state.spec}`,
    description: cutText(summary === undefined ? NO_SUMMARY : redact(summary).text, TASK_LIMITS.text),
    spec: state.spec,
    qa: state.qa,
  };
}

/** FR-MCP-069: the change now works on the task its approval added. */
export function linkAddedTask(state: WorkflowState, taskId: number): WorkflowState {
  return { ...state, taskId, isTaskAdded: true };
}

/**
 * FR-MCP-071: a linked task records each approved spec change, keeping its earlier text whole; undefined when there's
 * nothing to change.
 */
export function refinedTask(
  task: { readonly description: string | null; readonly spec: string | null },
  change: { readonly spec: string; readonly summary: string | undefined; readonly date: string },
): { readonly description: string; readonly spec: string } | undefined {
  if (change.summary === undefined) return undefined;
  const earlier = task.description ?? "";
  const room = TASK_LIMITS.text - earlier.length;
  if (room <= 1) return undefined;
  const appended = `${earlier === "" ? "" : "\n\n"}Approved spec change (${change.date}): ${redact(change.summary).text}`;
  return {
    description: `${earlier}${cutText(appended, room)}`,
    spec: task.spec ?? change.spec,
  };
}
