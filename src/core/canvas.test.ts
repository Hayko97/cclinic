import { describe, expect, it } from "vitest";
import type { AgentSession, RunState } from "./automation.js";
import { buildCanvas, parseTranscriptLine, type CanvasSources } from "./canvas.js";
import type { Roadmap, Task } from "./tasks.js";
import { beginChange, linkSession, stateKey, type WorkflowState } from "./workflow.js";

const NOW = new Date("2026-11-11T12:00:00.000Z");
const minutesAgo = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000).toISOString();

function task(id: number, milestoneId: number | null, change: Partial<Task> = {}): Task {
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
    ...change,
  };
}

function roadmap(id: number, milestones: { id: number; tasks: Task[] }[]): Roadmap {
  return {
    id,
    title: `Roadmap ${id}`,
    goal: null,
    createdAt: minutesAgo(60),
    status: "in-progress",
    milestones: milestones.map((milestone, position) => ({
      id: milestone.id,
      roadmapId: id,
      title: `M${milestone.id}`,
      goal: null,
      position,
      createdAt: minutesAgo(60),
      tasks: milestone.tasks,
    })),
  };
}

function run(roadmapId: number, taskIds: number[], sessions: AgentSession[], isLive = true) {
  const state: RunState = {
    runId: "20261111-110000",
    roadmapId,
    roadmapTitle: `Roadmap ${roadmapId}`,
    runBranch: "luseen/auto/20261111-110000/run",
    startedAt: minutesAgo(30),
    finishedAt: null,
    outcome: null,
    model: "haiku",
    effort: "low",
    timeoutMinutes: 30,
    limitResetsAt: null,
    spentUsd: 3.4,
    developers: 2,
    tasks: taskIds.map((taskId) => ({
      taskId,
      title: `Task ${taskId}`,
      dependsOn: [],
      status: "running",
      branch: null,
      rounds: { specReviews: 0, qaRuns: 0, implementationReviews: 0 },
      costUsd: 1.3,
      reason: null,
      requirementIds: [],
      role: "developer",
      workflow: "on",
      qa: "ask",
      attempt: 1,
      attempts: [],
      question: null,
      answers: [],
      waitingFor: null,
      addedForTask: null,
    })),
    skippedInProgress: [],
  };
  return { state, sessions, isLive, pid: isLive ? 4242 : null };
}

function agent(taskId: number, role: AgentSession["role"], step: string, started: number, ended: number | null) {
  return {
    sessionId: `${role}-${step}`,
    taskId,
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

function change(taskId: number | null, branch = "main"): WorkflowState {
  return beginChange(
    { changeType: "feature", spec: "refunds", ...(taskId === null ? {} : { taskId }) },
    { key: stateKey(taskId, branch), approverMode: "user", now: minutesAgo(20) },
  );
}

const sources = (change: Partial<CanvasSources>): CanvasSources => ({
  overview: { roadmaps: [], unassigned: [] },
  runs: [],
  workflows: [],
  problems: [],
  ...change,
});

describe("canvas model", () => {
  it("FR-GUI-120: a roadmap in a live run and a task worked on by hand each show their own mode", () => {
    const view = buildCanvas(
      sources({
        overview: {
          roadmaps: [
            roadmap(1, [{ id: 1, tasks: [task(6, 1, { status: "in-progress" }), task(7, 1)] }]),
            roadmap(2, [{ id: 2, tasks: [task(12, 2)] }]),
          ],
          unassigned: [],
        },
        runs: [run(1, [6], [agent(6, "qa", "qa-2", 5, null)])],
        workflows: [{ ...change(12), step: "implement" }],
      }),
      NOW,
    );
    expect(view.roadmaps[0]).toMatchObject({
      mode: "ai",
      runId: "20261111-110000",
      done: 0,
      total: 2,
    });
    expect(view.roadmaps[1]).toMatchObject({ mode: null, runId: null });
    const byId = new Map(view.tasks.map((item) => [item.id, item]));
    expect(byId.get(6)).toMatchObject({ mode: "ai", runId: "20261111-110000", step: "qa-2" });
    expect(byId.get(7)).toMatchObject({ mode: null });
    expect(byId.get(12)).toMatchObject({ mode: "manual", step: "implement" });
  });

  it("FR-GUI-120: a task in a live run shows the step of its live agent, listed first, not one that has ended", () => {
    const view = buildCanvas(
      sources({
        overview: {
          roadmaps: [roadmap(1, [{ id: 1, tasks: [task(1, 1, { status: "in-progress" })] }])],
          unassigned: [],
        },
        runs: [run(1, [1], [agent(1, "developer", "implement-1", 10, 5), agent(1, "qa", "qa-1", 10, null)])],
      }),
      NOW,
    );
    expect(view.tasks[0]?.step).toBe("qa-1");
    expect(view.tasks[0]?.sessions.map((session) => session.step)).toEqual(["qa-1", "implement-1"]);
  });

  it("FR-GUI-120: agents working now and before, from run sessions and interactive sessions", () => {
    let state = change(6);
    state = linkSession(state, { sessionId: "recent", transcriptPath: "/t/recent.jsonl" }, minutesAgo(2));
    state = linkSession(state, { sessionId: "older", transcriptPath: "/t/older.jsonl" }, minutesAgo(9));
    const view = buildCanvas(
      sources({
        overview: { roadmaps: [roadmap(1, [{ id: 1, tasks: [task(6, 1)] }])], unassigned: [] },
        runs: [run(1, [6], [agent(6, "qa", "qa-1", 3, null), agent(6, "developer", "implement-1", 20, 10)])],
        workflows: [state],
      }),
      NOW,
    );
    const sessions = view.tasks[0]?.sessions ?? [];
    expect(sessions.filter((item) => item.isLive).map((item) => [item.role, item.id])).toEqual([
      ["you", "recent"],
      ["qa", "qa-qa-1"],
    ]);
    expect(sessions.filter((item) => !item.isLive).map((item) => [item.role, item.step, item.lastActivityAt])).toEqual([
      ["you", "spec", minutesAgo(9)],
      ["developer", "implement-1", minutesAgo(10)],
    ]);
  });

  it("FR-GUI-120: a task's sessions are listed newest first, with source, start, last activity and live status", () => {
    const state = linkSession(change(2), { sessionId: "mine", transcriptPath: "/t/mine.jsonl" }, minutesAgo(1));
    const view = buildCanvas(
      sources({
        overview: { roadmaps: [roadmap(1, [{ id: 1, tasks: [task(2, 1, { spec: "auth" })] }])], unassigned: [] },
        runs: [run(1, [], [agent(2, "developer", "spec-1", 40, 30), agent(2, "pm", "spec-review-1", 29, 25)], false)],
        workflows: [state],
      }),
      NOW,
    );
    expect(view.tasks[0]?.sessions.map((item) => [item.id, item.source, item.isLive])).toEqual([
      ["mine", "interactive", true],
      ["pm-spec-review-1", "agent", false],
      ["developer-spec-1", "agent", false],
    ]);
    expect(view.tasks[0]?.sessions[1]).toMatchObject({ startedAt: minutesAgo(29), lastActivityAt: minutesAgo(25) });
  });

  it("FR-GUI-120: a task's change shows on its card, and a change keyed by branch gets its own card", () => {
    const pending = {
      ...change(2),
      pending: {
        kind: "gate" as const,
        gate: "G1" as const,
        step: null,
        reason: null,
        question: "Approve?",
        answers: ["approve"],
        answer: null,
        notes: null,
      },
    };
    const view = buildCanvas(
      sources({
        overview: { roadmaps: [], unassigned: [task(2, null), task(3, null, { dependsOn: [2] })] },
        workflows: [pending, change(null, "fix-x")],
      }),
      NOW,
    );
    expect(view.tasks[0]).toMatchObject({
      needsYou: true,
      change: {
        spec: "refunds",
        step: "spec",
        status: "open",
        qaRuns: 0,
        reviews: 0,
        decisions: 0,
        skips: 0,
        reason: null,
        pendingQuestion: "Approve?",
      },
    });
    expect(view.tasks[1]?.waitingOn).toEqual([2]);
    expect(view.changes.map((item) => item.key)).toEqual(["branch-fix-x"]);
  });
});

describe("transcript lines", () => {
  it("FR-GUI-120: messages and tool calls come back; invalid and unknown lines are skipped and counted", () => {
    const lines = [
      JSON.stringify({ type: "mode", mode: "default" }),
      JSON.stringify({ type: "user", timestamp: "t1", message: { role: "user", content: "Run the tests" } }),
      JSON.stringify({
        type: "assistant",
        message: {
          content: [
            { type: "thinking", thinking: "hidden" },
            { type: "text", text: "Running them." },
            { type: "tool_use", name: "Bash", input: { command: "npm test" } },
          ],
        },
      }),
      JSON.stringify({
        type: "user",
        message: { content: [{ type: "tool_result", content: [{ type: "text", text: "14 passed" }] }] },
      }),
      "{not json",
      JSON.stringify({ type: "something-new", data: 1 }),
      JSON.stringify({ type: "user", message: { content: "key sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789" } }),
    ];
    const parsed = lines.map((line) => parseTranscriptLine(line));
    expect(parsed.filter((item) => item.isSkipped)).toHaveLength(2);
    expect(parsed.flatMap((item) => item.entries).map((entry) => [entry.kind, entry.tool, entry.text])).toEqual([
      ["user", null, "Run the tests"],
      ["assistant", null, "Running them."],
      ["tool-call", "Bash", '{"command":"npm test"}'],
      ["tool-result", null, "14 passed"],
      ["user", null, "key [REDACTED:anthropic-key]"],
    ]);
  });
});

describe("a task's runs", () => {
  it("FR-GUI-120: a task shows its attempts, diagnoses and question from its run, redacted", () => {
    const live = run(1, [1, 2, 3], []);
    const key = "sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789";
    const [first, second, third] = live.state.tasks;
    if (first === undefined || second === undefined || third === undefined) throw new Error("No tasks");
    const state: RunState = {
      ...live.state,
      tasks: [
        { ...first, status: "needs-you", question: `Which Stripe key? Not ${key}` },
        {
          ...second,
          attempt: 2,
          attempts: [
            {
              number: 1,
              branch: "b",
              failedStep: "qa",
              reason: "QA failed",
              rounds: { specReviews: 1, qaRuns: 3, implementationReviews: 0 },
              permissionDenials: [],
              diagnosis: {
                cause: "environment",
                evidence: `connection refused on 5432 with ${key}`,
                fix: "start Postgres",
                question: "",
                isCausedByLuseen: false,
              },
            },
          ],
        },
        { ...third, status: "waiting", waitingFor: 1 },
      ],
    };
    const view = buildCanvas(
      sources({
        overview: {
          roadmaps: [
            roadmap(1, [
              {
                id: 1,
                tasks: [
                  task(1, 1, { status: "blocked" }),
                  task(2, 1, { status: "in-progress" }),
                  task(3, 1, { role: "devops", addedBy: "auto-run", addedInRun: "r", addedForTask: 2 }),
                ],
              },
            ]),
          ],
          unassigned: [],
        },
        runs: [{ ...live, state }],
      }),
      NOW,
    );
    const byId = new Map(view.tasks.map((item) => [item.id, item]));
    expect(byId.get(1)).toMatchObject({ needsYou: true, run: { status: "needs-you" } });
    expect(byId.get(1)?.run?.question).not.toContain(key);
    expect(byId.get(2)?.run).toMatchObject({
      attempt: 2,
      attempts: [{ number: 1, failedStep: "qa", diagnosis: { cause: "environment", fix: "start Postgres" } }],
    });
    expect(byId.get(2)?.run?.attempts[0]?.diagnosis?.evidence).not.toContain(key);
    expect(byId.get(3)).toMatchObject({ role: "devops", addedForTask: 2, run: { status: "waiting", waitingFor: 1 } });
  });
});

describe("a run that keeps going", () => {
  it("FR-GUI-120: a task in progress but not running in it isn't shown as worked on", () => {
    const live = run(1, [4], []);
    const until = "2026-11-24T18:00:00.000Z";
    const waitingRun = {
      ...live,
      state: {
        ...live.state,
        waiting: { reason: "Claude's usage limit is reached.", until },
        tasks: live.state.tasks.map((item) => ({ ...item, status: "open" as const })),
      },
    };
    const view = buildCanvas(
      sources({
        overview: {
          roadmaps: [roadmap(1, [{ id: 1, tasks: [task(4, 1), task(5, 1, { status: "in-progress" })] }])],
          unassigned: [],
        },
        runs: [waitingRun],
      }),
      NOW,
    );
    const byId = new Map(view.tasks.map((item) => [item.id, item]));
    expect(byId.get(5)).toMatchObject({ mode: null, runId: null });
    expect(byId.get(4)).toMatchObject({ mode: null });
  });

  it("FR-AUTO-059: the PM's answer in force is shown on the task, and a later user answer replaces it", () => {
    const live = run(1, [4], []);
    const withAnswers = (answers: RunState["tasks"][number]["answers"]) => ({
      ...live,
      state: { ...live.state, tasks: live.state.tasks.map((item) => ({ ...item, answers })) },
    });
    const pm = { question: "Which account?", answer: "Use a mock", afterAttempt: 8, by: "pm" as const };
    const viewOf = (answers: RunState["tasks"][number]["answers"]) =>
      buildCanvas(
        sources({
          overview: { roadmaps: [roadmap(1, [{ id: 1, tasks: [task(4, 1)] }])], unassigned: [] },
          runs: [withAnswers(answers)],
        }),
        NOW,
      ).tasks[0]?.run?.pmAnswer;
    expect(viewOf([pm])).toEqual({ question: "Which account?", answer: "Use a mock" });
    expect(viewOf([pm, { question: "Which account?", answer: "Mine", afterAttempt: 9 }])).toBeNull();
  });
});
