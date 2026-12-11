/** The automated run's decisions, with fake agents, Git and task list. Real Git is in automation.test.ts. */
import { describe, expect, it, vi } from "vitest";
import {
  runAutomation,
  type AgentCall,
  type AgentReply,
  type AutomationPorts,
} from "../../src/application/automation.js";
import { newTaskRun, notificationText, renderReport, type RunState } from "../../src/core/automation.js";
import { AgentCallError, CancelledError } from "../../src/core/errors.js";
import type { Task, TaskStatus } from "../../src/core/tasks.js";

const TIME = "2026-11-09T08:00:00.000Z";

type Stage = "spec" | "spec-review" | "implement" | "qa" | "review" | "diagnosis" | "missing-work" | "pm-answer";

function stageOf(call: AgentCall): Stage {
  if (call.role === "qa") return "qa";
  if (call.role === "diagnosis") return "diagnosis";
  if (call.role === "pm") {
    if (call.prompt.includes("in the user's place. You only read")) return "pm-answer";
    if (call.prompt.includes("reviewing a spec change")) return "spec-review";
    return call.prompt.includes("missing") ? "missing-work" : "review";
  }
  return call.prompt.includes("## Stage: spec") ? "spec" : "implement";
}

function taskOf(call: AgentCall): number {
  return Number(/Task #(\d+):/.exec(call.prompt)?.[1]);
}

type Responder = (call: AgentCall, count: number) => Partial<AgentReply> | Error | Promise<Partial<AgentReply> | Error>;

const diagnosis = (cause: string, extra: Record<string, unknown> = {}) => ({
  cause,
  evidence: `evidence for ${cause}`,
  fix: `fix for ${cause}`,
  question: "",
  isCausedByLuseen: false,
  ...extra,
});

const DEFAULT_OUTPUT: Record<Stage, unknown> = {
  spec: null,
  "spec-review": { verdict: "approve", feedback: "" },
  implement: null,
  qa: { result: "pass", failures: [], summary: "ok" },
  review: { verdict: "approve", feedback: "", requirementIds: ["FR-X-001"] },
  diagnosis: diagnosis("implementation"),
  "missing-work": {
    existingTaskId: null,
    title: "Run Postgres for development and tests",
    description: "Postgres runs in Docker Compose. Accepted when the tests connect.",
    spec: null,
    role: "devops",
  },
  // Without a valid answer, the PM leaves the question to the user, as before FR-AUTO-059.
  "pm-answer": null,
};

const QA_FAIL = { output: { result: "fail", failures: [{ testCase: "TC-X-1", output: "no" }], summary: "bad" } };

interface FakeOptions {
  readonly tasks: readonly Task[];
  readonly respond?: Partial<Record<Stage, Responder>>;
  readonly conflicts?: readonly number[];
  readonly cost?: number;
  readonly signal?: AbortSignal;
  readonly answers?: Map<number, string>;
  /** FR-AUTO-057: tasks with an open workflow change. */
  readonly openChanges?: ReadonlySet<number>;
}

function fake(options: FakeOptions) {
  const tasks = new Map(options.tasks.map((task) => [task.id, task]));
  const calls: (AgentCall & { stage: Stage; task: number })[] = [];
  const statuses: [number, TaskStatus][] = [];
  const commits: { worktree: string; message: string }[] = [];
  const merged: string[] = [];
  const created: string[] = [];
  const removed: string[] = [];
  const events: string[] = [];
  const counts = new Map<string, number>();
  const answers = options.answers ?? new Map<number, string>();
  let active = 0;
  let mostActive = 0;
  const states: RunState[] = [];
  const ports: AutomationPorts = {
    git: {
      createTaskWorktree: (branch) => {
        created.push(`/worktrees/${branch}`);
        return Promise.resolve(`/worktrees/${branch}`);
      },
      diff: (worktree, paths) =>
        Promise.resolve(`diff of ${worktree}${paths === undefined ? "" : ` in ${paths.join()}`}`),
      commitAll: (worktree, message) => {
        commits.push({ worktree, message });
        return Promise.resolve(true);
      },
      mergeIntoRun: (branch) => {
        const id = Number(/task-(\d+)/.exec(branch)?.[1]);
        if (options.conflicts?.includes(id)) return Promise.resolve({ isMerged: false, conflicts: ["src/shared.ts"] });
        merged.push(branch);
        events.push(`merged ${id}`);
        return Promise.resolve({ isMerged: true });
      },
      removeWorktree: (worktree) => {
        removed.push(worktree);
        return Promise.resolve();
      },
      startIntegration: (_branch, integrationBranch) =>
        Promise.resolve({ worktree: `/worktrees/${integrationBranch}`, conflicts: [] }),
      finishIntegration: () => Promise.resolve([]),
    },
    runAgent: async (call) => {
      const stage = stageOf(call);
      const task = taskOf(call);
      calls.push({ ...call, stage, task });
      events.push(`start ${task} ${stage}`);
      const key = `${task}:${stage}`;
      const count = (counts.get(key) ?? 0) + 1;
      counts.set(key, count);
      active += 1;
      mostActive = Math.max(mostActive, active);
      try {
        const reply = await (options.respond?.[stage]?.(call, count) ?? {});
        if (reply instanceof Error) throw reply;
        return { costUsd: options.cost ?? 0.01, finalMessage: "done", output: DEFAULT_OUTPUT[stage], ...reply };
      } finally {
        active -= 1;
      }
    },
    tasks: {
      get: (id) => tasks.get(id),
      setStatus: (id, status) => {
        statuses.push([id, status]);
        const found = tasks.get(id);
        if (found !== undefined) tasks.set(id, { ...found, status });
      },
      listRoadmap: () => [...tasks.values()],
      add: (input) => {
        const id = Math.max(...tasks.keys()) + 1;
        const added: Task = {
          ...task(id),
          title: input.title,
          description: input.description,
          spec: input.spec,
          milestoneId: input.milestoneId,
          ...input.origin,
        };
        tasks.set(id, added);
        return added;
      },
      hasOpenChange: (id) => Promise.resolve(options.openChanges?.has(id) === true),
      addDependency: (taskId, dependsOnId) => {
        const found = tasks.get(taskId);
        if (found === undefined || tasks.get(dependsOnId)?.dependsOn.includes(taskId) === true) {
          throw new Error("cycle");
        }
        tasks.set(taskId, { ...found, dependsOn: [...found.dependsOn, dependsOnId] });
      },
    },
    takeAnswer: (taskId) => {
      const answer = answers.get(taskId);
      answers.delete(taskId);
      return Promise.resolve(answer);
    },
    pause: async () => {
      await delay(2);
    },
    saveState: (state) => {
      states.push(state);
      return Promise.resolve();
    },
    saveLog: () => Promise.resolve(),
    now: () => new Date(TIME),
    signal: options.signal ?? new AbortController().signal,
    docsPath: ".luseen/sdd",
  };
  return {
    ports,
    calls,
    statuses,
    commits,
    merged,
    created,
    removed,
    events,
    states,
    tasks,
    mostActive: () => mostActive,
  };
}

function task(id: number, dependsOn: number[] = [], status: TaskStatus = "open"): Task {
  return {
    id,
    title: `T${id}`,
    description: `About ${id}`,
    status,
    milestoneId: 1,
    spec: "core",
    dependsOn,
    createdAt: TIME,
    updatedAt: TIME,
    addedBy: "user",
    addedInRun: null,
    addedForTask: null,
    role: "developer",
    workflow: "on",
    qa: "ask",
  };
}

function initial(tasks: readonly Task[], extra: Partial<RunState> = {}): RunState {
  return {
    runId: "r1",
    roadmapId: 1,
    roadmapTitle: "Launch",
    runBranch: "luseen/auto/r1/run",
    startedAt: TIME,
    finishedAt: null,
    outcome: null,
    model: "haiku",
    effort: "low",
    timeoutMinutes: 30,
    limitResetsAt: null,
    spentUsd: 0,
    developers: 2,
    tasks: tasks.map((item) => newTaskRun(item, "waiting", null)),
    skippedInProgress: [],
    ...extra,
  };
}

const CONTEXT = { roadmapTitle: "Launch", roadmapGoal: "Ship", milestoneTitle: "M", milestoneGoal: "Start" };

async function run(options: FakeOptions, extra: Partial<RunState> = {}) {
  const harness = fake(options);
  const withContexts = new Map(options.tasks.map((item) => [item.id, CONTEXT]));
  const state = await runAutomation(
    { state: initial(options.tasks, extra), contexts: withContexts, doneBefore: new Set() },
    harness.ports,
  );
  const byId = (id: number) => state.tasks.find((item) => item.taskId === id);
  return { ...harness, state, byId };
}

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** QA always fails for these tasks. */
const failingQa =
  (...ids: number[]): Responder =>
  (call) =>
    ids.includes(taskOf(call)) ? QA_FAIL : {};

describe("automated run", () => {
  it("TC-AUTO-009: a task starts only after the task it depends on is merged", async () => {
    const { events, state } = await run({
      tasks: [task(1), task(2, [1])],
      respond: { implement: async () => (await delay(20), {}) },
    });
    expect(state.outcome).toBe("completed");
    expect(events.indexOf("start 2 spec")).toBeGreaterThan(events.indexOf("merged 1"));
  });

  it("TC-AUTO-011: no more than --developers tasks run at once, in roadmap order", async () => {
    const { calls, mostActive } = await run({
      tasks: [task(1), task(2), task(3), task(4)],
      respond: { spec: async () => (await delay(15), {}) },
    });
    expect(mostActive()).toBeLessThanOrEqual(2);
    const firstSpecs = calls.filter((call) => call.stage === "spec").map((call) => call.task);
    expect(firstSpecs.slice(0, 2).sort()).toEqual([1, 2]);
  });

  it("TC-AUTO-013: dependants wait while a task is retried, and other tasks carry on", async () => {
    const causes = ["tests", "tests", "implementation", "implementation", "implementation"];
    const { state, byId, statuses, calls } = await run({
      tasks: [task(1), task(2, [1]), task(3, [1]), task(4, [3]), task(5)],
      respond: {
        qa: failingQa(1),
        diagnosis: (_call, count) => ({ output: diagnosis(causes[count - 1] ?? "implementation") }),
      },
    });
    expect(byId(5)?.status).toBe("done");
    // FR-AUTO-047: 8 attempts by default, whatever the causes.
    expect(byId(1)).toMatchObject({ status: "needs-you", attempt: 8 });
    expect(byId(1)?.attempts).toHaveLength(8);
    expect(statuses).toContainEqual([1, "blocked"]);
    for (const id of [2, 3, 4]) {
      expect(calls.some((call) => taskOf(call) === id)).toBe(false);
      expect(byId(id)).toMatchObject({ status: "waiting", waitingFor: 1 });
      expect(byId(id)?.reason).toContain("task #1");
    }
    expect(state.outcome).toBe("needs-you");
  });

  it("TC-AUTO-014: the task list shows in-progress, then done or blocked", async () => {
    const { statuses } = await run({ tasks: [task(1)] });
    expect(statuses).toEqual([
      [1, "in-progress"],
      [1, "done"],
    ]);
  });

  it("TC-AUTO-018: an approved task is committed with its requirements, then merged", async () => {
    const { commits, merged, byId } = await run({ tasks: [task(1)] });
    expect(commits).toEqual([
      { worktree: "/worktrees/luseen/auto/r1/task-1", message: "#1 T1\n\nRequirements: FR-X-001" },
    ]);
    expect(merged).toEqual(["luseen/auto/r1/task-1"]);
    expect(byId(1)).toMatchObject({ status: "done", branch: "luseen/auto/r1/task-1", requirementIds: ["FR-X-001"] });
  });

  it("TC-AUTO-019: a conflicting merge fails the attempt, naming the files", async () => {
    const { byId, merged } = await run({ tasks: [task(1), task(2)], conflicts: [2] });
    expect(byId(1)?.status).toBe("done");
    expect(byId(2)).toMatchObject({ status: "needs-you" });
    expect(byId(2)?.attempts[0]).toMatchObject({ failedStep: "merge" });
    expect(byId(2)?.attempts[0]?.reason).toContain("src/shared.ts");
    expect(merged).toEqual(["luseen/auto/r1/task-1"]);
  });

  it("TC-AUTO-020: worktrees are removed, and a failed attempt's work is committed as WIP", async () => {
    const { created, removed, commits } = await run({ tasks: [task(1), task(2)], respond: { qa: failingQa(2) } });
    expect(removed.sort()).toEqual(created.sort());
    expect(created).toContain("/worktrees/luseen/auto/r1/task-1");
    expect(created).toContain("/worktrees/luseen/auto/r1/task-2-attempt-2");
    expect(commits.find((commit) => commit.worktree.endsWith("task-2"))?.message).toContain("WIP");
  });

  it("TC-AUTO-021: no agent gets a dollar limit, and the estimated cost is kept in run.json only", async () => {
    const { calls, state } = await run({ tasks: [task(1)], cost: 0.5 });
    expect(calls.every((call) => !("maxBudgetUsd" in call))).toBe(true);
    expect(state.spentUsd).toBe(2.5);
  });

  it("TC-AUTO-024: the PM's spec feedback goes back to the developer, with the task's goals", async () => {
    const { calls, byId } = await run({
      tasks: [task(1)],
      respond: {
        "spec-review": (_call, count) =>
          count === 1 ? { output: { verdict: "refine", feedback: "add an error case" } } : {},
      },
    });
    const review = calls.find((call) => call.stage === "spec-review");
    for (const part of ["T1", "About 1", "Start", "Ship"]) expect(review?.prompt).toContain(part);
    expect(review?.prompt).toContain("diff of /worktrees/luseen/auto/r1/task-1 in .luseen/sdd");
    const specs = calls.filter((call) => call.stage === "spec");
    expect(specs[1]?.prompt).toContain("add an error case");
    expect(byId(1)?.status).toBe("done");
  });

  it("TC-AUTO-025: implementation never starts without an approved spec", async () => {
    const { calls, byId } = await run({
      tasks: [task(1)],
      respond: { "spec-review": () => ({ output: { verdict: "refine", feedback: "no" } }) },
    });
    expect(calls.some((call) => call.stage === "implement" || call.stage === "qa")).toBe(false);
    expect(byId(1)?.status).toBe("needs-you");
  });

  it("TC-AUTO-026: QA runs separately, and its failures go back to the developer", async () => {
    const failure = {
      result: "fail",
      failures: [{ testCase: "TC-AUTH-002", output: "expected 401" }],
      summary: "1 failed",
    };
    const { calls, byId } = await run({
      tasks: [task(1)],
      respond: { qa: (_call, count) => (count === 1 ? { output: failure } : {}) },
    });
    const qa = calls.find((call) => call.stage === "qa");
    expect(qa?.role).toBe("qa");
    expect(qa?.prompt).toContain("test-spec");
    const fixes = calls.filter((call) => call.stage === "implement");
    expect(fixes[1]?.prompt).toContain("TC-AUTH-002: expected 401");
    expect(byId(1)?.status).toBe("done");
  });

  it("TC-AUTO-027: the PM's review sees the diff and QA, and changes go back through QA", async () => {
    const { calls, byId } = await run({
      tasks: [task(1)],
      respond: {
        review: (_call, count) =>
          count === 1 ? { output: { verdict: "changes", feedback: "rename it", requirementIds: [] } } : {},
      },
    });
    const stages = calls.map((call) => call.stage);
    expect(stages).toEqual(["spec", "spec-review", "implement", "qa", "review", "implement", "qa", "review"]);
    const review = calls.find((call) => call.stage === "review");
    expect(review?.prompt).toContain("diff of /worktrees/luseen/auto/r1/task-1");
    expect(review?.prompt).toContain('"result":"pass"');
    expect(calls[5]?.prompt).toContain("rename it");
    expect(byId(1)?.status).toBe("done");
  });

  it("TC-AUTO-028: an agent that couldn't do its work runs again 3 times without counting a round, then counts as rejected", async () => {
    const firstAttempt = (outcome: Awaited<ReturnType<typeof run>>, stage: Stage) =>
      outcome.calls.filter((call) => call.stage === stage && call.attempt === 1);

    const invalid = await run({
      tasks: [task(1)],
      respond: { "spec-review": () => ({ output: { verdict: "maybe" } }) },
    });
    expect(firstAttempt(invalid, "spec-review").map((call) => call.step)).toEqual(
      [1, 2, 3].flatMap((round) => [
        `spec-review-${round}`,
        ...[1, 2, 3].map((rerun) => `spec-review-${round}-rerun-${rerun}`),
      ]),
    );
    expect(invalid.byId(1)?.attempts[0]).toMatchObject({ failedStep: "spec-review", rounds: { specReviews: 3 } });
    expect(invalid.byId(1)?.attempts[0]?.reason).toContain("wasn't a valid verdict");
    expect(invalid.calls.some((call) => call.stage === "implement")).toBe(false);

    const crashing = await run({ tasks: [task(1)], respond: { qa: () => new AgentCallError("exit code 1", 0.2) } });
    expect(firstAttempt(crashing, "qa")).toHaveLength(12);
    expect(crashing.byId(1)?.attempts[0]).toMatchObject({ failedStep: "qa", rounds: { qaRuns: 3 } });
    expect(crashing.byId(1)?.attempts[0]?.reason).toContain("exit code 1");
    expect(crashing.calls.some((call) => call.stage === "review")).toBe(false);

    const slow = await run({
      tasks: [task(1)],
      respond: { implement: () => new AgentCallError("timed out after 1 minutes", null) },
    });
    expect(firstAttempt(slow, "implement")).toHaveLength(12);
    expect(slow.byId(1)?.attempts[0]?.reason).toContain("timed out");

    const denied = await run({
      tasks: [task(1)],
      respond: { qa: () => ({ ...QA_FAIL, permissionDenials: ["Bash: cat x; npm test"] }) },
    });
    expect(firstAttempt(denied, "qa")).toHaveLength(12);
    const [failed] = denied.byId(1)?.attempts ?? [];
    expect(failed?.reason).toContain("cat x; npm test");
    expect(failed?.permissionDenials).toContain("Bash: cat x; npm test");
    // A denial followed by a clean run doesn't count a round.
    const once = await run({
      tasks: [task(1)],
      respond: { qa: (_call, count) => (count === 1 ? { permissionDenials: ["Bash: git diff"] } : {}) },
    });
    expect(once.byId(1)).toMatchObject({ status: "done", rounds: { qaRuns: 1 } });
    expect(once.calls.filter((call) => call.stage === "qa").map((call) => call.step)).toEqual(["qa-1", "qa-1-rerun-1"]);
  });

  it("TC-AUTO-029: each stage of an attempt stops after exactly 3 rounds", async () => {
    const qa = await run({
      tasks: [task(1)],
      respond: {
        qa: () => ({ output: { result: "fail", failures: [{ testCase: "TC-9", output: "" }], summary: "" } }),
      },
    });
    expect(qa.calls.filter((call) => call.stage === "qa" && call.attempt === 1)).toHaveLength(3);
    expect(qa.byId(1)?.attempts[0]?.reason).toContain("3 QA runs. Last: TC-9");
    const review = await run({
      tasks: [task(1)],
      respond: { review: () => ({ output: { verdict: "changes", feedback: "again", requirementIds: [] } }) },
    });
    expect(review.calls.filter((call) => call.stage === "review" && call.attempt === 1)).toHaveLength(3);
    expect(review.byId(1)?.attempts[0]?.reason).toContain("implementation reviews. Last: again");
  });

  it("TC-AUTO-030: a plan usage limit starts no new agent, puts unfinished tasks back, and isn't a rejected round", async () => {
    const resetsAt = "2026-11-13T04:00:00.000Z";
    const { calls, state, statuses } = await run(
      {
        tasks: [task(1), task(2), task(3)],
        respond: {
          "spec-review": () =>
            new AgentCallError("You've hit your session limit · resets 4am", null, { isUsageLimit: true, resetsAt }),
        },
      },
      { developers: 1 },
    );
    expect(calls.filter((call) => call.stage === "spec-review")).toHaveLength(1);
    expect(state.outcome).toBe("limit-reached");
    expect(state.limitResetsAt).toBe(resetsAt);
    expect(state.tasks.map((item) => item.status)).toEqual(["open", "open", "open"]);
    expect(state.tasks[0]?.rounds.specReviews).toBe(1);
    expect(state.tasks[0]?.reason).toBe(`Claude's usage limit is reached; it resets ${resetsAt}.`);
    expect(statuses).toContainEqual([1, "open"]);
  });

  it("TC-AUTO-031: an agent that times out counts toward its stage's rounds", async () => {
    const { byId } = await run({
      tasks: [task(1)],
      respond: { implement: () => new AgentCallError("timed out after 1 minutes", null) },
    });
    expect(byId(1)?.attempts[0]?.reason).toContain("timed out");
  });

  it("TC-AUTO-037: stopping the run puts running tasks back to open and merges nothing more", async () => {
    const controller = new AbortController();
    const { state, merged, statuses, commits } = await run({
      tasks: [task(1), task(2, [1]), task(3)],
      signal: controller.signal,
      respond: {
        implement: (call) => {
          if (taskOf(call) === 3) {
            controller.abort();
            return new CancelledError("Cancelled.");
          }
          return {};
        },
      },
    });
    expect(state.outcome).toBe("interrupted");
    expect(merged.every((branch) => !branch.endsWith("task-3"))).toBe(true);
    expect(state.tasks.find((item) => item.taskId === 3)?.status).toBe("open");
    expect(statuses).toContainEqual([3, "open"]);
    expect(commits.find((commit) => commit.worktree.endsWith("task-3"))?.message).toContain("WIP");
  });

  it("FR-AUTO-001 edge case: a task removed from the list during the run is skipped", async () => {
    const harness = fake({ tasks: [task(1)] });
    const state = await runAutomation(
      { state: initial([task(1), task(2)]), contexts: new Map(), doneBefore: new Set() },
      harness.ports,
    );
    expect(state.tasks.find((item) => item.taskId === 2)).toMatchObject({ status: "skipped" });
  });
});

describe("failed attempts, diagnoses and the user", () => {
  it("TC-AUTO-078, TC-AUTO-096: the same cause again doesn't stop the task; it needs the user only after 8 attempts", async () => {
    const { byId, calls, statuses, state } = await run({
      tasks: [task(1), task(2)],
      respond: {
        qa: failingQa(1),
        diagnosis: () => ({ output: diagnosis("implementation", { evidence: "TC-X-1 fails" }) }),
      },
    });
    expect(calls.filter((call) => call.stage === "diagnosis")).toHaveLength(8);
    expect(Math.max(...calls.filter((call) => taskOf(call) === 1).map((call) => call.attempt))).toBe(8);
    expect(byId(1)).toMatchObject({ status: "needs-you", attempt: 8 });
    expect(byId(1)?.question).toContain("TC-X-1 fails");
    expect(statuses).toContainEqual([1, "blocked"]);
    expect(byId(2)?.status).toBe("done");
    expect(state.outcome).toBe("needs-you");
  });

  it("TC-AUTO-079: a usage limit on a later attempt isn't an attempt, and no diagnosis runs for it", async () => {
    const limit = new AgentCallError("You've hit your session limit", null, { isUsageLimit: true, resetsAt: null });
    const { byId, calls, state } = await run({
      tasks: [task(1)],
      respond: { qa: failingQa(1), spec: (call) => (call.attempt === 2 ? limit : {}) },
    });
    expect(state.outcome).toBe("limit-reached");
    expect(byId(1)?.status).toBe("open");
    expect(calls.filter((call) => call.stage === "diagnosis")).toHaveLength(1);
    expect(byId(1)?.attempts).toHaveLength(1);
  });

  it("Code review run 1: a failed attempt is recorded even when the plan limit is hit during its diagnosis", async () => {
    const limit = new AgentCallError("You've hit your session limit", null, { isUsageLimit: true, resetsAt: null });
    const { byId, state } = await run({
      tasks: [task(1)],
      respond: { qa: failingQa(1), diagnosis: () => limit },
    });
    expect(state.outcome).toBe("limit-reached");
    expect(byId(1)?.attempts).toHaveLength(1);
    expect(byId(1)?.attempts[0]).toMatchObject({ number: 1, failedStep: "qa", diagnosis: null });
    expect(byId(1)?.attempts[0]?.reason).not.toBe("");
  });

  it("TC-AUTO-080: a saved diagnosis is redacted and cut to 2,000 characters; one that's never valid makes the task need the user", async () => {
    const key = "sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789";
    const summary = `Server said ${key} ${"x".repeat(3_000)}`;
    const long = await run({
      tasks: [task(1)],
      respond: {
        qa: () => ({ output: { result: "fail", failures: [], summary } }),
        diagnosis: (call) => ({ output: diagnosis("tests", { evidence: call.prompt.includes(key) ? summary : "" }) }),
      },
    });
    const [first] = long.byId(1)?.attempts ?? [];
    const evidence = first?.diagnosis?.evidence ?? "";
    expect(evidence.length).toBeLessThanOrEqual(2_000);
    expect(evidence).toContain("[cut: it was longer than 2,000 characters]");
    expect(evidence).not.toContain(key);
    expect(first?.reason.length).toBeLessThanOrEqual(2_000);
    expect(JSON.stringify(long.state)).not.toContain(key);

    const invalid = await run(
      { tasks: [task(1)], respond: { qa: failingQa(1), diagnosis: () => ({ output: "nonsense" }) } },
      { maxAttempts: 1 },
    );
    expect(invalid.calls.filter((call) => call.stage === "diagnosis")).toHaveLength(4);
    expect(invalid.byId(1)).toMatchObject({ status: "needs-you" });
    expect(invalid.byId(1)?.attempts[0]?.diagnosis).toBeNull();
    expect(invalid.byId(1)?.question).toContain("couldn't find out why the last one failed");
  });

  it("TC-AUTO-081: after a spec diagnosis, the next attempt starts at the spec, reviewed by the PM before implementing", async () => {
    const fix = "split the CSV import into upload and mapping";
    const { calls, byId } = await run({
      tasks: [task(1)],
      respond: {
        qa: (call) => (call.attempt === 1 ? QA_FAIL : {}),
        diagnosis: () => ({ output: diagnosis("spec", { fix }) }),
      },
    });
    const second = calls.filter((call) => call.attempt === 2).map((call) => call.stage);
    expect(second.slice(0, 3)).toEqual(["spec", "spec-review", "implement"]);
    expect(calls.find((call) => call.attempt === 2)?.prompt).toContain(fix);
    expect(byId(1)).toMatchObject({ status: "done", attempt: 2, branch: "luseen/auto/r1/task-1-attempt-2" });
  });

  it("TC-AUTO-082: a task needing the user waits with its question, its dependants wait, and the rest finishes", async () => {
    const question = "Which Stripe account key should payments use?";
    const { state, byId, statuses, calls } = await run(
      {
        tasks: [task(1), task(2, [1]), task(3)],
        respond: {
          qa: failingQa(1),
          diagnosis: () => ({ output: diagnosis("needs-user", { evidence: "STRIPE_KEY is missing", question }) }),
        },
      },
      { maxAttempts: 1 },
    );
    expect(byId(3)?.status).toBe("done");
    expect(byId(1)).toMatchObject({ status: "needs-you", question });
    expect(statuses).toContainEqual([1, "blocked"]);
    expect(byId(2)).toMatchObject({ status: "waiting", waitingFor: 1 });
    expect(calls.some((call) => taskOf(call) === 2)).toBe(false);
    expect(state.outcome).toBe("needs-you");
    const report = renderReport(state);
    expect(report.split("\n").slice(0, 4).join("\n")).toContain("## Needs you");
    for (const part of [question, "STRIPE_KEY is missing", "#2 T2", "luseen/auto/r1/task-1", ".luseen/auto/r1/logs/"]) {
      expect(report.slice(0, report.indexOf("- Roadmap")), part).toContain(part);
    }
    expect(notificationText(state).message).toContain("1 task needs you");
  });

  it("TC-AUTO-083: an answer given while the run is going starts a new attempt with it, then the dependants", async () => {
    const answers = new Map<number, string>();
    const { byId, calls, state } = await run(
      {
        tasks: [task(1), task(2, [1]), task(3)],
        answers,
        respond: {
          qa: (call) => (taskOf(call) === 1 && call.attempt === 1 ? QA_FAIL : {}),
          implement: async (call) => (taskOf(call) === 3 ? (await delay(150), {}) : {}),
          diagnosis: () => {
            answers.set(1, "Use the test key from the team vault.");
            return { output: diagnosis("needs-user", { question: "Which Stripe key?" }) };
          },
        },
      },
      { maxAttempts: 1 },
    );
    const retried = calls.find((call) => taskOf(call) === 1 && call.attempt === 2);
    expect(retried?.prompt).toContain("Use the test key from the team vault.");
    expect(byId(1)).toMatchObject({ status: "done", attempt: 2 });
    expect(byId(1)?.answers).toEqual([
      { question: "Which Stripe key?", answer: "Use the test key from the team vault.", afterAttempt: 1 },
    ]);
    expect(byId(2)?.status).toBe("done");
    expect(state.outcome).toBe("completed");
  });

  it("TC-AUTO-084: an environment cause makes the PM add a DevOps task, done first, then the task's next attempt", async () => {
    const { byId, tasks, calls, events, state } = await run({
      tasks: [task(5)],
      respond: {
        qa: (call) =>
          taskOf(call) === 5 && call.attempt === 1
            ? { output: { result: "fail", failures: [], summary: "connection refused on 5432" } }
            : {},
        diagnosis: () => ({ output: diagnosis("environment", { evidence: "connection refused on 5432" }) }),
      },
    });
    const added = tasks.get(6);
    expect(added).toMatchObject({
      title: "Run Postgres for development and tests",
      milestoneId: 1,
      addedBy: "auto-run",
      addedInRun: "r1",
      addedForTask: 5,
      role: "devops",
      status: "done",
    });
    expect(tasks.get(5)?.dependsOn).toContain(6);
    expect(byId(6)).toMatchObject({ status: "done", addedForTask: 5, role: "devops" });
    expect(state.tasks[0]?.taskId).toBe(6);
    expect(
      calls.filter((call) => taskOf(call) === 6 && call.stage === "spec").every((call) => call.role === "devops"),
    ).toBe(true);
    const devops = calls.find((call) => taskOf(call) === 6 && call.stage === "spec");
    expect(devops?.prompt).toContain("You are the DevOps agent.");
    expect(devops?.prompt).toContain("Docker Compose");
    expect(calls.find((call) => taskOf(call) === 6 && call.stage === "qa")?.prompt).toContain("This is a DevOps task");
    expect(events.indexOf("start 5 spec", events.indexOf("merged 6"))).toBeGreaterThan(events.indexOf("merged 6"));
    expect(byId(5)).toMatchObject({ status: "done", attempt: 2 });
    expect(renderReport(state)).toContain("added by the PM for #5");
  });

  it("TC-AUTO-085: two tasks missing the same environment share one DevOps task", async () => {
    let addedId: number | undefined;
    const harnessTasks = [task(5), task(6)];
    const { tasks } = await run({
      tasks: harnessTasks,
      respond: {
        qa: (call) => (taskOf(call) !== 7 && call.attempt === 1 ? QA_FAIL : {}),
        diagnosis: () => ({ output: diagnosis("environment") }),
        "missing-work": () => {
          if (addedId !== undefined) {
            return { output: { ...(DEFAULT_OUTPUT["missing-work"] as object), existingTaskId: addedId } };
          }
          addedId = 7;
          return { output: DEFAULT_OUTPUT["missing-work"] };
        },
      },
    });
    expect([...tasks.values()].filter((item) => item.addedBy === "auto-run")).toHaveLength(1);
    expect(tasks.get(5)?.dependsOn).toContain(7);
    expect(tasks.get(6)?.dependsOn).toContain(7);
    expect(tasks.get(5)?.status).toBe("done");
    expect(tasks.get(6)?.status).toBe("done");
  });

  it("TC-AUTO-085: a second task shares the DevOps task added for the first while it's being worked on", async () => {
    let addedId: number | undefined;
    const { tasks, byId } = await run({
      tasks: [task(5), task(6)],
      respond: {
        // Task 6 fails after the DevOps task added for task 5 has started.
        qa: async (call) => {
          if (taskOf(call) === 6 && call.attempt === 1) await delay(60);
          return taskOf(call) !== 7 && call.attempt === 1 ? QA_FAIL : {};
        },
        implement: async (call) => (taskOf(call) === 7 ? (await delay(200), {}) : {}),
        diagnosis: () => ({ output: diagnosis("environment") }),
        "missing-work": () => {
          if (addedId !== undefined) {
            return { output: { ...(DEFAULT_OUTPUT["missing-work"] as object), existingTaskId: addedId } };
          }
          addedId = 7;
          return { output: DEFAULT_OUTPUT["missing-work"] };
        },
      },
    });
    expect([...tasks.values()].filter((item) => item.addedBy === "auto-run")).toHaveLength(1);
    expect(tasks.get(6)?.dependsOn).toContain(7);
    expect(byId(5)?.status).toBe("done");
    expect(byId(6)?.status).toBe("done");
  });

  it("TC-AUTO-086: the PM adds at most 3 tasks for a failing task, then the task is attempted again until the limit", async () => {
    // Attempts fail at alternating steps, so the same-cause stop doesn't end them first.
    const { tasks, byId } = await run({
      tasks: [task(1)],
      respond: {
        qa: (call) => (taskOf(call) === 1 && call.attempt % 2 === 1 ? QA_FAIL : {}),
        review: (call) =>
          taskOf(call) === 1 && call.attempt % 2 === 0
            ? { output: { verdict: "changes", feedback: "no", requirementIds: [] } }
            : {},
        diagnosis: (call) => ({
          output: diagnosis(call.prompt.includes("Task #1:") ? "dependency" : "implementation"),
        }),
        "missing-work": () => ({ output: { ...(DEFAULT_OUTPUT["missing-work"] as object), role: "developer" } }),
      },
    });
    expect([...tasks.values()].filter((item) => item.addedForTask === 1)).toHaveLength(3);
    expect(byId(1)).toMatchObject({ status: "needs-you", attempt: 8 });
    expect(byId(1)?.question).toContain("Attempts 1 to 8 failed");
  });

  it("TC-AUTO-087, TC-AUTO-097: a PM that never gives a valid reply adds no task, and the failing task tries again", async () => {
    const { tasks, byId, calls } = await run(
      {
        tasks: [task(1)],
        respond: {
          qa: failingQa(1),
          diagnosis: () => ({ output: diagnosis("dependency") }),
          "missing-work": () => ({
            output: { existingTaskId: null, title: "", description: "", spec: null, role: "x" },
          }),
        },
      },
      { maxAttempts: 2 },
    );
    expect(calls.filter((call) => call.stage === "missing-work")).toHaveLength(4);
    expect(tasks.size).toBe(1);
    expect(calls.some((call) => taskOf(call) === 1 && call.attempt === 2)).toBe(true);
    expect(byId(1)).toMatchObject({ status: "needs-you", attempt: 2 });
  });

  it("Code review run 2: the PM can't pick a task outside the roadmap or one being worked on", async () => {
    const picks = [99, 2, 99, 2];
    const { tasks, byId, calls } = await run(
      {
        tasks: [task(1), { ...task(2), status: "in-progress" }],
        openChanges: new Set([2]),
        respond: {
          qa: failingQa(1),
          diagnosis: () => ({ output: diagnosis("dependency") }),
          "missing-work": (_call, count) => ({
            output: { ...(DEFAULT_OUTPUT["missing-work"] as object), existingTaskId: picks[count - 1] ?? 99 },
          }),
        },
      },
      { maxAttempts: 2 },
    );
    expect(calls.filter((call) => call.stage === "missing-work")).toHaveLength(4);
    expect(tasks.get(1)?.dependsOn).not.toContain(2);
    expect(calls.some((call) => taskOf(call) === 2)).toBe(false);
    expect(byId(1)?.status).toBe("needs-you");
  });

  it("Code review run 2: the PM can't pick a task this run skipped because it's in progress elsewhere", async () => {
    const { tasks, byId, calls } = await run(
      {
        tasks: [task(1), { ...task(2), status: "in-progress" }],
        respond: {
          qa: failingQa(1),
          diagnosis: () => ({ output: diagnosis("dependency") }),
          "missing-work": () => ({ output: { ...(DEFAULT_OUTPUT["missing-work"] as object), existingTaskId: 2 } }),
        },
      },
      {
        maxAttempts: 2,
        tasks: [newTaskRun(task(1), "waiting", null)],
        skippedInProgress: [{ taskId: 2, title: "T2" }],
      },
    );
    expect(calls.filter((call) => call.stage === "missing-work")).toHaveLength(4);
    expect(tasks.get(1)?.dependsOn).not.toContain(2);
    expect(calls.some((call) => taskOf(call) === 2)).toBe(false);
    expect(byId(2)).toBeUndefined();
    expect(byId(1)?.status).toBe("needs-you");
  });

  it("Code review run 2: the PM can't pick the failing task itself, or a task that depends on it", async () => {
    const picks = [1, 2, 1, 2];
    const { tasks, byId, calls } = await run(
      {
        tasks: [task(1), task(2, [1])],
        respond: {
          qa: failingQa(1),
          diagnosis: () => ({ output: diagnosis("dependency") }),
          "missing-work": (_call, count) => ({
            output: { ...(DEFAULT_OUTPUT["missing-work"] as object), existingTaskId: picks[count - 1] },
          }),
        },
      },
      { maxAttempts: 2 },
    );
    expect(calls.filter((call) => call.stage === "missing-work")).toHaveLength(4);
    expect(tasks.get(1)?.dependsOn).toEqual([]);
    expect(tasks.size).toBe(2);
    expect(byId(1)?.status).toBe("needs-you");
    expect(byId(2)).toMatchObject({ status: "waiting", waitingFor: 1 });
  });

  it("FR-AUTO-051: the PM may pick a task that's done, and the next attempt starts without running it", async () => {
    const { tasks, byId, calls, state } = await run(
      {
        tasks: [task(1), { ...task(3), status: "done" }],
        respond: {
          qa: (call) => (taskOf(call) === 1 && call.attempt === 1 ? QA_FAIL : {}),
          diagnosis: () => ({ output: diagnosis("dependency") }),
          "missing-work": () => ({ output: { ...(DEFAULT_OUTPUT["missing-work"] as object), existingTaskId: 3 } }),
        },
      },
      { tasks: [newTaskRun(task(1), "waiting", null)] },
    );
    expect(tasks.get(1)?.dependsOn).toEqual([3]);
    expect(tasks.size).toBe(2);
    expect(calls.some((call) => taskOf(call) === 3)).toBe(false);
    expect(byId(1)).toMatchObject({ status: "done", attempt: 2 });
    expect(state.outcome).toBe("completed");
  });

  it("FR-AUTO-051: the PM may pick a task still waiting in the run, which then runs before the failing task's next attempt", async () => {
    const { tasks, byId, events } = await run(
      {
        tasks: [task(1), task(2), task(3)],
        respond: {
          qa: (call) => (taskOf(call) === 1 && call.attempt === 1 ? QA_FAIL : {}),
          diagnosis: () => ({ output: diagnosis("dependency") }),
          "missing-work": () => ({ output: { ...(DEFAULT_OUTPUT["missing-work"] as object), existingTaskId: 3 } }),
        },
      },
      { developers: 1 },
    );
    expect(tasks.get(1)?.dependsOn).toEqual([3]);
    expect(tasks.size).toBe(3);
    const merged3 = events.indexOf("merged 3");
    expect(merged3).toBeGreaterThan(events.indexOf("start 1 missing-work"));
    expect(events.indexOf("start 1 spec", merged3)).toBeGreaterThan(merged3);
    expect(byId(1)).toMatchObject({ status: "done", attempt: 2 });
    expect(byId(3)?.status).toBe("done");
  });

  it("TC-AUTO-093: luseen's own limits 3 times in a row block the task with no question, and the rest goes on", async () => {
    const { byId, state, calls } = await run({
      tasks: [task(1), task(2), task(3, [1])],
      respond: {
        qa: failingQa(1),
        diagnosis: () => ({ output: diagnosis("permissions", { isCausedByLuseen: true }) }),
      },
    });
    expect(byId(1)).toMatchObject({ status: "blocked", question: null, attempt: 3 });
    expect(byId(1)?.reason).toContain("luseen couldn't do this task");
    expect(byId(2)?.status).toBe("done");
    expect(byId(3)?.status).toBe("skipped");
    expect(calls.some((call) => call.stage === "missing-work")).toBe(false);
    expect(state.outcome).toBe("partial");
    expect(renderReport(state)).toContain("## luseen problems");
  });

  it("QA FR-AUTO-055: a diagnosis question asking the user to change luseen's permissions or branches isn't asked", async () => {
    const question = "Merge branch luseen/auto/20261101-100000/run into main, or allow git merge, then continue.";
    const { byId, state } = await run({
      tasks: [task(1), task(2)],
      respond: {
        qa: failingQa(1),
        diagnosis: () => ({ output: diagnosis("needs-user", { question, isCausedByLuseen: true }) }),
      },
    });
    expect(byId(1)).toMatchObject({ status: "blocked", question: null });
    expect(byId(2)?.status).toBe("done");
    expect(state.outcome).toBe("partial");
  });

  it("TC-AUTO-095: a diagnosis that needs the user doesn't ask before the limit; each attempt starts with its fix", async () => {
    const question = "Which Stripe account key should payments use?";
    const fix = "Use a placeholder STRIPE_KEY in .env.example and a mock client";
    const { byId, calls } = await run({
      tasks: [task(1)],
      respond: { qa: failingQa(1), diagnosis: () => ({ output: diagnosis("needs-user", { question, fix }) }) },
    });
    expect(byId(1)).toMatchObject({ status: "needs-you", attempt: 8, question });
    for (let attempt = 2; attempt <= 8; attempt += 1) {
      const first = calls.find((call) => taskOf(call) === 1 && call.attempt === attempt);
      expect(first?.prompt, `attempt ${attempt}`).toContain(fix);
    }
  });

  it("TC-AUTO-096: a task that fails the same way 4 times and passes on attempt 5 finishes, asking nothing", async () => {
    const { byId, state } = await run({
      tasks: [task(1)],
      respond: {
        qa: (call) => (call.attempt < 5 ? QA_FAIL : {}),
        diagnosis: () => ({ output: diagnosis("implementation") }),
      },
    });
    expect(byId(1)).toMatchObject({ status: "done", attempt: 5, question: null });
    expect(state.outcome).toBe("completed");
  });

  it("TC-AUTO-088: a DevOps task that needs something only the user can install waits for them, with its dependants", async () => {
    const question = "Docker isn't installed. Install Docker Desktop, then continue.";
    const { byId, statuses, state, calls } = await run(
      {
        tasks: [{ ...task(1), role: "devops" }, task(2, [1])],
        respond: { qa: failingQa(1), diagnosis: () => ({ output: diagnosis("needs-user", { question }) }) },
      },
      { maxAttempts: 1 },
    );
    expect(calls.find((call) => taskOf(call) === 1)?.role).toBe("devops");
    expect(byId(1)).toMatchObject({ status: "needs-you", question });
    expect(statuses).toContainEqual([1, "blocked"]);
    expect(byId(2)).toMatchObject({ status: "waiting", waitingFor: 1 });
    expect(state.outcome).toBe("needs-you");
  });

  it("TC-AUTO-077: the diagnosis gets the attempt's logs, denials and diff, and the next attempt starts with its fix", async () => {
    const fix = "start Postgres with docker compose up -d db";
    const { calls, byId } = await run({
      tasks: [task(1)],
      respond: {
        qa: (call) =>
          call.attempt === 1 ? { output: { result: "fail", failures: [], summary: "connection refused on 5432" } } : {},
        diagnosis: () => ({ output: diagnosis("tests", { evidence: "connection refused on 5432", fix }) }),
      },
    });
    const diagnosisCall = calls.find((call) => call.stage === "diagnosis");
    expect(diagnosisCall?.role).toBe("diagnosis");
    for (const part of ["connection refused on 5432", "diff of /worktrees/luseen/auto/r1/task-1", "task-1-qa-3"]) {
      expect(diagnosisCall?.prompt).toContain(part);
    }
    const next = calls.find((call) => call.attempt === 2)?.prompt ?? "";
    expect(next.indexOf(fix)).toBeGreaterThan(-1);
    expect(next.indexOf("## First step")).toBeLessThan(next.indexOf("## Stage: spec"));
    expect(byId(1)?.attempts[0]?.diagnosis).toMatchObject({ cause: "tests", fix });
    expect(byId(1)).toMatchObject({ status: "done", attempt: 2 });
  });
});

/** Starts a run whose task list and clock the test can change while it goes, and stops it on request. */
function startRun(options: FakeOptions, extra: Partial<RunState> = {}, now?: () => Date) {
  const controller = new AbortController();
  const harness = fake({ ...options, signal: controller.signal });
  const ports = now === undefined ? harness.ports : { ...harness.ports, now };
  const withContexts = new Map(options.tasks.map((item) => [item.id, CONTEXT]));
  const done = runAutomation(
    { state: initial(options.tasks, extra), contexts: withContexts, doneBefore: new Set() },
    ports,
  );
  return {
    ...harness,
    done,
    stop: () => {
      controller.abort();
    },
  };
}

const latestState = (states: readonly RunState[]) => states.at(-1);

describe("stale tasks, the PM's answers and --keep-going", () => {
  it("TC-AUTO-102: a task set in progress during the run with no workflow change still starts and is done", async () => {
    const { byId, statuses } = await run({ tasks: [task(1), { ...task(2), status: "in-progress" }, task(3, [2])] });
    expect(byId(2)?.status).toBe("done");
    expect(byId(3)?.status).toBe("done");
    expect(statuses.filter(([id]) => id === 2).at(-1)).toEqual([2, "done"]);
  });

  it("TC-AUTO-102: a task set in progress with an open workflow change is skipped, keeps its status, and so do its dependants", async () => {
    const { byId, tasks, calls, statuses } = await run({
      tasks: [task(1), { ...task(2), status: "in-progress" }, task(3, [2])],
      openChanges: new Set([2]),
    });
    // The run never sets task 2's status, and leaves no task it set in progress.
    expect(statuses.filter(([id]) => id === 2)).toEqual([]);
    expect([...tasks.values()].filter((item) => item.id !== 2 && item.status === "in-progress")).toEqual([]);
    expect(byId(2)?.status).toBe("skipped");
    expect(byId(3)?.status).toBe("skipped");
    expect(tasks.get(2)?.status).toBe("in-progress");
    expect(calls.some((call) => taskOf(call) === 2)).toBe(false);
    expect(byId(1)?.status).toBe("done");
  });

  it("TC-AUTO-105: at the attempt limit the PM answers in the user's place, and the next attempt acts on it", async () => {
    const question = "Which Stripe account?";
    const answer = "Use a mock Stripe client";
    const { byId, calls, state } = await run(
      {
        tasks: [task(1)],
        respond: {
          qa: (call) => (taskOf(call) === 1 && call.attempt === 1 ? QA_FAIL : {}),
          diagnosis: () => ({ output: diagnosis("needs-user", { question }) }),
          "pm-answer": () => ({ output: { answer } }),
        },
      },
      { maxAttempts: 1 },
    );
    const next = calls.find((call) => taskOf(call) === 1 && call.attempt === 2 && call.stage === "spec");
    expect(next?.prompt).toContain(answer);
    expect(byId(1)).toMatchObject({ status: "done", attempt: 2, question: null });
    expect(byId(1)?.answers).toEqual([{ question, answer, afterAttempt: 1, by: "pm" }]);
    expect(state.outcome).toBe("completed");
    expect(renderReport(state)).toContain("## Answered by the PM");
  });

  it("TC-AUTO-106: a PM that never gives a valid answer leaves the question to the user after 3 tries", async () => {
    const question = "Which Stripe account?";
    const { byId, calls, state } = await run(
      {
        tasks: [task(1)],
        respond: { qa: failingQa(1), diagnosis: () => ({ output: diagnosis("needs-user", { question }) }) },
      },
      { maxAttempts: 1 },
    );
    expect(calls.filter((call) => call.stage === "pm-answer")).toHaveLength(3);
    expect(byId(1)).toMatchObject({ status: "needs-you", question });
    expect(state.outcome).toBe("needs-you");
  });

  it("TC-AUTO-107: the user's answer, given while the PM's is in force, replaces it at the next attempt", async () => {
    const answers = new Map<number, string>();
    const { calls } = await run(
      {
        tasks: [task(1)],
        answers,
        respond: {
          qa: (call) => {
            if (taskOf(call) !== 1 || call.attempt > 2) return {};
            // The user answers while the attempt after the PM's answer is going.
            if (call.attempt === 2) answers.set(1, "Use the team's test account");
            return QA_FAIL;
          },
          diagnosis: () => ({ output: diagnosis("needs-user", { question: "Which account?" }) }),
          "pm-answer": () => ({ output: { answer: "Use a mock" } }),
        },
      },
      { maxAttempts: 1 },
    );
    const third = calls.find((call) => taskOf(call) === 1 && call.attempt === 3 && call.stage === "spec");
    expect(third?.prompt).toContain("Use the team's test account");
    expect(third?.prompt).not.toContain("Use a mock");
  });

  it("TC-AUTO-108: after 3 PM answers whose attempts all fail, the task needs the user", async () => {
    const { byId, calls } = await run(
      {
        tasks: [task(1)],
        respond: {
          qa: failingQa(1),
          diagnosis: () => ({ output: diagnosis("needs-user", { question: "Which account?" }) }),
          "pm-answer": (_call, count) => ({ output: { answer: `Answer ${count}` } }),
        },
      },
      { maxAttempts: 1 },
    );
    expect(calls.filter((call) => call.stage === "pm-answer")).toHaveLength(3);
    expect(byId(1)).toMatchObject({ status: "needs-you", attempt: 4 });
  });

  it("TC-AUTO-109: --keep-going waits instead of ending, starts a task added meanwhile, then retries the blocked one", async () => {
    const luseen = diagnosis("permissions", { isCausedByLuseen: true });
    const harness = startRun(
      {
        tasks: [task(1)],
        respond: {
          qa: (call) => (taskOf(call) === 1 && call.attempt <= 3 ? QA_FAIL : {}),
          diagnosis: () => ({ output: luseen }),
        },
      },
      { keepGoing: true },
    );
    await vi.waitFor(() => {
      expect(latestState(harness.states)?.waiting?.reason).toContain("#1 is blocked");
    });
    harness.tasks.set(4, task(4));
    const state = await harness.done;
    expect(state.tasks.find((run) => run.taskId === 4)?.status).toBe("done");
    const retried = harness.calls.find((call) => taskOf(call) === 1 && call.attempt === 4);
    expect(retried).toBeDefined();
    expect(harness.events.indexOf("merged 4")).toBeLessThan(
      harness.events.indexOf("start 1 spec", harness.events.indexOf("merged 4")),
    );
    expect(state.outcome).toBe("completed");
  });

  it("TC-AUTO-110: --keep-going ends completed when every task is done", async () => {
    const { state } = await run({ tasks: [task(1), task(2, [1])] }, { keepGoing: true });
    expect(state.outcome).toBe("completed");
    expect(state.waiting ?? null).toBeNull();
  });

  it("TC-AUTO-111: --keep-going with nothing that can go on starts no agent, says why, and ends interrupted when stopped", async () => {
    const harness = startRun(
      {
        tasks: [task(1)],
        respond: {
          qa: failingQa(1),
          diagnosis: () => ({ output: diagnosis("permissions", { isCausedByLuseen: true }) }),
        },
      },
      { keepGoing: true },
    );
    await vi.waitFor(() => {
      expect(latestState(harness.states)?.waiting).not.toBeNull();
    });
    await vi.waitFor(() => {
      expect(latestState(harness.states)?.waiting?.reason).toContain("Checking again");
    });
    const callsWhileWaiting = harness.calls.length;
    await delay(30);
    expect(harness.calls.length).toBe(callsWhileWaiting);
    harness.stop();
    const state = await harness.done;
    expect(state.outcome).toBe("interrupted");
  });

  it("TC-AUTO-112: --keep-going waits for a usage limit to reset, then goes on to completed", async () => {
    let nowMs = Date.parse(TIME);
    const resetsAt = new Date(nowMs + 3 * 60_000).toISOString();
    const harness = startRun(
      {
        tasks: [task(1), task(2)],
        respond: {
          spec: (call, count) =>
            taskOf(call) === 1 && count === 1 ? new AgentCallError("limit", 0, { isUsageLimit: true, resetsAt }) : {},
        },
      },
      { keepGoing: true, developers: 1 },
      () => new Date(nowMs),
    );
    await vi.waitFor(() => {
      expect(latestState(harness.states)?.waiting?.until).toBe(resetsAt);
    });
    expect(latestState(harness.states)?.waiting?.reason).toContain("usage limit");
    const callsWhileWaiting = harness.calls.length;
    await delay(20);
    expect(harness.calls.length).toBe(callsWhileWaiting);
    nowMs += 4 * 60_000;
    const state = await harness.done;
    expect(state.outcome).toBe("completed");
    expect(state.tasks.every((run) => run.status === "done")).toBe(true);
  });
});

describe("QA: --keep-going edge cases", () => {
  /** A run whose pauses are counted, and whose clock and pause the test can replace. */
  function counted(options: FakeOptions, extra: Partial<RunState>, pause?: () => Promise<void>, now?: () => Date) {
    const controller = new AbortController();
    const harness = fake({ ...options, signal: controller.signal });
    let pauses = 0;
    let reads = 0;
    const ports = {
      ...harness.ports,
      pause: async (ms: number) => {
        pauses += 1;
        await (pause === undefined ? harness.ports.pause(ms) : pause());
      },
      tasks: {
        ...harness.ports.tasks,
        listRoadmap: () => {
          reads += 1;
          return harness.ports.tasks.listRoadmap();
        },
      },
      ...(now === undefined ? {} : { now }),
    };
    const withContexts = new Map(options.tasks.map((item) => [item.id, CONTEXT]));
    const done = runAutomation(
      { state: initial(options.tasks, extra), contexts: withContexts, doneBefore: new Set() },
      ports,
    );
    return {
      ...harness,
      done,
      pauses: () => pauses,
      reads: () => reads,
      stop: () => {
        controller.abort();
      },
    };
  }
  const blockedByLuseen = {
    qa: failingQa(1),
    diagnosis: () => ({ output: diagnosis("permissions", { isCausedByLuseen: true }) }),
  };

  it("QA FR-AUTO-060: a run with nothing to do pauses between every check of the roadmap, never looping without one", async () => {
    const harness = counted({ tasks: [task(1)], respond: blockedByLuseen }, { keepGoing: true });
    await vi.waitFor(() => {
      expect(latestState(harness.states)?.waiting?.reason).toContain("#1 is blocked");
    });
    await delay(50);
    harness.stop();
    await harness.done;
    expect(harness.reads()).toBeGreaterThan(2);
    // Each check reads the roadmap once and pauses once; a tight loop would read it far more often.
    expect(harness.reads()).toBeLessThanOrEqual(harness.pauses() + 2);
  });

  it("QA FR-AUTO-060: a skipped task that keeps being skipped doesn't make the run loop without pausing", async () => {
    // Task 2 is set in progress by someone working on it by hand; task 1 keeps failing as a luseen problem.
    const harness = counted(
      {
        tasks: [task(1), { ...task(2), status: "in-progress" }],
        openChanges: new Set([2]),
        respond: blockedByLuseen,
      },
      { keepGoing: true },
    );
    await vi.waitFor(() => {
      expect(latestState(harness.states)?.waiting).toBeTruthy();
    });
    await delay(50);
    harness.stop();
    await harness.done;
    expect(harness.reads()).toBeLessThanOrEqual(harness.pauses() + 2);
  });

  it("QA FR-AUTO-031, FR-AUTO-060: Stop while the run waits ends it at once, even when the pause would last a minute", async () => {
    const never = () => new Promise<void>(() => undefined);
    const harness = counted({ tasks: [task(1)], respond: blockedByLuseen }, { keepGoing: true, developers: 1 }, never);
    await vi.waitFor(() => {
      expect(latestState(harness.states)?.waiting?.reason).toContain("Checking again");
    });
    harness.stop();
    const state = await harness.done;
    expect(state.outcome).toBe("interrupted");
    expect(state.waiting ?? null).toBeNull();
  });

  it("QA FR-AUTO-060: a blocked task isn't retried while nothing changes, and is once its description changes", async () => {
    const harness = counted(
      {
        tasks: [task(1)],
        respond: {
          qa: (call) => (taskOf(call) === 1 && call.attempt <= 3 ? QA_FAIL : {}),
          diagnosis: () => ({ output: diagnosis("permissions", { isCausedByLuseen: true }) }),
        },
      },
      { keepGoing: true },
    );
    await vi.waitFor(() => {
      expect(latestState(harness.states)?.waiting?.reason).toContain("#1 is blocked");
    });
    const pausesBefore = harness.pauses();
    await delay(40);
    expect(harness.pauses()).toBeGreaterThan(pausesBefore + 2);
    expect(harness.calls.some((call) => taskOf(call) === 1 && call.attempt === 4)).toBe(false);
    const found = harness.tasks.get(1);
    if (found !== undefined) harness.tasks.set(1, { ...found, description: "Clearer now" });
    const state = await harness.done;
    expect(harness.calls.some((call) => taskOf(call) === 1 && call.attempt === 4)).toBe(true);
    expect(state.outcome).toBe("completed");
  });

  it("QA FR-AUTO-060: a task added while the run waits that depends on the blocked task doesn't start", async () => {
    const harness = counted({ tasks: [task(1)], respond: blockedByLuseen }, { keepGoing: true });
    await vi.waitFor(() => {
      expect(latestState(harness.states)?.waiting?.reason).toContain("#1 is blocked");
    });
    harness.tasks.set(5, task(5, [1]));
    await vi.waitFor(() => {
      expect(latestState(harness.states)?.tasks.some((run) => run.taskId === 5)).toBe(true);
    });
    await delay(30);
    harness.stop();
    const state = await harness.done;
    expect(harness.calls.some((call) => taskOf(call) === 5)).toBe(false);
    expect(state.outcome).toBe("interrupted");
  });

  it("QA FR-AUTO-061: a usage limit with no reset time waits 5 minutes, starting no agent, then goes on", async () => {
    let nowMs = Date.parse(TIME);
    const harness = counted(
      {
        tasks: [task(1), task(2)],
        respond: {
          spec: (call, count) =>
            taskOf(call) === 1 && count === 1 ? new AgentCallError("limit", 0, { isUsageLimit: true }) : {},
        },
      },
      { keepGoing: true, developers: 1 },
      undefined,
      () => new Date(nowMs),
    );
    await vi.waitFor(() => {
      expect(latestState(harness.states)?.waiting?.until).toBe(new Date(Date.parse(TIME) + 5 * 60_000).toISOString());
    });
    expect(latestState(harness.states)?.waiting?.reason).toContain("usage limit");
    const callsWhileWaiting = harness.calls.length;
    await delay(30);
    expect(harness.calls.length).toBe(callsWhileWaiting);
    nowMs += 5 * 60_000;
    const state = await harness.done;
    expect(state.outcome).toBe("completed");
    expect(state.waiting ?? null).toBeNull();
  });

  it("QA FR-AUTO-061: Stop while waiting for a usage limit ends the run interrupted", async () => {
    const harness = counted(
      {
        tasks: [task(1)],
        respond: {
          spec: (_call, count) => (count === 1 ? new AgentCallError("limit", 0, { isUsageLimit: true }) : {}),
        },
      },
      { keepGoing: true, developers: 1 },
      () => new Promise<void>(() => undefined),
    );
    await vi.waitFor(() => {
      expect(latestState(harness.states)?.waiting?.reason).toContain("usage limit");
    });
    harness.stop();
    const state = await harness.done;
    expect(state.outcome).toBe("interrupted");
    expect(state.tasks[0]?.status).toBe("open");
  });

  it("QA FR-AUTO-057, FR-AUTO-060: a task skipped because someone works on it by hand is never set open or run after another merge", async () => {
    // Task 2 was open when the run began, then someone started a change for it by hand.
    const harness = counted(
      {
        tasks: [task(1), { ...task(2), status: "in-progress" }],
        openChanges: new Set([2]),
        respond: { implement: async (call) => (taskOf(call) === 1 ? (await delay(20), {}) : {}) },
      },
      { keepGoing: true },
    );
    await vi.waitFor(() => {
      expect(harness.tasks.get(1)?.status).toBe("done");
    });
    await delay(40);
    harness.stop();
    await harness.done;
    expect(harness.statuses.filter(([id]) => id === 2)).toEqual([]);
    expect(harness.calls.some((call) => taskOf(call) === 2)).toBe(false);
    expect(harness.tasks.get(2)?.status).toBe("in-progress");
  });

  it("QA FR-AUTO-060: a task done in this run and reopened in the task list is taken in again", async () => {
    const harness = counted({ tasks: [task(1), task(2)], respond: blockedByLuseen }, { keepGoing: true });
    await vi.waitFor(() => {
      expect(latestState(harness.states)?.waiting?.reason).toContain("#1 is blocked");
    });
    const reopened = harness.tasks.get(2);
    if (reopened !== undefined) harness.tasks.set(2, { ...reopened, status: "open", description: "Do it again" });
    await vi
      .waitFor(
        () => {
          expect(harness.calls.filter((call) => taskOf(call) === 2 && call.stage === "spec").length).toBe(2);
        },
        { timeout: 500 },
      )
      .catch(() => undefined);
    harness.stop();
    await harness.done;
    expect(harness.calls.filter((call) => taskOf(call) === 2 && call.stage === "spec").length).toBe(2);
  });
});

describe("review run 1: --keep-going respects the task list", () => {
  it("TC-AUTO-114: a task blocked in the run and then done by hand is never reopened or redone, even after another task merges", async () => {
    const harness = startRun(
      {
        tasks: [task(1), task(2, [9]), task(9)],
        respond: {
          qa: (call) => (taskOf(call) === 1 ? QA_FAIL : {}),
          diagnosis: () => ({ output: diagnosis("permissions", { isCausedByLuseen: true }) }),
          spec: async (call) => (taskOf(call) === 9 ? (await delay(400), {}) : {}),
        },
      },
      { keepGoing: true },
    );
    await vi.waitFor(() => {
      expect(harness.statuses).toContainEqual([1, "blocked"]);
    });
    const found = harness.tasks.get(1);
    if (found !== undefined) harness.tasks.set(1, { ...found, status: "done" });
    const state = await harness.done;
    const blockedAt = harness.statuses.findIndex(([id, status]) => id === 1 && status === "blocked");
    expect(harness.statuses.slice(blockedAt + 1).filter(([id]) => id === 1)).toEqual([]);
    expect(harness.calls.filter((call) => taskOf(call) === 1 && call.stage === "spec")).toHaveLength(3);
    expect(state.tasks.find((run) => run.taskId === 1)).toMatchObject({ status: "done" });
    expect(state.outcome).toBe("completed");
  });

  it("TC-AUTO-115: a usage limit whose reset time is already past still waits before any agent starts again", async () => {
    let nowMs = Date.parse(TIME);
    const past = new Date(nowMs - 60_000).toISOString();
    const harness = startRun(
      {
        tasks: [task(1)],
        respond: {
          spec: (_call, count) =>
            count === 1 ? new AgentCallError("limit", 0, { isUsageLimit: true, resetsAt: past }) : {},
        },
      },
      { keepGoing: true },
      () => new Date(nowMs),
    );
    await vi.waitFor(() => {
      expect(latestState(harness.states)?.waiting?.reason).toContain("usage limit");
    });
    expect(latestState(harness.states)?.waiting?.until).toBe(new Date(nowMs + 5 * 60_000).toISOString());
    const calls = harness.calls.length;
    await delay(20);
    expect(harness.calls.length).toBe(calls);
    nowMs += 6 * 60_000;
    expect((await harness.done).outcome).toBe("completed");
  });
});

describe("QA run 3: tasks changed by hand during a run", () => {
  it("QA FR-AUTO-057: a task left in progress with no workflow change that joins while the run waits is set open, listed as taken back, and run", async () => {
    const harness = startRun(
      {
        tasks: [task(1)],
        respond: {
          qa: failingQa(1),
          diagnosis: () => ({ output: diagnosis("permissions", { isCausedByLuseen: true }) }),
        },
      },
      { keepGoing: true },
    );
    await vi.waitFor(() => {
      expect(latestState(harness.states)?.waiting?.reason).toContain("#1 is blocked");
    });
    harness.tasks.set(7, { ...task(7), status: "in-progress" });
    await vi.waitFor(() => {
      expect(harness.tasks.get(7)?.status).toBe("done");
    });
    harness.stop();
    const state = await harness.done;
    expect(harness.statuses.filter(([id]) => id === 7)[0]).toEqual([7, "open"]);
    expect(state.takenBack).toEqual([{ taskId: 7, title: "T7" }]);
    expect(state.tasks.find((run) => run.taskId === 7)?.status).toBe("done");
  });

  it("QA FR-AUTO-060: a task done by hand before the run starts it is counted done, starts no agent, and its dependant goes on", async () => {
    const shared: { tasks?: Map<number, Task> } = {};
    const harness = startRun(
      {
        tasks: [task(1), task(2), task(3, [2])],
        respond: {
          spec: async (call) => {
            if (taskOf(call) === 1) {
              // Someone finishes task 2 by hand while task 1 runs and task 2 waits for a free developer.
              const found = shared.tasks?.get(2);
              if (found !== undefined) shared.tasks?.set(2, { ...found, status: "done" });
              await delay(10);
            }
            return {};
          },
        },
      },
      { developers: 1 },
    );
    shared.tasks = harness.tasks;
    const state = await harness.done;
    const { calls } = harness;
    const byId = (id: number) => state.tasks.find((item) => item.taskId === id);
    expect(calls.some((call) => taskOf(call) === 2)).toBe(false);
    expect(byId(2)?.status).toBe("done");
    expect(byId(3)?.status).toBe("done");
    expect(state.outcome).toBe("completed");
  });
});
