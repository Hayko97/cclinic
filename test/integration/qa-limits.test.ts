/** QA: Claude plan limits instead of dollars (automated-mode FR-AUTO-025; roadmap-planning FR-PLAN-015). */
import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { select, text } from "@clack/prompts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openTaskStore } from "../../src/adapters/storage/task-store.js";
import { runAutoCommand, type AutoOptions } from "../../src/cli/auto-command.js";
import { runPlanCommand } from "../../src/cli/plan-command.js";
import type { RunState } from "../../src/core/automation.js";
import { AUTO_REQUIRED_SKILLS } from "../../src/core/constants/agents.js";
import { exitCodeFor } from "../../src/core/errors.js";
import { isLimitReached, limitsFromEvent, type PlanLimits } from "../../src/core/limits.js";
import { agentHarness, makeTempFolder, writeProject, type FakeClaudeRule } from "../support/helpers.js";

vi.mock("@clack/prompts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@clack/prompts")>()),
  confirm: vi.fn(),
  select: vi.fn(),
  multiselect: vi.fn(),
  text: vi.fn(),
}));
const selectMock = vi.mocked(select);
const inputMock = vi.mocked(text);

const isTty = process.stdin.isTTY;
beforeEach(() => {
  process.stdin.isTTY = false;
});
afterEach(() => {
  process.stdin.isTTY = isTty;
  vi.resetAllMocks();
});

/** What Claude Code 2.1.322 really emitted. */
const REAL_EVENT = {
  type: "rate_limit_event",
  rate_limit_info: {
    status: "allowed",
    resetsAt: 1794532800,
    rateLimitType: "five_hour",
    overageStatus: "rejected",
    overageDisabledReason: "org_level_disabled",
    isUsingOverage: false,
    unifiedWindows: {
      five_hour: { utilization: 0.01, resetsAt: 1794532800, status: "allowed" },
      seven_day: { utilization: 0.32, resetsAt: 1794927600, status: "allowed" },
    },
  },
  uuid: "00000000-0000-4000-8000-000000000000",
  session_id: "11111111-1111-4111-8111-111111111111",
};
const RESETS_AT = 1794532800;
const RESETS_ISO = new Date(RESETS_AT * 1000).toISOString();
const rejectedEvent = {
  type: "rate_limit_event",
  rate_limit_info: {
    status: "rejected",
    resetsAt: RESETS_AT,
    unifiedWindows: { five_hour: { utilization: 1, resetsAt: RESETS_AT, status: "rejected" } },
  },
};

/** An older luseen's GUI layout, which luseen now leaves as it is (FR-GUI-119). */
const OLD_LAYOUT = '{"frames":{}}\n';

/** FR-GUI-119: the old layout is untouched, nothing else is under .luseen/gui/, and no limits.json is saved. */
function expectNoGuiFiles(root: string, environment: NodeJS.ProcessEnv): void {
  expect(readdirSync(path.join(root, ".luseen/gui"))).toEqual(["layout.json"]);
  expect(readFileSync(path.join(root, ".luseen/gui/layout.json"), "utf8")).toBe(OLD_LAYOUT);
  const home = environment["HOME"] ?? "";
  const saved = readdirSync(home, { recursive: true, encoding: "utf8" }).filter(
    (name) => path.basename(name) === "limits.json",
  );
  expect(saved).toEqual([]);
}

describe("QA: reading the limits", () => {
  const now = new Date("2026-11-13T10:00:00Z");

  it("reads Claude Code 2.1.322's real event and keeps nothing about the account", () => {
    const limits = limitsFromEvent(REAL_EVENT, now);
    expect(limits).toEqual({
      version: 1,
      readAt: now.toISOString(),
      status: "allowed",
      resetsAt: RESETS_ISO,
      session: { used: 0.01, resetsAt: RESETS_ISO, status: "allowed" },
      week: { used: 0.32, resetsAt: new Date(1794927600 * 1000).toISOString(), status: "allowed" },
    });
    expect(JSON.stringify(limits)).not.toMatch(/overage|session_id|uuid|org_level/);
    expect(isLimitReached(limits as PlanLimits)).toBe(false);
  });

  it("treats allowed_warning as allowed and rejected as reached; partial and odd windows are lenient", () => {
    const of = (info: object) => limitsFromEvent({ type: "rate_limit_event", rate_limit_info: info }, now);
    expect(isLimitReached(of({ status: "allowed_warning" }) as PlanLimits)).toBe(false);
    expect(isLimitReached(of({ status: "rejected" }) as PlanLimits)).toBe(true);
    const weekOnly = of({ status: "allowed", unifiedWindows: { seven_day: { utilization: 0.5 } } });
    expect(weekOnly?.session).toBeNull();
    expect(weekOnly?.week).toEqual({ used: 0.5, resetsAt: null, status: "allowed" });
    const odd = of({
      status: "allowed",
      unifiedWindows: { five_hour: { utilization: 1.7 }, seven_day: { utilization: -1 } },
    });
    expect(odd?.session?.used).toBe(1);
    expect(odd?.week?.used).toBe(0);
    expect(of({ status: "allowed", unifiedWindows: { five_hour: { utilization: "x" } } })).toBeUndefined();
    expect(limitsFromEvent({ type: "result" }, now)).toBeUndefined();
    expect(limitsFromEvent(null, now)).toBeUndefined();
  });
});

function git(root: string, ...args: string[]): string {
  const result = spawnSync("git", args, { cwd: root, encoding: "utf8" });
  if (result.status !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr}`);
  return result.stdout.trim();
}

function repository(): string {
  const root = makeTempFolder();
  writeProject(root, {
    "README.md": "# App\n",
    ".luseen/sdd/README.md": "# Specs\n",
    ...Object.fromEntries(AUTO_REQUIRED_SKILLS.map((skill) => [`.claude/skills/${skill}/SKILL.md`, `# ${skill}\n`])),
  });
  git(root, "init", "-q", "-b", "main");
  git(root, "config", "user.email", "dev@example.com");
  git(root, "config", "user.name", "Dev");
  git(root, "add", "-A");
  git(root, "commit", "-q", "-m", "start");
  return root;
}

function roadmap(root: string, keys: string[]) {
  const store = openTaskStore(path.join(root, ".luseen"), "create");
  if (store === undefined) throw new Error("No store");
  store.savePlan({
    roadmap: { title: "Launch", goal: "Ship" },
    milestones: [
      {
        title: "M1",
        goal: "Start",
        tasks: keys.map((key) => ({ key, title: `Task ${key}`, description: "", spec: null, dependsOn: [] })),
      },
    ],
  });
  store.close();
}

function happyRules(taskIds: readonly number[], overrides: FakeClaudeRule[] = []): FakeClaudeRule[] {
  return [
    ...overrides,
    ...taskIds.flatMap((id): FakeClaudeRule[] => [
      {
        match: `developer agent.*Task #${id}:.*## Stage: spec`,
        times: 0,
        write: { [`.luseen/sdd/specs/t${id}.md`]: `# t${id}\n` },
      },
      {
        match: `developer agent.*Task #${id}:.*## Stage: (implement|fix)`,
        times: 0,
        write: { [`src/t${id}.txt`]: `task ${id}\n` },
      },
    ]),
    { match: "QA agent", times: 0, output: { result: "pass", failures: [], summary: "ok" } },
    { match: "reviewing a spec change", times: 0, output: { verdict: "approve", feedback: "" } },
    {
      match: "reviewing finished work",
      times: 0,
      output: { verdict: "approve", feedback: "", requirementIds: ["FR-CORE-001"] },
    },
  ];
}

async function auto(root: string, harness: ReturnType<typeof agentHarness>, options: Partial<AutoOptions> = {}) {
  return runAutoCommand(
    { dir: root, roadmap: 1, developers: 1, timeoutMinutes: 30, yes: true, model: "haiku", effort: "low", ...options },
    harness.context,
  );
}

function runState(root: string): RunState {
  const folder = path.join(root, ".luseen/auto");
  const [runId] = readdirSync(folder).filter((name) => name !== ".lock");
  return JSON.parse(readFileSync(path.join(folder, runId ?? "", "run.json"), "utf8")) as RunState;
}
function report(root: string): string {
  const folder = path.join(root, ".luseen/auto");
  const [runId] = readdirSync(folder).filter((name) => name !== ".lock");
  return readFileSync(path.join(folder, runId ?? "", "report.md"), "utf8");
}

describe("QA: a plain HTTP 429 isn't a usage limit", () => {
  it("FR-AUTO-025, FR-AUTO-023: a 429 with an allowed rate_limit_event is run again without counting a round, and the run completes", async () => {
    const root = repository();
    roadmap(root, ["a"]);
    const throttled: FakeClaudeRule = {
      match: "reviewing a spec change",
      times: 1,
      events: [REAL_EVENT],
      exitCode: 1,
      apiErrorStatus: 429,
      message: "API Error: 429 rate_limit_error",
    };
    const harness = agentHarness({ rules: happyRules([1], [throttled]) });
    expect(await auto(root, harness)).toBe(0);
    const state = runState(root);
    expect(state.outcome).toBe("completed");
    expect(state.limitResetsAt).toBeNull();
    expect(state.tasks[0]?.status).toBe("done");
    expect(state.tasks[0]?.rounds.specReviews).toBe(1);
    expect(harness.calls().filter((call) => call.prompt.includes("reviewing a spec change"))).toHaveLength(2);
  });

  it("FR-AUTO-025: a 429 ending with Claude Code's bare 'hit your limit' message is a usage limit", async () => {
    const root = repository();
    roadmap(root, ["a"]);
    const limit: FakeClaudeRule = {
      match: "developer agent",
      times: 1,
      exitCode: 1,
      apiErrorStatus: 429,
      message: "You've hit your limit · resets 4am",
    };
    const harness = agentHarness({ rules: happyRules([1], [limit]) });
    expect(await auto(root, harness)).toBe(1);
    const state = runState(root);
    expect(state.outcome).toBe("limit-reached");
    expect(state.tasks[0]?.status).toBe("open");
    expect(harness.calls()).toHaveLength(1);
  });
});

describe("QA: auto at a plan usage limit", () => {
  it("the call that hit the limit isn't a rejected round: the task isn't blocked or retried, and --json shows the reset and no cost", async () => {
    const root = repository();
    roadmap(root, ["a", "b"]);
    const limit: FakeClaudeRule = {
      match: "reviewing a spec change",
      times: 1,
      events: [rejectedEvent],
      exitCode: 1,
      message: "You've hit your session limit · resets 4am",
    };
    const harness = agentHarness({ rules: happyRules([1, 2], [limit]) });
    expect(await auto(root, harness, { json: true })).toBe(1);
    const state = runState(root);
    expect(state.outcome).toBe("limit-reached");
    expect(state.limitResetsAt).toBe(RESETS_ISO);
    expect(state.tasks.map((task) => task.status)).toEqual(["open", "open"]);
    expect(state.tasks[0]?.reason).toContain("usage limit");
    expect(state).toMatchObject({ developers: 1, model: "haiku", effort: "low", timeoutMinutes: 30 });
    expect(state).not.toHaveProperty("budgetUsd");
    expect(harness.calls().filter((call) => call.prompt.includes("reviewing a spec change"))).toHaveLength(1);
    const json = JSON.parse(harness.output.out) as Record<string, unknown>;
    expect(json).toMatchObject({ outcome: "limit-reached", limitResetsAt: RESETS_ISO });
    expect(JSON.stringify(json)).not.toMatch(/cost|budget|\$/i);
    expect(report(root)).not.toMatch(/\$|cost|budget/i);
  });

  it("only Claude's usage-limit message (no event): limit-reached, with the reset 'later'", async () => {
    const root = repository();
    roadmap(root, ["a"]);
    const limit: FakeClaudeRule = {
      match: "developer agent",
      times: 1,
      exitCode: 1,
      message: "You've hit your weekly limit · resets Nov 20",
    };
    const harness = agentHarness({ rules: happyRules([1], [limit]) });
    expect(await auto(root, harness)).toBe(1);
    const state = runState(root);
    expect(state.outcome).toBe("limit-reached");
    expect(state.limitResetsAt).toBeNull();
    expect(state.tasks[0]?.status).toBe("open");
    expect(harness.calls()).toHaveLength(1);
    expect(report(root)).toContain("resets later");
  });

  it("with 2 developers, the other agent finishes, nothing new starts, and its task goes back to open", async () => {
    const root = repository();
    roadmap(root, ["a", "b"]);
    const slow: FakeClaudeRule = {
      match: "developer agent.*Task #1:.*## Stage: spec",
      times: 1,
      delayMs: 1500,
      write: { ".luseen/sdd/specs/t1.md": "# t1\n" },
    };
    const limit: FakeClaudeRule = {
      match: "developer agent.*Task #2:",
      times: 1,
      events: [rejectedEvent],
      exitCode: 1,
      message: "You've hit your session limit · resets 4am",
    };
    const harness = agentHarness({ rules: happyRules([1, 2], [slow, limit]) });
    expect(await auto(root, harness, { developers: 2 })).toBe(1);
    const state = runState(root);
    expect(state.outcome).toBe("limit-reached");
    expect(state.tasks.map((task) => task.status)).toEqual(["open", "open"]);
    expect(harness.calls()).toHaveLength(2);
    const store = openTaskStore(path.join(root, ".luseen"), "create");
    expect(store?.listTasks(true).map((task) => task.status)).toEqual(["open", "open"]);
    store?.close();
  });

  it("FR-AUTO-025, TC-GUI-200: a rate_limit_event that isn't allowed stops new agents even if that call itself succeeded", async () => {
    const root = repository();
    roadmap(root, ["a"]);
    writeProject(root, { ".luseen/gui/layout.json": OLD_LAYOUT });
    const limit: FakeClaudeRule = {
      match: "developer agent.*## Stage: spec",
      times: 1,
      events: [rejectedEvent],
      write: { ".luseen/sdd/specs/t1.md": "# t1\n" },
    };
    const harness = agentHarness({ rules: happyRules([1], [limit]) });
    const code = await auto(root, harness);
    expect({ code, outcome: runState(root).outcome, calls: harness.calls().length }).toEqual({
      code: 1,
      outcome: "limit-reached",
      calls: 1,
    });
    const state = runState(root);
    expect(state.limitResetsAt).toBe(RESETS_ISO);
    expect(state.tasks.map((task) => task.status)).toEqual(["open"]);
    expect(state.tasks[0]?.rounds).toEqual({ specReviews: 1, qaRuns: 0, implementationReviews: 0 });
    const store = openTaskStore(path.join(root, ".luseen"), "create");
    expect(store?.listTasks(true).map((task) => task.status)).toEqual(["open"]);
    store?.close();
    expectNoGuiFiles(root, harness.environment);
  });

  it("FR-AUTO-025: the last call succeeds while reporting a rejected limit, with every task done: completed, exit 0, no continue advice", async () => {
    const root = repository();
    roadmap(root, ["a"]);
    const lastCall: FakeClaudeRule = {
      match: "reviewing finished work",
      times: 1,
      events: [rejectedEvent],
      output: { verdict: "approve", feedback: "", requirementIds: ["FR-CORE-001"] },
    };
    const harness = agentHarness({ rules: happyRules([1], [lastCall]) });
    expect(await auto(root, harness, { json: true })).toBe(0);
    const state = runState(root);
    expect(state.outcome).toBe("completed");
    expect(state.tasks.map((task) => task.status)).toEqual(["done"]);
    expect(harness.calls().filter((call) => call.prompt.includes("reviewing finished work"))).toHaveLength(1);
    const json = JSON.parse(harness.output.out) as Record<string, unknown>;
    expect(json.outcome).toBe("completed");
    expect(json).not.toHaveProperty("limitResetsAt");
    expect(report(root)).toContain("- Outcome: completed");
    expect(report(root)).not.toMatch(/continue|usage limit/i);
    const store = openTaskStore(path.join(root, ".luseen"), "create");
    expect(store?.listTasks(true).map((task) => task.status)).toEqual(["done"]);
    store?.close();
  });

  it("FR-AUTO-025: a rejected limit on the last call of one task with another task left: limit-reached, the other stays open", async () => {
    const root = repository();
    roadmap(root, ["a", "b"]);
    const lastCall: FakeClaudeRule = {
      match: "reviewing finished work",
      times: 1,
      events: [rejectedEvent],
      output: { verdict: "approve", feedback: "", requirementIds: ["FR-CORE-001"] },
    };
    const harness = agentHarness({ rules: happyRules([1, 2], [lastCall]) });
    expect(await auto(root, harness)).toBe(1);
    const state = runState(root);
    expect(state.outcome).toBe("limit-reached");
    expect(state.tasks.map((task) => task.status)).toEqual(["done", "open"]);
    expect(harness.calls().some((call) => call.prompt.includes("Task #2:"))).toBe(false);
    expect(report(root)).toContain("continue the run then");
  });
});

describe("QA: plan at a plan usage limit", () => {
  function project(): string {
    const root = makeTempFolder();
    writeProject(root, { ".luseen/sdd/overview.md": "# Overview\n", ".luseen/sdd/README.md": "# Specs\n" });
    roadmap(root, ["x"]);
    return root;
  }

  it("FR-PLAN-015, TC-GUI-200: names the reset time from the rate_limit_event even when Claude's message doesn't", async () => {
    process.stdin.isTTY = true;
    const root = project();
    writeProject(root, { ".luseen/gui/layout.json": OLD_LAYOUT });
    const harness = agentHarness({
      rules: [
        { message: "Who pays?", events: [REAL_EVENT] },
        { events: [rejectedEvent], exitCode: 1, message: "API Error: 429 rate_limit_error" },
      ],
    });
    selectMock.mockResolvedValueOnce("new");
    inputMock.mockResolvedValueOnce("A shop").mockResolvedValueOnce("Shoppers");
    const error = await runPlanCommand(
      { dir: root, timeoutMinutes: 30, model: "haiku", effort: "low" },
      harness.context,
    ).catch((caught: unknown) => caught);
    expect(exitCodeFor(error)).toBe(4);
    expect((error as Error).message).toMatch(
      new RegExp(
        `^The PM stopped: Claude's usage limit is reached\\. It resets ${RESETS_ISO.replaceAll(".", "\\.")}\\. Nothing was saved to the roadmap\\. Continue later with: luseen plan --resume plan-1 {2}or {2}claude --resume [0-9a-f-]{36}$`,
      ),
    );
    expectNoGuiFiles(root, harness.environment);
  });
});
