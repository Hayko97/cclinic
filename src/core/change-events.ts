/**
 * What happened in a change, as events the process pane lists (spec: process-pane FR-PANE-019). Each is worked out
 * from the change's state before and after a save, so every tool that changes the state records its events. Pure.
 */
import { z } from "zod";
import { EVENT_TEXT_MAX_CHARS } from "./constants/workflow.js";
import { STEPS, type Gate, type Step, type WorkflowState } from "./workflow.js";

/** FR-PANE-013: who does the work of a step or event. */
export const PROCESS_ROLES = ["pm", "developer", "designer", "qa", "reviewer", "devops", "diagnosis", "you"] as const;
export type ProcessRole = (typeof PROCESS_ROLES)[number];

export const CHANGE_EVENT_KINDS = [
  "started",
  "step",
  "skipped",
  "qa-handoff",
  "qa-report",
  "review-report",
  "asked",
  "answered",
  "review-doc",
  "preview",
  "committed",
  "ended",
] as const;
export type ChangeEventKind = (typeof CHANGE_EVENT_KINDS)[number];

/** One line of a change's events file. `change` is when the change started, as a key may be reused by the next one. */
export const changeEventSchema = z.looseObject({
  at: z.string(),
  change: z.string(),
  kind: z.enum(CHANGE_EVENT_KINDS),
  step: z.enum(STEPS),
  role: z.enum(PROCESS_ROLES),
  text: z.string(),
});
export type ChangeEvent = z.infer<typeof changeEventSchema>;

/** FR-PANE-013: who works on each step of a change the user drives. */
export const STEP_ROLES: Readonly<Record<Step, ProcessRole>> = {
  spec: "developer",
  implement: "developer",
  qa: "qa",
  review: "reviewer",
  preview: "devops",
  approval: "you",
  commit: "developer",
  done: "developer",
};

function cut(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > EVENT_TEXT_MAX_CHARS ? `${flat.slice(0, EVENT_TEXT_MAX_CHARS - 1)}…` : flat;
}

function approverRole(state: WorkflowState): ProcessRole {
  return state.approverMode === "pm-agent" ? "pm" : "you";
}

/** FR-PANE-017: the step each asked gate approves, so its answer shows there, not at the step it moves to. */
const GATE_STEPS: Readonly<Partial<Record<Gate, Step>>> = { G1: "spec", G5: "approval", G6: "commit" };

const ENDED_STATUSES: ReadonlySet<string> = new Set(["done", "blocked"]);

/** FR-PANE-019: the events a save makes, oldest first; none when nothing the pane shows changed. */
export function changeEvents(before: WorkflowState | undefined, after: WorkflowState): ChangeEvent[] {
  const isNew = before === undefined || before.startedAt !== after.startedAt;
  const earlier = isNew ? undefined : before;
  const events: ChangeEvent[] = [];
  const add = (kind: ChangeEventKind, step: Step, role: ProcessRole, text: string, fields: object = {}): void => {
    events.push({ at: after.updatedAt, change: after.startedAt, kind, step, role, text, ...fields });
  };

  if (earlier === undefined)
    add("started", after.step, STEP_ROLES[after.step], `Change started: ${after.changeType} in spec ${after.spec}`, {
      changeType: after.changeType,
      spec: after.spec,
    });
  for (const skip of after.skips.slice(earlier?.skips.length ?? 0))
    add("skipped", skip.step, approverRole(after), `Skipped ${skip.step}: ${cut(skip.reason)}`, {
      reason: cut(skip.reason),
    });
  after.qaRuns.slice(earlier?.qaRuns.length ?? 0).forEach((run, index) => {
    const round = (earlier?.qaRuns.length ?? 0) + index + 1;
    add("qa-report", "qa", "qa", `QA run ${round} ${run.passed ? "passed" : "failed"}`, {
      round,
      passed: run.passed,
      failures: run.failures,
    });
  });
  after.reviews.slice(earlier?.reviews.length ?? 0).forEach((review, index) => {
    const round = (earlier?.reviews.length ?? 0) + index + 1;
    const { blocking, shouldFix, nit } = review.findings;
    add(
      "review-report",
      "review",
      "reviewer",
      `Code review ${round}: ${review.verdict} (${blocking} blocking, ${shouldFix} should-fix, ${nit} nit)`,
      { round, verdict: review.verdict, findings: review.findings },
    );
  });
  for (const decision of after.decisions.slice(earlier?.decisions.length ?? 0)) {
    const role = decision.approver === "pm-agent" ? "pm" : "you";
    add(
      "answered",
      GATE_STEPS[decision.gate] ?? earlier?.step ?? after.step,
      role,
      `${role === "you" ? "You" : "The PM"} answered ${decision.gate}: ${decision.answer}`,
      {
        gate: decision.gate,
        answer: decision.answer,
      },
    );
  }
  const pending = after.pending;
  const wasAsked = earlier?.pending?.question === pending?.question && earlier?.pending?.answer === null;
  if (pending !== null && pending.answer === null && !wasAsked)
    add("asked", after.step, approverRole(after), `Asked: ${cut(pending.question)}`, { gate: pending.gate });
  // A gate's answer is a decision; other questions, such as a skip, are only answered here.
  if (
    pending !== null &&
    pending.kind !== "gate" &&
    pending.answer !== null &&
    earlier?.pending?.question === pending.question &&
    earlier.pending.answer === null
  )
    add("answered", after.step, approverRole(after), `Answered: ${pending.answer}`, { answer: pending.answer });
  if (earlier !== undefined && earlier.step !== after.step)
    add("step", after.step, STEP_ROLES[after.step], `Moved to ${after.step}`, { from: earlier.step });
  if (after.isReviewDocWritten && earlier?.isReviewDocWritten !== true)
    add("review-doc", "spec", "developer", "Review doc written");
  if (after.preview !== null && after.preview.at !== earlier?.preview?.at)
    add("preview", "preview", "devops", `Preview ${after.preview.isRunning ? "started" : "couldn't start"}`, {
      isRunning: after.preview.isRunning,
      detail: cut(after.preview.detail),
    });
  if (after.isCommitted === true && earlier?.isCommitted !== true) add("committed", "commit", "developer", "Committed");
  if (ENDED_STATUSES.has(after.status) && (earlier === undefined || !ENDED_STATUSES.has(earlier.status)))
    add("ended", after.step, STEP_ROLES[after.step], `Change ${after.status === "done" ? "done" : "blocked"}`, {
      status: after.status,
      reason: after.reason === null ? null : cut(after.reason),
    });
  return events;
}

/** FR-PANE-019: the event `qa_handoff` records, as it changes no state. */
export function qaHandoffEvent(state: WorkflowState, now: string): ChangeEvent {
  return { at: now, change: state.startedAt, kind: "qa-handoff", step: "qa", role: "qa", text: "Handed to QA" };
}

/** FR-PANE-019, edge case: each valid line of an events file, and how many lines weren't. */
export function parseChangeEvents(text: string): { readonly events: ChangeEvent[]; readonly skipped: number } {
  const events: ChangeEvent[] = [];
  let skipped = 0;
  for (const line of text.split("\n")) {
    if (line.trim() === "") continue;
    let value: unknown;
    try {
      value = JSON.parse(line);
    } catch {
      skipped += 1;
      continue;
    }
    const parsed = changeEventSchema.safeParse(value);
    if (parsed.success) events.push(parsed.data);
    else skipped += 1;
  }
  return { events, skipped };
}

const HALVES = 2;

/** FR-PANE-020: the lines kept when appending `line` would take the file past `maxBytes`: the newer half, then it. */
export function trimmedEvents(text: string, line: string, maxBytes: number): string | undefined {
  if (Buffer.byteLength(text) + Buffer.byteLength(line) < maxBytes) return undefined;
  const lines = text.split("\n").filter((one) => one !== "");
  const keptFrom = Math.ceil(lines.length / HALVES);
  return [...lines.slice(keptFrom), line.replace(/\n$/, "")].join("\n") + "\n";
}
