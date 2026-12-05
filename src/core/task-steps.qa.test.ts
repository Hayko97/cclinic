/** QA: the work-round change (code review run 2, task 80) leaves every other step kind as it was (FR-GUI-056, FR-GUI-092). */
import { describe, expect, it } from "vitest";
import type { AgentSession } from "./automation.js";
import { runSteps } from "./task-steps.js";

function session(step: string, started: number, ended: number | null, change: Partial<AgentSession> = {}) {
  const at = (minutes: number) => new Date(Date.UTC(2026, 10, 12, 12) - minutes * 60_000).toISOString();
  return {
    sessionId: `s-${step}-${String(change.attempt ?? 1)}-${String(started)}`,
    taskId: 2,
    role: "developer",
    step,
    cwd: "/w",
    transcriptPath: `/t/${step}.jsonl`,
    startedAt: at(started),
    endedAt: ended === null ? null : at(ended),
    exitCode: ended === null ? null : 0,
    costUsd: null,
    ...change,
  } satisfies AgentSession;
}

const rows = (view: ReturnType<typeof runSteps>) =>
  view.rows.map((row) => `${row.attempt ?? "-"} ${row.step} ${row.round ?? "-"} ${row.status}`);

describe("QA: task steps of other kinds after the work-round change", () => {
  it("review rounds sent back, then passed, and the merge passed", () => {
    const view = runSteps(
      [
        session("spec-1", 90, 85),
        session("spec-review-1", 85, 80),
        session("spec-2", 80, 75),
        session("spec-review-2", 75, 70),
        session("implement-1", 70, 60),
        session("qa-1", 60, 55),
        session("implement-2", 55, 50),
        session("qa-2", 50, 45),
        session("review-1", 45, 40),
        session("review-2", 40, 35),
      ],
      { status: "done" },
      false,
    );
    expect(rows(view)).toEqual([
      "1 spec 1 passed",
      "1 spec-review 1 sent-back",
      "1 spec 2 passed",
      "1 spec-review 2 passed",
      "1 implement 1 passed",
      "1 qa 1 sent-back",
      "1 implement 2 passed",
      "1 qa 2 passed",
      "1 review 1 sent-back",
      "1 review 2 passed",
      "- merge - passed",
    ]);
  });

  it("diagnosis and missing-work reruns: earlier rounds failed, the last passed, and the failed attempt's last work failed", () => {
    const view = runSteps(
      [
        session("implement-1", 60, 55),
        session("qa-1", 55, 50),
        session("diagnosis-1", 50, 48),
        session("diagnosis-2", 48, 46),
        session("missing-work-1", 46, 44),
        session("missing-work-2", 44, 42),
      ],
      { status: "running", attempts: [{ number: 1, failedStep: "qa" }] },
      true,
    );
    expect(rows(view)).toEqual([
      "1 implement 1 passed",
      "1 qa 1 failed",
      "1 diagnosis 1 failed",
      "1 diagnosis 2 passed",
      "1 missing-work 1 failed",
      "1 missing-work 2 passed",
      "- merge - not-started",
    ]);
  });

  it("a blocked task's last step failed", () => {
    const view = runSteps(
      [session("implement-1", 30, 25), session("qa-1", 25, 20)],
      { status: "blocked", attempts: [] },
      false,
    );
    expect(rows(view)).toEqual(["1 implement 1 passed", "1 qa 1 failed", "- merge - not-started"]);
  });

  it("an attempt that failed at merge keeps its last step passed", () => {
    const view = runSteps(
      [
        session("implement-1", 60, 55),
        session("qa-1", 55, 50),
        session("review-1", 50, 45),
        session("implement-1", 40, 35, { attempt: 2 }),
        session("qa-1", 35, 30, { attempt: 2 }),
        session("review-1", 30, 25, { attempt: 2 }),
      ],
      { status: "done", attempts: [{ number: 1, failedStep: "merge" }] },
      false,
    );
    expect(rows(view)).toEqual([
      "1 implement 1 passed",
      "1 qa 1 passed",
      "1 review 1 passed",
      "2 implement 1 passed",
      "2 qa 1 passed",
      "2 review 1 passed",
      "- merge - passed",
    ]);
  });

  it("work rounds are counted per attempt: attempt 1's last round failed, attempt 2's rounds stand apart", () => {
    const view = runSteps(
      [
        session("work-1", 60, 55),
        session("work-2", 55, 50),
        session("diagnosis-1", 50, 48),
        session("work-1", 40, 35, { attempt: 2 }),
      ],
      { status: "done", attempts: [{ number: 1, failedStep: "work" }] },
      false,
    );
    expect(rows(view)).toEqual([
      "1 work 1 failed",
      "1 work 2 failed",
      "1 diagnosis 1 passed",
      "2 work 1 passed",
      "- merge - passed",
    ]);
  });
});
