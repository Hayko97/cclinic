import { describe, expect, it } from "vitest";
import type { AgentSession, RunState } from "./automation.js";
import type { CanvasSources } from "./canvas.js";
import { changeEvents, parseChangeEvents, trimmedEvents, type ChangeEvent } from "./change-events.js";
import { newPlanSession, planSessionSchema, withPhaseTimes, type PlanSession } from "./planning.js";
import { buildProcess, factsKey, renderProcessText, type ChangeFacts, type ProcessSources } from "./process.js";
import type { Roadmap, Task } from "./tasks.js";
import { beginChange, stateKey, type WorkflowState } from "./workflow.js";

const NOW = new Date("2026-12-13T12:00:00.000Z");
const minutesAgo = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000).toISOString();

function change(overrides: Partial<WorkflowState> = {}, taskId: number | null = null): WorkflowState {
  const begun = beginChange(
    { changeType: "feature", spec: "refunds", title: "Refunds", ...(taskId === null ? {} : { taskId }) },
    { key: stateKey(taskId, "main"), approverMode: "user", now: minutesAgo(60) },
  );
  return { ...begun, ...overrides };
}

/** Fixture change-qa-loop: at review, QA failed then passed, the review sent it back then approved. */
function qaLoop(overrides: Partial<WorkflowState> = {}): WorkflowState {
  return change({
    step: "review",
    qaRuns: [
      { passed: false, failures: ["TC-X-001"], at: minutesAgo(40) },
      { passed: true, failures: [], at: minutesAgo(30) },
    ],
    reviews: [
      { verdict: "changes", findings: { blocking: 1, shouldFix: 0, nit: 2 }, at: minutesAgo(20) },
      { verdict: "approve", findings: { blocking: 0, shouldFix: 0, nit: 0 }, at: minutesAgo(10) },
    ],
    decisions: [{ gate: "G1", answer: "approve", approver: "user", notes: null, at: minutesAgo(50) }],
    isReviewDocWritten: true,
    updatedAt: minutesAgo(10),
    ...overrides,
  });
}

function task(id: number, milestoneId: number | null, overrides: Partial<Task> = {}): Task {
  return {
    id,
    title: `Task ${id}`,
    description: null,
    status: "open",
    milestoneId,
    spec: null,
    dependsOn: [],
    createdAt: minutesAgo(60),
    updatedAt: minutesAgo(60),
    addedBy: "user",
    addedInRun: null,
    addedForTask: null,
    role: "developer",
    workflow: "on",
    qa: "ask",
    ...overrides,
  };
}

function roadmap(tasks: Task[][]): Roadmap {
  return {
    id: 1,
    title: "Roadmap 1",
    goal: null,
    createdAt: minutesAgo(60),
    status: "in-progress",
    milestones: tasks.map((milestoneTasks, position) => ({
      id: position + 1,
      roadmapId: 1,
      title: `M${position + 1}`,
      goal: null,
      position,
      createdAt: minutesAgo(60),
      tasks: milestoneTasks,
    })),
  };
}

function agent(role: AgentSession["role"], step: string, started: number, ended: number | null): AgentSession {
  return {
    sessionId: `${role}-${step}`,
    taskId: 5,
    role,
    step,
    cwd: "/w",
    transcriptPath: `/home/.claude/projects/w/${role}-${step}.jsonl`,
    startedAt: minutesAgo(started),
    endedAt: ended === null ? null : minutesAgo(ended),
    exitCode: ended === null ? null : 0,
    costUsd: null,
  };
}

/** Fixture auto-run: task 5 at review, live. */
function autoRun() {
  const state: RunState = {
    runId: "20261212-100000",
    roadmapId: 1,
    roadmapTitle: "Roadmap 1",
    runBranch: "luseen/auto/20261212-100000/run",
    startedAt: minutesAgo(30),
    finishedAt: null,
    outcome: null,
    model: "haiku",
    effort: "low",
    timeoutMinutes: 30,
    limitResetsAt: null,
    spentUsd: 1,
    developers: 1,
    tasks: [
      {
        taskId: 5,
        title: "Task 5",
        dependsOn: [],
        status: "running",
        branch: null,
        rounds: { specReviews: 1, qaRuns: 1, implementationReviews: 0 },
        costUsd: 1,
        reason: null,
        requirementIds: [],
        role: "developer",
        attempt: 1,
        attempts: [],
        question: null,
        answers: [],
        waitingFor: null,
        addedForTask: null,
      },
    ],
    skippedInProgress: [],
  };
  const sessions = [
    agent("developer", "spec-1", 30, 28),
    agent("pm", "spec-review-1", 28, 26),
    agent("developer", "implement-1", 26, 20),
    agent("qa", "qa-1", 20, 15),
    agent("reviewer", "review-1", 14, null),
  ];
  return { state, sessions, isLive: true, pid: 4242 };
}

function sources(
  overrides: Partial<Omit<ProcessSources, "canvas">> & { canvas?: Partial<CanvasSources> } = {},
): ProcessSources {
  const { canvas, ...rest } = overrides;
  return {
    canvas: { overview: { roadmaps: [], unassigned: [] }, runs: [], workflows: [], problems: [], ...canvas },
    events: new Map(),
    facts: new Map(),
    plans: [],
    runReports: new Set(),
    currentBranch: "main",
    workflow: "on",
    documentsFolder: ".luseen/sdd",
    ...rest,
  };
}

const NO_FACTS: ChangeFacts = { requirementChanges: null, hasReviewDoc: false, commit: null };

function planSession(target: PlanSession["target"], overrides: Partial<PlanSession> = {}): PlanSession {
  return {
    ...newPlanSession({
      id: "plan-1",
      target,
      summary: "A shop",
      holder: { place: "claude-code", pid: 1 },
      claudeSessionId: null,
      transcriptPath: null,
      now: minutesAgo(60),
    }),
    ...overrides,
  };
}

describe("process snapshot: the change", () => {
  it("TC-PANE-010: shows the newest ended change when none is open, and null when there's none", () => {
    const older = change({ status: "done", step: "done", updatedAt: minutesAgo(50) }, 3);
    const newer = qaLoop({ status: "done", step: "done", updatedAt: minutesAgo(5) });
    const snapshot = buildProcess(sources({ canvas: { workflows: [older, newer] } }), NOW);

    expect(snapshot.change).toMatchObject({
      key: "branch-main",
      title: "Refunds",
      spec: "refunds",
      qa: "on",
      status: "done",
      step: "done",
    });
    expect(buildProcess(sources(), NOW).change).toBeNull();
  });

  it("TC-PANE-011: a waiting question has its text and its answers", () => {
    const pending = {
      kind: "gate" as const,
      gate: "G5" as const,
      step: null,
      reason: null,
      question: "Approve the change?",
      answers: ["approve", "request changes"],
      answer: null,
      notes: null,
    };
    const snapshot = buildProcess(sources({ canvas: { workflows: [qaLoop({ step: "approval", pending })] } }), NOW);

    expect(snapshot.change?.waiting?.question).toBe("Approve the change?");
    expect(snapshot.change?.waiting?.answers).toHaveLength(2);
  });

  it("TC-PANE-012: the flow lists spec to commit, with each QA and review round", () => {
    const flow = buildProcess(sources({ canvas: { workflows: [qaLoop()] } }), NOW).change?.flow;

    expect(flow?.steps.map((step) => `${step.step} ${step.state}`)).toEqual([
      "spec passed",
      "implement passed",
      "qa passed",
      "review running",
      "preview not-started",
      "approval not-started",
      "commit not-started",
    ]);
    expect(flow?.steps[2]?.rounds.map((round) => round.state)).toEqual(["failed", "passed"]);
    expect(flow?.steps[3]?.rounds.map((round) => round.state)).toEqual(["sent-back", "passed", "running"]);
  });

  it("TC-PANE-014: QA and review rounds carry their results, and the ones that sent work back loop to implement", () => {
    const steps = buildProcess(sources({ canvas: { workflows: [qaLoop()] } }), NOW).change?.flow?.steps ?? [];
    const [qa1, qa2] = steps[2]?.rounds ?? [];
    const [review1, review2] = steps[3]?.rounds ?? [];

    expect(qa1).toMatchObject({ passed: false, failures: ["TC-X-001"], loopsBackTo: "implement" });
    expect(qa2?.loopsBackTo).toBeNull();
    expect(review1).toMatchObject({
      verdict: "changes",
      findings: { blocking: 1, shouldFix: 0, nit: 2 },
      loopsBackTo: "implement",
    });
    expect(review2?.loopsBackTo).toBeNull();
  });

  it("TC-PANE-015: names QA, Reviewer, You for the answer, Developer for the work, and Designer for design files", () => {
    const state = qaLoop({ files: [".luseen/design/design-system.md", "src/a.ts"] });
    const steps = buildProcess(sources({ canvas: { workflows: [state] } }), NOW).change?.flow?.steps ?? [];
    const roles = Object.fromEntries(steps.map((step) => [step.step, step.roles]));

    expect(roles).toMatchObject({
      spec: ["developer", "designer", "you"],
      implement: ["developer"],
      qa: ["qa"],
      review: ["reviewer"],
      preview: ["devops"],
      approval: ["you"],
      commit: ["developer"],
    });
  });

  it("TC-PANE-016: a change with no events still gets its flow, with the default roles", () => {
    const snapshot = buildProcess(sources({ canvas: { workflows: [qaLoop()] } }), NOW);

    expect(snapshot.change?.flow?.steps).toHaveLength(7);
    expect(snapshot.timeline).toEqual([]);
    expect(snapshot.problems).toEqual([]);
  });

  it("TC-PANE-014: the spec step lists its files with changed IDs and the review doc; preview and commit their details", () => {
    const state = qaLoop({
      step: "done",
      status: "done",
      preview: { isRunning: true, detail: "http://localhost:5173", at: minutesAgo(8) },
    });
    const facts: ChangeFacts = {
      requirementChanges: [
        { kind: "added", id: "FR-X-010", text: "new" },
        { kind: "changed", id: "FR-X-002", text: "edited" },
        { kind: "removed", id: "FR-X-003", text: "gone" },
      ],
      hasReviewDoc: true,
      commit: { hash: "abc1234", subject: "feat: refunds" },
    };
    const steps =
      buildProcess(sources({ canvas: { workflows: [state] }, facts: new Map([[factsKey(state), facts]]) }), NOW).change
        ?.flow?.steps ?? [];

    expect(steps[0]?.documents).toEqual([
      { label: "spec.md", path: ".luseen/sdd/specs/refunds/spec.md", detail: "FR-X-002, FR-X-010" },
      { label: "validation.md", path: ".luseen/sdd/specs/refunds/validation.md", detail: null },
      { label: "verification.md", path: ".luseen/sdd/specs/refunds/verification.md", detail: null },
      { label: "Review doc", path: ".luseen/reviews/refunds/review.md", detail: null },
    ]);
    expect(steps[4]?.documents).toEqual([{ label: "Preview", path: null, detail: "http://localhost:5173" }]);
    expect(steps[6]?.documents).toEqual([{ label: "Commit", path: null, detail: "abc1234 feat: refunds" }]);
  });

  it("FR-PANE-014: an open change and a kept one with the same key each show their own documents", () => {
    const open = qaLoop({ startedAt: minutesAgo(30) });
    const kept = change({ status: "done", step: "done", startedAt: minutesAgo(200), updatedAt: minutesAgo(150) });
    const commitOf = (hash: string): ChangeFacts => ({ ...NO_FACTS, commit: { hash, subject: hash } });
    const snapshot = buildProcess(
      sources({
        canvas: { workflows: [open, kept] },
        facts: new Map([
          [factsKey(open), { ...NO_FACTS, requirementChanges: [{ kind: "added", id: "FR-X-009", text: "x" }] }],
          [factsKey(kept), commitOf("old1234")],
        ]),
      }),
      NOW,
    );

    expect(snapshot.change?.flow?.steps[0]?.documents[0]?.detail).toBe("FR-X-009");
    expect(snapshot.changes[1]?.flow?.steps.at(-1)?.documents[0]?.detail).toBe("old1234 old1234");
  });

  it("TC-PANE-018: with no starting commit, the spec files are listed with no IDs", () => {
    const state = qaLoop();
    const steps =
      buildProcess(sources({ canvas: { workflows: [state] }, facts: new Map([[factsKey(state), NO_FACTS]]) }), NOW)
        .change?.flow?.steps ?? [];

    expect(steps[0]?.documents.map((document) => document.detail)).toEqual([null, null, null]);
  });

  it("edge case: the open change of the current branch is shown first, the others can be picked", () => {
    const taskChange = change({ updatedAt: minutesAgo(1) }, 7);
    const branchChange = qaLoop();
    const snapshot = buildProcess(sources({ canvas: { workflows: [taskChange, branchChange] } }), NOW);

    expect(snapshot.change?.key).toBe("branch-main");
    expect(snapshot.changes.map((one) => one.key)).toEqual(["branch-main", "task-7"]);
  });
});

describe("process snapshot: runs, roadmaps and planning", () => {
  const withRun = () =>
    sources({
      canvas: {
        overview: {
          roadmaps: [roadmap([[task(5, 1, { status: "in-progress" }), task(6, 1)], [task(7, 2)]])],
          unassigned: [],
        },
        runs: [autoRun()],
      },
      runReports: new Set(["20261212-100000"]),
    });

  it("TC-PANE-013: a task in an auto run has a round per session, in order, with each session's role", () => {
    const snapshot = buildProcess(withRun(), NOW);
    const flow = snapshot.roadmaps[0]?.milestones[0]?.tasks[0]?.flow;

    expect(flow?.source).toBe("run");
    expect(flow?.steps.map((step) => `${step.step} ${step.state} ${step.roles.join("+")}`)).toEqual([
      "spec passed developer",
      "spec-review passed pm",
      "implement passed developer",
      "qa passed qa",
      "review running reviewer",
      "merge not-started ",
    ]);
  });

  it("TC-PANE-019: a run's report is a document of its task", () => {
    const flow = buildProcess(withRun(), NOW).roadmaps[0]?.milestones[0]?.tasks[0]?.flow;

    expect(flow?.steps.at(-1)?.documents).toEqual([
      { label: "Run report", path: ".luseen/auto/20261212-100000/report.md", detail: null },
    ]);
  });

  it("TC-PANE-020: roadmaps hold their milestones and tasks, each task with where it is and who works on it", () => {
    const snapshot = buildProcess(withRun(), NOW);
    const roadmapView = snapshot.roadmaps[0];

    expect(roadmapView?.milestones.map((milestone) => milestone.tasks.map((one) => one.id))).toEqual([[5, 6], [7]]);
    expect(roadmapView?.milestones[0]?.tasks[0]?.now).toEqual({ step: "review", state: "running", role: "reviewer" });
    expect(roadmapView?.milestones[0]?.tasks[1]?.now).toBeNull();
  });

  it("TC-PANE-021: a new project's phases, the time each started, and the PM's waiting question", () => {
    const session = planSession(
      { kind: "new-project" },
      {
        project: {
          phase: "specs",
          brief: null,
          hasScreens: true,
          isRoadmapAsked: false,
          files: [],
          phaseStartedAt: { brief: minutesAgo(40), specs: minutesAgo(20) },
        },
        questions: {
          questions: [
            {
              header: "Stack",
              question: "Which stack?",
              multiSelect: false,
              options: [
                { label: "Node", description: "" },
                { label: "Go", description: "" },
              ],
            },
          ],
          answers: [null],
          askedAt: minutesAgo(1),
        },
      },
    );
    const planning = buildProcess(sources({ plans: [session] }), NOW).planning[0];

    expect(planning?.phases).toEqual([
      { name: "interview", state: "done", startedAt: minutesAgo(60) },
      { name: "brief", state: "done", startedAt: minutesAgo(40) },
      { name: "specs", state: "current", startedAt: minutesAgo(20) },
      { name: "roadmap", state: "not-started", startedAt: null },
      { name: "design", state: "not-started", startedAt: null },
    ]);
    expect(planning?.waiting).toEqual([{ question: "Which stack?", options: ["Node", "Go"] }]);
  });

  it("TC-PANE-022: a task session shows its proposal, a cancelled one how it ended, and the open one first", () => {
    const proposing = planSession(
      { kind: "task", roadmapId: null },
      {
        id: "plan-2",
        updatedAt: minutesAgo(30),
        proposal: { kind: "task", proposal: {} as never, proposedAt: minutesAgo(31) },
      },
    );
    const cancelled = planSession(
      { kind: "task", roadmapId: null },
      { id: "plan-3", status: "cancelled", updatedAt: minutesAgo(5) },
    );
    const planning = buildProcess(sources({ plans: [cancelled, proposing] }), NOW).planning;

    expect(planning.map((plan) => plan.id)).toEqual(["plan-2", "plan-3"]);
    expect(planning[0]?.phases.map((phase) => `${phase.name} ${phase.state}`)).toEqual([
      "interview done",
      "proposal current",
    ]);
    expect(planning[1]?.phases.map((phase) => `${phase.name} ${phase.state}`)).toEqual([
      "interview done",
      "proposal done",
      "cancelled done",
    ]);
  });

  it("TC-PANE-024: a session saved before phase times loads, and its phases have no times", () => {
    const saved = planSession({ kind: "new-project" });
    const legacy = planSessionSchema.parse(
      JSON.parse(
        JSON.stringify({
          ...saved,
          project: { phase: "roadmap", brief: null, hasScreens: false, isRoadmapAsked: true, files: [] },
        }),
      ),
    );
    const planning = buildProcess(sources({ plans: [legacy] }), NOW).planning[0];

    expect(planning?.phases.slice(1).map((phase) => phase.startedAt)).toEqual([null, null, null, null]);
  });

  it("TC-PANE-044: with nothing yet, the text says there's no change and no roadmap", () => {
    const text = renderProcessText(buildProcess(sources(), NOW));

    expect(text).toContain("No change yet.");
    expect(text).toContain("No roadmap yet.");
  });
});

describe("process snapshot: timeline and size", () => {
  function eventsOf(state: WorkflowState, count: number): ChangeEvent[] {
    return Array.from({ length: count }, (_, index) => ({
      at: new Date(NOW.getTime() + index * 1000).toISOString(),
      change: state.startedAt,
      kind: "step" as const,
      step: "implement" as const,
      role: "developer" as const,
      text: `Event ${index}`,
    }));
  }

  it("TC-PANE-025: the newest 200 events, newest first, with their role, step and text", () => {
    const state = qaLoop();
    const events = [...changeEvents(undefined, state), ...eventsOf(state, 250)];
    const snapshot = buildProcess(
      sources({ canvas: { workflows: [state] }, events: new Map([[state.key, { events, skipped: 0 }]]) }),
      NOW,
    );

    expect(snapshot.timeline).toHaveLength(200);
    expect(snapshot.timeline[0]?.text).toBe("Event 249");
    expect(snapshot.timeline[0]).toMatchObject({ role: "developer", step: "implement" });
  });

  it("TC-PANE-025: only the shown change's own events, not an earlier change's under the same key", () => {
    const state = qaLoop();
    const earlier = eventsOf({ ...state, startedAt: minutesAgo(500) }, 3);
    const snapshot = buildProcess(
      sources({ canvas: { workflows: [state] }, events: new Map([[state.key, { events: earlier, skipped: 0 }]]) }),
      NOW,
    );

    expect(snapshot.timeline).toEqual([]);
  });

  it("TC-PANE-017: the live run's agents are in the timeline", () => {
    const snapshot = buildProcess(sources({ canvas: { runs: [autoRun()] } }), NOW);

    expect(snapshot.timeline[0]).toMatchObject({ role: "reviewer", text: "Reviewer (task 5) started review-1" });
    expect(snapshot.timeline.map((event) => event.text)).toContain("QA (task 5) finished qa-1");
  });

  it("TC-PANE-026: a snapshot past the size limit leaves out the oldest events, then ended changes' flows, and says so", () => {
    const state = qaLoop();
    const long = eventsOf(state, 200).map((event) => ({ ...event, text: "x".repeat(400) }));
    const ended = Array.from({ length: 30 }, (_, index) =>
      change({ status: "done", step: "done", updatedAt: minutesAgo(100 + index) }, 100 + index),
    );
    const snapshot = buildProcess(
      sources({
        canvas: { workflows: [state, ...ended] },
        events: new Map([[state.key, { events: long, skipped: 0 }]]),
      }),
      NOW,
      30_000,
    );

    expect(Buffer.byteLength(JSON.stringify(snapshot))).toBeLessThanOrEqual(30_000);
    expect(snapshot.omitted.events).toBe(200);
    expect(snapshot.omitted.changes).toBeGreaterThan(0);
    expect(snapshot.change?.flow).not.toBeNull();
  });

  it("TC-PANE-026: 5,000 events of 400 characters and 30 ended changes stay within 512 KB at the default limit", () => {
    const state = qaLoop();
    const long = eventsOf(state, 5000).map((event) => ({ ...event, text: "x".repeat(400) }));
    const ended = Array.from({ length: 30 }, (_, index) =>
      change({ status: "done", step: "done", updatedAt: minutesAgo(100 + index) }, 100 + index),
    );
    const snapshot = buildProcess(
      sources({
        canvas: { workflows: [state, ...ended] },
        events: new Map([[state.key, { events: long, skipped: 0 }]]),
      }),
      NOW,
    );

    expect(Buffer.byteLength(JSON.stringify(snapshot))).toBeLessThanOrEqual(512 * 1024);
    expect(snapshot.timeline.length).toBeLessThanOrEqual(200);
    expect(typeof snapshot.omitted.events).toBe("number");
    expect(typeof snapshot.omitted.changes).toBe("number");
  });

  it("TC-PANE-045: invalid event lines are skipped and counted", () => {
    const state = qaLoop();
    const good = eventsOf(state, 4).map((event) => JSON.stringify(event));
    const parsed = parseChangeEvents([good[0], "{not json", good[1], good[2], good[3]].join("\n"));
    const snapshot = buildProcess(
      sources({ canvas: { workflows: [state] }, events: new Map([[state.key, parsed]]) }),
      NOW,
    );

    expect(snapshot.timeline).toHaveLength(4);
    expect(snapshot.skippedEventLines).toBe(1);
  });
});

describe("change events", () => {
  it("TC-PANE-027: a change's saves record started, QA, review, answers, the review doc, the preview and the commit", () => {
    const begun = change();
    const asked = {
      ...begun,
      pending: {
        kind: "gate" as const,
        gate: "G1" as const,
        step: null,
        reason: null,
        question: "Approve the spec?",
        answers: ["approve", "refine", "review-doc"],
        answer: null,
        notes: null,
      },
      updatedAt: minutesAgo(55),
    };
    const approved = {
      ...asked,
      step: "implement" as const,
      pending: null,
      decisions: [
        { gate: "G1" as const, answer: "approve", approver: "user" as const, notes: null, at: minutesAgo(50) },
      ],
      isReviewDocWritten: true,
      updatedAt: minutesAgo(50),
    };
    const failed = {
      ...approved,
      qaRuns: [{ passed: false, failures: ["TC-1"], at: minutesAgo(40) }],
      updatedAt: minutesAgo(40),
    };
    const reviewed = {
      ...failed,
      step: "review" as const,
      reviews: [{ verdict: "approve" as const, findings: { blocking: 0, shouldFix: 0, nit: 1 }, at: minutesAgo(30) }],
      updatedAt: minutesAgo(30),
    };
    const previewed = {
      ...reviewed,
      preview: { isRunning: true, detail: "http://x", at: minutesAgo(20) },
      updatedAt: minutesAgo(20),
    };
    const committed = {
      ...previewed,
      step: "done" as const,
      status: "done" as const,
      isCommitted: true,
      updatedAt: minutesAgo(10),
    };
    const steps = [begun, asked, approved, failed, reviewed, previewed, committed];
    const events = steps.flatMap((state, index) => changeEvents(index === 0 ? undefined : steps[index - 1], state));

    expect(events.map((event) => `${event.kind} ${event.role}`)).toEqual([
      "started developer",
      "asked you",
      "answered you",
      "step developer",
      "review-doc developer",
      "qa-report qa",
      "review-report reviewer",
      "step reviewer",
      "preview devops",
      "step developer",
      "committed developer",
      "ended developer",
    ]);
    expect(events.every((event) => event.change === begun.startedAt)).toBe(true);
    expect(events[2]).toMatchObject({ gate: "G1", answer: "approve", step: "spec" });
  });

  it("FR-PANE-019: a save that changes nothing shown records nothing", () => {
    const state = qaLoop();
    expect(changeEvents(state, { ...state, sessions: [] })).toEqual([]);
  });

  it("TC-PANE-029: appending past the limit drops the oldest half of the lines, keeping the new one last", () => {
    const lines = Array.from({ length: 10 }, (_, index) => `{"n":${index}}`).join("\n") + "\n";
    const next = `{"n":"new"}\n`;
    const trimmed = trimmedEvents(lines, next, Buffer.byteLength(lines) + 5);

    expect(trimmed?.split("\n").filter(Boolean)).toEqual(
      [5, 6, 7, 8, 9].map((n) => `{"n":${n}}`).concat(`{"n":"new"}`),
    );
    expect(trimmedEvents(lines, next, Buffer.byteLength(lines) + 100)).toBeUndefined();
  });

  it("TC-PANE-029: a file of 1 MB minus 10 bytes and a 100-byte event stay under 1 MB", () => {
    const line = `${"y".repeat(99)}\n`;
    const count = Math.floor((1_048_576 - 10) / line.length);
    const head = "z".repeat(1_048_576 - 10 - count * line.length - 1) + "\n";
    const text = head + line.repeat(count);
    expect(Buffer.byteLength(text)).toBe(1_048_576 - 10);
    const next = `${JSON.stringify({ n: "new", pad: "p".repeat(79) })}\n`;
    expect(Buffer.byteLength(next)).toBe(100);
    const trimmed = trimmedEvents(text, next, 1_048_576) ?? "";
    const before = text.split("\n").filter(Boolean);
    const after = trimmed.split("\n").filter(Boolean);

    expect(Buffer.byteLength(trimmed)).toBeLessThan(1_048_576);
    expect(after.at(-1)).toBe(next.trim());
    expect(after.length - 1).toBe(before.length - Math.floor(before.length / 2));
  });
});

describe("planning phase times", () => {
  it("TC-PANE-023: entering a phase, and proposing the first brief, stamp their times once", () => {
    const start = planSession({ kind: "new-project" });
    const project = start.project;
    if (project === null) throw new Error("A new project has a project");
    const proposed = withPhaseTimes(start, {
      ...start,
      project: { ...project, brief: { markdown: "# A", hasScreens: false, proposedAt: minutesAgo(30) } },
      updatedAt: minutesAgo(30),
    });
    const specs = withPhaseTimes(proposed, {
      ...proposed,
      project: { ...project, phase: "specs", brief: null },
      updatedAt: minutesAgo(20),
    });

    expect(specs.project?.phaseStartedAt).toEqual({ brief: minutesAgo(30), specs: minutesAgo(20) });
  });
});
