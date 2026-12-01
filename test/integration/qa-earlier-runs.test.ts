/** QA: bringing in earlier runs (automated-mode FR-AUTO-017, FR-AUTO-053, FR-AUTO-054), on real Git repositories. */
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createRunLister } from "../../src/adapters/storage/run-store.js";
import { openTaskStore } from "../../src/adapters/storage/task-store.js";
import { runAutoCommand, type AutoOptions } from "../../src/cli/auto-command.js";
import type { RunState } from "../../src/core/automation.js";
import { AUTO_AGENT_DENIED_TOOLS, AUTO_REQUIRED_SKILLS } from "../../src/core/constants/agents.js";
import { agentHarness, makeTempFolder, writeProject, type FakeClaudeRule } from "../support/helpers.js";

vi.mock("@clack/prompts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@clack/prompts")>()),
  confirm: vi.fn(),
  select: vi.fn(),
  multiselect: vi.fn(),
  text: vi.fn(),
}));

const isTty = process.stdin.isTTY;
beforeEach(() => {
  process.stdin.isTTY = false;
});
afterEach(() => {
  process.stdin.isTTY = isTty;
  vi.resetAllMocks();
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
    "src/shared.txt": "base\n",
    ".luseen/sdd/README.md": "# Specs\n",
    ...Object.fromEntries(AUTO_REQUIRED_SKILLS.map((skill) => [`.claude/skills/${skill}/SKILL.md`, `# ${skill}\n`])),
  });
  writeFileSync(path.join(root, "logo.bin"), Buffer.from([0, 1, 2, 3, 0, 255]));
  git(root, "init", "-q", "-b", "main");
  git(root, "config", "user.email", "dev@example.com");
  git(root, "config", "user.name", "Dev");
  git(root, "add", "-A");
  git(root, "commit", "-q", "-m", "start");
  return root;
}

const planned = (key: string, dependsOn: (string | number)[] = []) => ({
  key,
  title: `Task ${key}`,
  description: "",
  spec: null,
  dependsOn,
});

function roadmap(root: string, ...tasks: ReturnType<typeof planned>[]): void {
  const store = openTaskStore(path.join(root, ".luseen"), "create");
  if (store === undefined) throw new Error("No store");
  store.savePlan({ roadmap: { title: "Launch", goal: "Ship" }, milestones: [{ title: "M1", goal: "", tasks }] });
  store.close();
}

function markDone(root: string, ...ids: number[]): void {
  const store = openTaskStore(path.join(root, ".luseen"), "create");
  if (store === undefined) throw new Error("No store");
  for (const id of ids) store.setStatus(id, "done");
  store.close();
}

/** An earlier run's branch from `base`, with `bringIn` runs merged first, then one task's change merged. */
function earlierRun(
  root: string,
  runId: string,
  taskId: number,
  change: (root: string) => void,
  bringIn: readonly string[] = [],
): string {
  const runBranch = `luseen/auto/${runId}/run`;
  git(root, "checkout", "-q", "-b", runBranch, "main");
  for (const branch of bringIn) git(root, "merge", "-q", "--no-ff", "-m", `Bring in ${branch}`, branch);
  git(root, "checkout", "-q", "-b", `luseen/auto/${runId}/task-${taskId}`);
  change(root);
  git(root, "add", "-A", "--", ".", ":!.luseen");
  git(root, "commit", "-q", "-m", `#${taskId} Task`);
  git(root, "checkout", "-q", runBranch);
  git(root, "merge", "-q", "--no-ff", "-m", `Merge task #${taskId}: Task`, `luseen/auto/${runId}/task-${taskId}`);
  git(root, "checkout", "-q", "main");
  return runBranch;
}

const writes =
  (files: Record<string, string>) =>
  (root: string): void => {
    writeProject(root, files);
  };

function happyRules(taskIds: readonly number[], overrides: FakeClaudeRule[] = []): FakeClaudeRule[] {
  return [
    ...overrides,
    ...taskIds.flatMap((id): FakeClaudeRule[] => [
      { match: `developer agent.*Task #${id}:.*## Stage: spec`, times: 0, write: { [`.luseen/sdd/t${id}.md`]: "x\n" } },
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

function stateOf(root: string): RunState {
  const folder = path.join(root, ".luseen/auto");
  const [runId] = readdirSync(folder).filter((name) => name !== ".lock");
  return JSON.parse(readFileSync(path.join(folder, runId ?? "", "run.json"), "utf8")) as RunState;
}

const INTEGRATION = "bringing the work of an earlier automated run";

describe("QA: earlier runs brought in before tasks start", () => {
  it("FR-AUTO-053: a later run that already brought in an earlier one merges cleanly after it", async () => {
    const root = repository();
    roadmap(root, planned("a"), planned("b"), planned("c", ["a", "b"]));
    markDone(root, 1, 2);
    const first = earlierRun(root, "20261101-100000", 1, writes({ "src/one.txt": "one\n" }));
    earlierRun(root, "20261102-100000", 2, writes({ "src/two.txt": "two\n" }), [first]);
    const harness = agentHarness({ rules: happyRules([3]) });
    expect(await auto(root, harness)).toBe(0);
    const state = stateOf(root);
    expect(state.earlierRuns?.map((run) => [run.runId, run.result])).toEqual([
      ["20261101-100000", "merged"],
      ["20261102-100000", "merged"],
    ]);
    expect(harness.calls().some((call) => call.prompt.includes(INTEGRATION))).toBe(false);
    expect(git(root, "show", `${state.runBranch}:src/one.txt`)).toBe("one");
    expect(git(root, "show", `${state.runBranch}:src/two.txt`)).toBe("two");
    expect(state.tasks.find((run) => run.taskId === 3)?.status).toBe("done");
  });

  it("FR-AUTO-058: a run whose own tasks all failed, but which brought in an earlier run, brings that run in with it", async () => {
    const root = repository();
    roadmap(root, planned("a"), planned("b"));
    markDone(root, 1);
    const first = earlierRun(root, "20261101-100000", 1, writes({ "src/one.txt": "one\n" }));
    // A run that brought in the first run, and whose own task never merged.
    git(root, "checkout", "-q", "-b", "luseen/auto/20261102-100000/run", "main");
    git(root, "merge", "-q", "--no-ff", "-m", "Bring in run 20261101-100000: tasks #1", first);
    git(root, "checkout", "-q", "main");
    const harness = agentHarness({ rules: happyRules([2]) });
    expect(await auto(root, harness)).toBe(0);
    expect(stateOf(root).earlierRuns?.map((run) => [run.runId, run.taskIds, run.carries])).toEqual([
      ["20261102-100000", [1], ["20261101-100000"]],
    ]);
  });

  it("TC-AUTO-103: a run that already integrated two conflicting runs is brought in alone, cleanly, with no agent", async () => {
    const root = repository();
    roadmap(root, planned("a"), planned("b"), planned("c", ["a", "b"]));
    markDone(root, 1, 2);
    const first = earlierRun(root, "20261101-100000", 1, writes({ "src/shared.txt": "one\n" }));
    const second = earlierRun(root, "20261102-100000", 2, writes({ "src/shared.txt": "two\n" }));
    // Run C brought in A, then integrated B's conflict, and merged no task of its own.
    git(root, "checkout", "-q", "-b", "luseen/auto/20261103-100000/run", "main");
    git(root, "merge", "-q", "--no-ff", "-m", "Bring in run 20261101-100000: tasks #1", first);
    spawnSync("git", ["merge", "-q", "--no-ff", "--no-commit", second], { cwd: root });
    writeFileSync(path.join(root, "src/shared.txt"), "one\ntwo\n");
    git(root, "add", "src/shared.txt");
    git(root, "commit", "-q", "-m", "Bring in run 20261102-100000: tasks #2");
    git(root, "checkout", "-q", "main");
    const harness = agentHarness({ rules: happyRules([3]) });
    expect(await auto(root, harness, { dryRun: true, json: true })).toBe(0);
    const { plan } = JSON.parse(harness.output.out.trim()) as { plan: string };
    expect(plan).toContain(
      "luseen/auto/20261103-100000/run (tasks #1, #2), bringing in runs 20261101-100000, 20261102-100000 with it",
    );
    expect(plan).not.toContain("luseen/auto/20261101-100000/run");
    expect(plan).not.toContain("luseen/auto/20261102-100000/run");
    expect(await auto(root, harness)).toBe(0);
    const state = stateOf(root);
    expect(state.earlierRuns?.map((run) => [run.runId, run.taskIds, run.carries, run.result])).toEqual([
      ["20261103-100000", [1, 2], ["20261101-100000", "20261102-100000"], "merged"],
    ]);
    expect(harness.calls().some((call) => call.prompt.includes(INTEGRATION))).toBe(false);
    expect(git(root, "show", `${state.runBranch}:src/shared.txt`)).toBe("one\ntwo");
    const report = readFileSync(path.join(root, ".luseen/auto", state.runId, "report.md"), "utf8");
    expect(report).toContain("bringing in runs 20261101-100000, 20261102-100000 with it");
  });

  it("FR-AUTO-054: three runs changing the same lines are integrated one after another, and cleaned up", async () => {
    const root = repository();
    roadmap(root, planned("a"), planned("b"), planned("c"), planned("d", ["a", "b", "c"]));
    markDone(root, 1, 2, 3);
    earlierRun(root, "20261101-100000", 1, writes({ "src/shared.txt": "one\n" }));
    earlierRun(root, "20261102-100000", 2, writes({ "src/shared.txt": "two\n" }));
    earlierRun(root, "20261103-100000", 3, writes({ "src/shared.txt": "three\n" }));
    const mainBefore = git(root, "rev-parse", "main");
    const rules = happyRules(
      [4],
      [{ match: `developer agent.*${INTEGRATION}`, times: 0, write: { "src/shared.txt": "all\n" } }],
    );
    const harness = agentHarness({ rules });
    expect(await auto(root, harness)).toBe(0);
    const state = stateOf(root);
    expect(state.earlierRuns?.map((run) => run.result)).toEqual(["merged", "integrated", "integrated"]);
    expect(git(root, "show", `${state.runBranch}:src/shared.txt`)).toBe("all");
    for (const runId of ["20261102-100000", "20261103-100000"]) {
      const integration = `luseen/auto/${state.runId}/integrate-${runId}`;
      expect(git(root, "log", "-1", "--format=%P", integration).split(" ")).toHaveLength(2);
      expect(git(root, "merge-base", "--is-ancestor", integration, state.runBranch)).toBe("");
    }
    expect(git(root, "worktree", "list")).not.toContain("integrate-");
    expect(git(root, "rev-parse", "main")).toBe(mainBefore);
    expect(git(root, "status", "--porcelain", "--untracked-files=no")).toBe("");
  });

  it("FR-AUTO-054: a later run built on a left-out run is left out too, and the roadmap still runs", async () => {
    const root = repository();
    roadmap(root, planned("a"), planned("b"), planned("c"), planned("d"));
    markDone(root, 1, 2, 3);
    earlierRun(root, "20261101-100000", 1, writes({ "src/shared.txt": "one\n" }));
    const second = earlierRun(root, "20261102-100000", 2, writes({ "src/shared.txt": "two\n" }));
    earlierRun(root, "20261103-100000", 3, writes({ "src/three.txt": "three\n" }), [second]);
    const rules = happyRules([4], [{ match: INTEGRATION, times: 0 }]);
    const harness = agentHarness({ rules });
    expect(await auto(root, harness)).toBe(0);
    const state = stateOf(root);
    expect(state.earlierRuns?.map((run) => run.result)).toEqual(["merged", "left-out", "left-out"]);
    expect(state.tasks.find((run) => run.taskId === 4)?.status).toBe("done");
    expect(state.outcome).toBe("completed");
    expect(git(root, "worktree", "list")).not.toContain("integrate-");
  });

  it("FR-AUTO-054: a file deleted by one run and changed by another is given to the developer to resolve", async () => {
    const root = repository();
    roadmap(root, planned("a"), planned("b"), planned("c"));
    markDone(root, 1, 2);
    earlierRun(root, "20261101-100000", 1, (folder) => {
      git(folder, "rm", "-q", "src/shared.txt");
    });
    earlierRun(root, "20261102-100000", 2, writes({ "src/shared.txt": "two\n" }));
    const rules = happyRules([3], [{ match: `developer agent.*${INTEGRATION}`, times: 0 }]);
    const harness = agentHarness({ rules });
    expect(await auto(root, harness)).toBe(0);
    const developer = harness.calls().find((call) => call.prompt.includes(INTEGRATION));
    expect(developer?.prompt).toContain("- src/shared.txt");
    // QA run 3 (DEF-3): a developer that changed nothing didn't resolve it, so the run is left out.
    expect(stateOf(root).earlierRuns?.[1]?.result).toBe("left-out");
    expect(git(root, "worktree", "list")).not.toContain("integrate-");
  });

  it("FR-AUTO-054: a binary file both runs changed is given to the developer, and isn't committed unresolved", async () => {
    const root = repository();
    roadmap(root, planned("a"), planned("b"), planned("c"));
    markDone(root, 1, 2);
    earlierRun(root, "20261101-100000", 1, (folder) => {
      writeFileSync(path.join(folder, "logo.bin"), Buffer.from([0, 9, 9, 9, 0, 1]));
    });
    earlierRun(root, "20261102-100000", 2, (folder) => {
      writeFileSync(path.join(folder, "logo.bin"), Buffer.from([0, 7, 7, 7, 0, 2]));
    });
    // The developer does nothing at all.
    const rules = happyRules([3], [{ match: `developer agent.*${INTEGRATION}`, times: 0 }]);
    const harness = agentHarness({ rules });
    expect(await auto(root, harness)).toBe(0);
    const state = stateOf(root);
    const developer = harness.calls().find((call) => call.prompt.includes(INTEGRATION));
    expect(developer?.prompt).toContain("- logo.bin");
    // A developer that changed nothing can't have kept both runs' binary work (QA DEF-4).
    expect(state.earlierRuns?.[1]?.result).toBe("left-out");
  });

  it("TC-AUTO-091: the integration developer's worktree has the conflict markers", async () => {
    const root = repository();
    roadmap(root, planned("a"), planned("b"), planned("c"));
    markDone(root, 1, 2);
    earlierRun(root, "20261101-100000", 1, writes({ "src/shared.txt": "one\n" }));
    earlierRun(root, "20261102-100000", 2, writes({ "src/shared.txt": "two\n" }));
    const rules = happyRules(
      [3],
      [
        {
          match: `developer agent.*${INTEGRATION}`,
          times: 1,
          // The fake writes files before it runs commands, so the command checks the markers and resolves them.
          commands: [
            "grep -q '^<<<<<<<' src/shared.txt && grep -q '^>>>>>>>' src/shared.txt && printf 'one\\ntwo\\n' > src/shared.txt",
          ],
        },
      ],
    );
    const harness = agentHarness({ rules });
    expect(await auto(root, harness)).toBe(0);
    const ran = readFileSync(`${harness.recordFile}.commands.jsonl`, "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as { code: number });
    expect(ran.map((item) => item.code)).toEqual([0]);
    expect(stateOf(root).earlierRuns?.map((run) => run.result)).toEqual(["merged", "integrated"]);
  });

  it("QA run 3: the integration step's agent sessions (task 0) are read by the GUI's run listing", async () => {
    const root = repository();
    roadmap(root, planned("a"), planned("b"), planned("c"));
    markDone(root, 1, 2);
    earlierRun(root, "20261101-100000", 1, writes({ "src/shared.txt": "one\n" }));
    earlierRun(root, "20261102-100000", 2, writes({ "src/shared.txt": "two\n" }));
    const rules = happyRules(
      [3],
      [{ match: `developer agent.*${INTEGRATION}`, times: 1, write: { "src/shared.txt": "one\ntwo\n" } }],
    );
    expect(await auto(root, agentHarness({ rules }))).toBe(0);
    const listing = await createRunLister(root)();
    expect(listing.problems).toEqual([]);
    const [run] = listing.runs;
    const integration = run?.sessions.filter((session) => session.taskId === 0) ?? [];
    expect(integration.map((session) => session.role).sort()).toEqual(["developer", "qa"]);
    expect(run?.sessions.some((session) => session.taskId === 3)).toBe(true);
  });

  it("TC-AUTO-092: the report gives the reason an earlier run was left out", async () => {
    const root = repository();
    roadmap(root, planned("a"), planned("b"), planned("c"));
    markDone(root, 1, 2);
    earlierRun(root, "20261101-100000", 1, writes({ "src/shared.txt": "one\n" }));
    earlierRun(root, "20261102-100000", 2, writes({ "src/shared.txt": "two\n" }));
    const harness = agentHarness({ rules: happyRules([3], [{ match: INTEGRATION, times: 0 }]) });
    expect(await auto(root, harness)).toBe(0);
    const state = stateOf(root);
    const report = readFileSync(path.join(root, ".luseen/auto", state.runId, "report.md"), "utf8");
    expect(report).toMatch(/luseen\/auto\/20261102-100000\/run.*left-out.*src\/shared\.txt/);
    // Three attempts, each with its own developer call.
    expect(harness.calls().filter((call) => /developer agent[\s\S]*bringing the work/.test(call.prompt))).toHaveLength(
      3,
    );
  });

  it("FR-AUTO-054: a usage limit during integration starts no task and leaves the run sane", async () => {
    const root = repository();
    roadmap(root, planned("a"), planned("b"), planned("c"));
    markDone(root, 1, 2);
    earlierRun(root, "20261101-100000", 1, writes({ "src/shared.txt": "one\n" }));
    earlierRun(root, "20261102-100000", 2, writes({ "src/shared.txt": "two\n" }));
    const limit: FakeClaudeRule = {
      match: `developer agent.*${INTEGRATION}`,
      times: 0,
      exitCode: 1,
      message: "You've hit your session limit · resets 4am",
    };
    const harness = agentHarness({ rules: happyRules([3], [limit]) });
    expect(await auto(root, harness)).toBe(1);
    const state = stateOf(root);
    expect(state.outcome).toBe("limit-reached");
    expect(harness.calls().filter((call) => /Task #3:/.test(call.prompt))).toEqual([]);
    expect(state.tasks.find((run) => run.taskId === 3)?.status).toBe("open");
    expect(state.earlierRuns?.map((run) => run.result)).toEqual(["merged", "waiting"]);
    expect(git(root, "worktree", "list")).not.toContain("integrate-");
    expect(git(root, "log", "--format=%s", state.runBranch)).not.toContain("Bring in run 20261102-100000");
  });

  it("FR-AUTO-054: a stop during integration starts no task and removes the integration worktree", async () => {
    const root = repository();
    roadmap(root, planned("a"), planned("b"), planned("c"));
    markDone(root, 1, 2);
    earlierRun(root, "20261101-100000", 1, writes({ "src/shared.txt": "one\n" }));
    earlierRun(root, "20261102-100000", 2, writes({ "src/shared.txt": "two\n" }));
    const harness = agentHarness({
      rules: happyRules([3], [{ match: `developer agent.*${INTEGRATION}`, times: 0, hang: true }]),
    });
    const watcher = setInterval(() => {
      if (harness.calls().some((call) => call.prompt.includes(INTEGRATION))) harness.controller.abort();
    }, 20);
    try {
      await auto(root, harness).catch(() => undefined);
    } finally {
      clearInterval(watcher);
    }
    const state = stateOf(root);
    expect(state.outcome).toBe("interrupted");
    expect(harness.calls().filter((call) => /Task #3:/.test(call.prompt))).toEqual([]);
    expect(state.tasks.find((run) => run.taskId === 3)?.status).toBe("open");
    expect(state.earlierRuns?.[1]?.result).toBe("waiting");
    expect(git(root, "worktree", "list")).not.toContain("integrate-");
  });

  it("FR-AUTO-053: with no earlier runs the plan, run.json and report have no earlier runs", async () => {
    const root = repository();
    roadmap(root, planned("a"));
    const harness = agentHarness({ rules: happyRules([1]) });
    expect(await auto(root, harness)).toBe(0);
    const state = stateOf(root);
    expect(state.earlierRuns).toEqual([]);
    expect(harness.output.out + harness.output.err).not.toContain("earlier runs");
    const folder = path.join(root, ".luseen/auto", state.runId);
    expect(readFileSync(path.join(folder, "report.md"), "utf8")).not.toContain("Earlier runs");
    expect(git(root, "log", "--format=%s", state.runBranch)).not.toContain("Bring in");
  });

  it("FR-AUTO-053: the dry-run plan lists the earlier runs it will bring in, and creates nothing", async () => {
    const root = repository();
    roadmap(root, planned("a"), planned("b"));
    markDone(root, 1);
    earlierRun(root, "20261101-100000", 1, writes({ "src/one.txt": "one\n" }));
    const harness = agentHarness({ rules: happyRules([2]) });
    expect(await auto(root, harness, { dryRun: true })).toBe(0);
    expect(harness.output.out).toContain("Brings in the work of earlier runs first:");
    expect(harness.output.out).toContain("luseen/auto/20261101-100000/run (tasks #1)");
    expect(existsSync(path.join(root, ".luseen/auto"))).toBe(false);
    expect(harness.calls()).toEqual([]);
  });
});

/** The fake claude's matcher, as in test/fixtures/fake-claude/claude. */
function isDenied(command: string): boolean {
  const escape = (text: string) => text.replace(/[.+?^${}()|[\]\\]/g, "\\$&");
  const matches = (rule: string, part: string) => {
    const inner = /^Bash\((.*)\)$/.exec(rule)?.[1];
    if (inner === undefined) return false;
    if (inner.endsWith(" *") && part === inner.slice(0, -2)) return true;
    return new RegExp(`^${inner.split("*").map(escape).join(".*")}$`).test(part);
  };
  return command
    .split(/\s*(?:;|&&|\|\||\|)\s*/)
    .some((part) => AUTO_AGENT_DENIED_TOOLS.some((rule) => matches(rule, part.trim())));
}

describe("QA: FR-AUTO-017 git branch", () => {
  it.each([
    "git branch -a",
    "git branch --show-current",
    "git branch -vv",
    "git branch --list",
    "git branch -r",
    "git branch --sort=-committerdate",
    // FR-AUTO-017 (approved 2026-11-23): one name creates a branch, which changes none of the user's work.
    "git branch newbranch",
  ])("allows listing, or creating a branch: %s", (command) => {
    expect(isDenied(command)).toBe(false);
  });

  it.each([
    "git branch -D x",
    "git branch -m a b",
    "git branch -f main HEAD",
    "git branch x -d",
    "git branch --delete x",
    "git branch -u origin/main",
    // Git accepts bundled short options and abbreviated long ones.
    "git branch -vD x",
    "git branch --del x",
    "git branch --mov a b",
    "git branch --forc main HEAD",
    "git branch --set-upstream-to=origin/main",
    "git branch --unset-upstream",
    "git branch --edit-description",
    // QA run 3: a short option takes its value attached, so one argument sets the current branch's upstream.
    "git branch -umain",
    "git branch -vumain",
    // Two arguments are denied, so filters that take a commit are too; agents use git log or git for-each-ref.
    "git branch --contains main",
    "git branch --merged main",
  ])("denies changing branches: %s", (command) => {
    expect(isDenied(command)).toBe(true);
  });
});
