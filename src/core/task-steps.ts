/** A task's workflow steps, as the task panel shows them (spec: gui FR-GUI-056). Pure: no I/O. */
import type { AgentSession, TaskRunStatus } from "./automation.js";
import { STEPS, type WorkflowState } from "./workflow.js";

export type StepStatus = "not-started" | "running" | "waiting" | "passed" | "sent-back" | "failed" | "skipped";

export interface StepRow {
  /** Such as `qa` or `spec-review`, the same in every round. */
  readonly step: string;
  readonly round: number | null;
  /** FR-GUI-092: the attempt at the task the step was part of, in a run; null for a change's steps. */
  readonly attempt: number | null;
  readonly status: StepStatus;
  readonly startedAt: string | null;
  readonly endedAt: string | null;
  readonly sessionId: string | null;
}

export interface StepsView {
  readonly source: "run" | "workflow";
  readonly rows: readonly StepRow[];
}

/** Steps whose rounds review the work before them, so a later round means this one sent it back. */
const REVIEW_STEPS: ReadonlySet<string> = new Set(["spec-review", "qa", "review"]);
/** Steps run again only when a reply wasn't valid, so a later round means this one failed (FR-AUTO-048, FR-AUTO-051). */
const RERUN_STEPS: ReadonlySet<string> = new Set(["diagnosis", "missing-work"]);
/**
 * Work steps run again only when the earlier round didn't finish (FR-AUTO-063), so a later round means this one
 * failed. Unlike RERUN_STEPS, they are the attempt's work, so its last one still counts in `lastWorkOf`.
 */
const RETRIED_WORK_STEPS: ReadonlySet<string> = new Set(["work"]);
/** A step's round, such as `qa-2`, or a re-run of it, such as `qa-2-rerun-1` (FR-AUTO-023). */
const ROUND_NAME = /^(spec-review|spec|implement|work|qa|review|diagnosis|missing-work)-(\d+)(?:-rerun-\d+)?$/;

function parseStepName(name: string): { readonly step: string; readonly round: number | null } {
  const match = ROUND_NAME.exec(name);
  return match === null ? { step: name, round: null } : { step: match[1] ?? name, round: Number(match[2]) };
}

/**
 * FR-GUI-056, FR-GUI-092: one row per agent session of the task in a run, in the order they started, then the
 * merge. Rounds are compared within their attempt: a review round with a later round of the same step sent the work
 * back, and a diagnosis or PM round with a later one wasn't valid. The last work step of an attempt that failed
 * before its merge, and the last session of a blocked task, failed.
 */
export function runSteps(
  sessions: readonly AgentSession[],
  task: {
    readonly status: TaskRunStatus;
    readonly attempts?: readonly { readonly number: number; readonly failedStep: string }[];
  },
  isRunLive: boolean,
): StepsView {
  const own = [...sessions].sort((a, b) => a.startedAt.localeCompare(b.startedAt));
  const named = own.map((session) => ({ session, attempt: session.attempt ?? 1, ...parseStepName(session.step) }));
  // An attempt that failed at its merge failed after its last step passed.
  const failedAttempts = new Set(
    (task.attempts ?? []).filter((attempt) => attempt.failedStep !== "merge").map((attempt) => attempt.number),
  );
  const lastWorkOf = new Map<number, number>();
  named.forEach((item, index) => {
    if (!RERUN_STEPS.has(item.step)) lastWorkOf.set(item.attempt, index);
  });
  const rows = named.map(({ session, step, round, attempt }, index): StepRow => {
    const isLast = index === named.length - 1;
    const later = named.slice(index + 1).filter((item) => item.step === step && item.attempt === attempt);
    const hasLaterRound = later.length > 0;
    // Run again in the same round, because its agent couldn't do the work (FR-AUTO-023, code review run 1).
    const wasRerun = round !== null && later.some((item) => item.round === round);
    const isAttemptFailure = failedAttempts.has(attempt) && lastWorkOf.get(attempt) === index;
    const status: StepStatus =
      session.endedAt === null
        ? isRunLive
          ? "running"
          : "failed"
        : session.exitCode !== 0 ||
            wasRerun ||
            isAttemptFailure ||
            (isLast && task.status === "blocked") ||
            ((RERUN_STEPS.has(step) || RETRIED_WORK_STEPS.has(step)) && hasLaterRound)
          ? "failed"
          : REVIEW_STEPS.has(step) && hasLaterRound
            ? "sent-back"
            : "passed";
    return {
      step,
      round,
      attempt,
      status,
      startedAt: session.startedAt,
      endedAt: session.endedAt,
      sessionId: session.sessionId,
    };
  });
  const merge: StepRow = {
    step: "merge",
    round: null,
    attempt: null,
    status: task.status === "done" ? "passed" : "not-started",
    startedAt: null,
    endedAt: null,
    sessionId: null,
  };
  return { source: "run", rows: [...rows, merge] };
}

const WORKFLOW_STEPS = STEPS.filter((step) => step !== "done");

function row(step: string, status: StepStatus, round: number | null = null, endedAt: string | null = null): StepRow {
  return { step, round, attempt: null, status, startedAt: null, endedAt, sessionId: null };
}

/**
 * FR-GUI-056: a change's steps from its workflow state. Steps before the current one passed or were skipped; QA
 * and code review list each round with its result, and the current one has a round in progress.
 */
export function workflowSteps(state: WorkflowState): StepsView {
  const current = state.step === "done" ? WORKFLOW_STEPS.length : WORKFLOW_STEPS.indexOf(state.step);
  const skipped = new Set<string>(state.skips.map((skip) => skip.step));
  const isWaiting = state.pending !== null && state.pending.answer === null;
  const nowStatus: StepStatus =
    state.status === "blocked" ? "failed" : isWaiting ? "waiting" : state.status === "done" ? "passed" : "running";
  const rows = WORKFLOW_STEPS.flatMap((step, index): StepRow[] => {
    const plain: StepStatus = skipped.has(step)
      ? "skipped"
      : index < current
        ? "passed"
        : index === current
          ? nowStatus
          : "not-started";
    const rounds =
      step === "qa"
        ? state.qaRuns.map((run, at) => row(step, run.passed ? "passed" : "failed", at + 1, run.at))
        : step === "review"
          ? state.reviews.map((review, at) =>
              row(step, review.verdict === "approve" ? "passed" : "sent-back", at + 1, review.at),
            )
          : [];
    if (rounds.length === 0) return [row(step, plain)];
    return index === current && plain !== "skipped" ? [...rounds, row(step, plain, rounds.length + 1)] : rounds;
  });
  return { source: "workflow", rows };
}
