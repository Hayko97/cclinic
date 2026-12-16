/** `luseen auto` in-process, on real Git repositories, with a scripted fake `claude`. */
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { confirm, select } from "@clack/prompts";
import { Command } from "commander";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { notifyUser } from "../../src/adapters/notify/desktop-notifier.js";
import { saveRunAnswer, takeEarlierAnswers, takeRunAnswer } from "../../src/adapters/storage/run-store.js";
import { openTaskStore, tasksDatabaseFile, type TaskStore } from "../../src/adapters/storage/task-store.js";
import { openWorkflowStore } from "../../src/adapters/storage/workflow-store.js";
import { runAutoAnswerCommand, runAutoCommand, type AutoOptions } from "../../src/cli/auto-command.js";
import { runClean } from "../../src/cli/other-commands.js";
import { addTasksCommand } from "../../src/cli/tasks-command.js";
import { agentSessionSchema, type RunState } from "../../src/core/automation.js";
import { AUTO_REQUIRED_SKILLS } from "../../src/core/constants/agents.js";
import { exitCodeFor, UsageError } from "../../src/core/errors.js";
import type { RoadmapPlan } from "../../src/core/tasks.js";
import { beginChange } from "../../src/core/workflow.js";
import { agentHarness, makeTempFolder, writeProject, type FakeClaudeRule } from "../support/helpers.js";

vi.mock("@clack/prompts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@clack/prompts")>()),
  confirm: vi.fn(),
  select: vi.fn(),
  multiselect: vi.fn(),
  text: vi.fn(),
}));
const confirmMock = vi.mocked(confirm);
const selectMock = vi.mocked(select);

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

/** A committed project with documents and the skills agents need. */
function repository(files: Record<string, string> = {}): string {
  const root = makeTempFolder();
  writeProject(root, {
    "README.md": "# App\n",
    "src/shared.txt": "base\n",
    ".luseen/sdd/README.md": "# Specs\n",
    ...Object.fromEntries(AUTO_REQUIRED_SKILLS.map((skill) => [`.claude/skills/${skill}/SKILL.md`, `# ${skill}\n`])),
    ...files,
  });
  git(root, "init", "-q", "-b", "main");
  git(root, "config", "user.email", "dev@example.com");
  git(root, "config", "user.name", "Dev");
  git(root, "add", "-A");
  git(root, "commit", "-q", "-m", "start");
  return root;
}

function openStore(root: string): TaskStore {
  const store = openTaskStore(path.join(root, ".luseen"), "create");
  if (store === undefined) throw new Error("No store");
  return store;
}

const planned = (key: string, dependsOn: (string | number)[] = []) => ({
  key,
  title: `Task ${key}`,
  description: "",
  spec: null,
  dependsOn,
});

function savePlan(root: string, plan: RoadmapPlan) {
  const store = openStore(root);
  const saved = store.savePlan(plan);
  store.close();
  return saved;
}

/** A roadmap with one milestone holding the given tasks. */
function roadmap(root: string, ...tasks: ReturnType<typeof planned>[]) {
  return savePlan(root, {
    roadmap: { title: "Launch", goal: "Ship" },
    milestones: [{ title: "M1", goal: "Start", tasks }],
  });
}

/** FR-AUTO-053: an earlier run's branch with one task merged into it, made from main. */
function earlierRun(root: string, runId: string, taskId: number, files: Record<string, string>, base = "main"): string {
  const runBranch = `luseen/auto/${runId}/run`;
  git(root, "branch", runBranch, base);
  git(root, "checkout", "-q", "-b", `luseen/auto/${runId}/task-${taskId}`, runBranch);
  writeProject(root, files);
  // Only the task's files: the task database stays untracked, as luseen keeps it.
  git(root, "add", "--", ...Object.keys(files));
  git(root, "commit", "-q", "-m", `#${taskId} Task`);
  git(root, "checkout", "-q", runBranch);
  git(root, "merge", "-q", "--no-ff", "-m", `Merge task #${taskId}: Task`, `luseen/auto/${runId}/task-${taskId}`);
  git(root, "checkout", "-q", "main");
  return runBranch;
}

function markDone(root: string, ...ids: number[]) {
  const store = openStore(root);
  for (const id of ids) store.setStatus(id, "done");
  store.close();
}

/** Agents that approve everything. Each task's developer writes its own files. */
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
    {
      dir: root,
      roadmap: 1,
      developers: 2,
      timeoutMinutes: 30,
      yes: true,
      model: "haiku",
      effort: "low",
      ...options,
    },
    harness.context,
  );
}

function runFolderOf(root: string): string {
  const folder = path.join(root, ".luseen/auto");
  const [runId] = readdirSync(folder).filter((name) => name !== ".lock");
  return path.join(folder, runId ?? "");
}

describe("luseen auto on a real repository", () => {
  it("TC-AUTO-001: the whole roadmap runs; done, other-roadmap and unplanned tasks don't; in-progress ones are left alone", async () => {
    const root = repository();
    savePlan(root, {
      roadmap: { title: "Launch", goal: "" },
      milestones: [
        { title: "M1", goal: "", tasks: [planned("a"), planned("b")] },
        { title: "M2", goal: "", tasks: [planned("c"), planned("d"), planned("e")] },
      ],
    });
    savePlan(root, {
      roadmap: { title: "Other", goal: "" },
      milestones: [{ title: "X", goal: "", tasks: [planned("f")] }],
    });
    const store = openStore(root);
    store.setStatus(3, "blocked");
    store.setStatus(4, "done");
    store.setStatus(5, "in-progress");
    store.addTask({ title: "No milestone" });
    store.close();
    // FR-AUTO-057: someone works on task 5 by hand, so the run leaves it alone.
    mkdirSync(path.join(root, ".luseen/workflow"), { recursive: true });
    await openWorkflowStore(root).save(
      beginChange(
        { changeType: "feature", spec: "core", taskId: 5 },
        { key: "task-5", approverMode: "user", now: new Date().toISOString() },
      ),
    );
    const harness = agentHarness({ rules: happyRules([1, 2, 3]) });
    expect(await auto(root, harness)).toBe(0);
    const worked = new Set(harness.calls().map((call) => Number(/Task #(\d+):/.exec(call.prompt)?.[1])));
    expect([...worked].sort()).toEqual([1, 2, 3]);
    const after = openStore(root);
    expect(after.getTask(5)?.status).toBe("in-progress");
    expect(after.getTask(6)?.status).toBe("open");
    expect(after.getTask(7)?.status).toBe("open");
    after.close();
    expect(readFileSync(path.join(runFolderOf(root), "report.md"), "utf8")).toContain("#5 Task e");
  });

  it("TC-AUTO-100: a task left in progress with no workflow change is taken back, runs, and its dependant runs after it", async () => {
    const root = repository();
    roadmap(root, planned("a"), planned("b"), planned("c", ["b"]));
    const store = openStore(root);
    store.setStatus(2, "in-progress");
    store.close();
    const harness = agentHarness({ rules: happyRules([1, 2, 3]) });
    expect(await auto(root, harness, { dryRun: true, json: true, yes: false })).toBe(0);
    const plan = JSON.parse(harness.output.out.trim()) as { plan: string; runnable: number[] };
    expect(plan.plan).toContain("Taken back, in progress but nobody was working on them:\n  #2 Task b");
    expect(plan.runnable).toEqual([1, 2, 3]);
    const before = openStore(root);
    expect(before.getTask(2)?.status).toBe("in-progress");
    before.close();
    expect(await auto(root, harness)).toBe(0);
    const after = openStore(root);
    expect([1, 2, 3].map((id) => after.getTask(id)?.status)).toEqual(["done", "done", "done"]);
    after.close();
    const state = JSON.parse(readFileSync(path.join(runFolderOf(root), "run.json"), "utf8")) as RunState;
    expect(state.takenBack).toEqual([{ taskId: 2, title: "Task b" }]);
    expect(readFileSync(path.join(runFolderOf(root), "report.md"), "utf8")).toContain("## Taken back");
  });

  it("QA FR-AUTO-057: when a workflow change can't be read, every task in progress is left alone, with a notice", async () => {
    const root = repository();
    roadmap(root, planned("a"), planned("b"));
    const store = openStore(root);
    store.setStatus(2, "in-progress");
    store.close();
    mkdirSync(path.join(root, ".luseen/workflow"), { recursive: true });
    writeFileSync(path.join(root, ".luseen/workflow/task-9.json"), "{ not json");
    const harness = agentHarness({ rules: happyRules([1]) });
    expect(await auto(root, harness, { dryRun: true, json: true, yes: false })).toBe(0);
    const plan = JSON.parse(harness.output.out.trim()) as { plan: string; runnable: number[] };
    expect(plan.runnable).toEqual([1]);
    expect(plan.plan).toContain("Left alone, in progress:\n  #2 Task b");
    expect(plan.plan).not.toContain("Taken back");
    expect(harness.output.err).toContain("couldn't read every workflow change");
  });

  it("TC-AUTO-101: a task in progress with an open workflow change is left alone, and so is its dependant", async () => {
    const root = repository();
    roadmap(root, planned("a"), planned("b"), planned("c", ["b"]));
    const store = openStore(root);
    store.setStatus(2, "in-progress");
    store.close();
    mkdirSync(path.join(root, ".luseen/workflow"), { recursive: true });
    await openWorkflowStore(root).save(
      beginChange(
        { changeType: "feature", spec: "core", taskId: 2 },
        { key: "task-2", approverMode: "user", now: new Date().toISOString() },
      ),
    );
    expect(await auto(root, agentHarness({ rules: happyRules([1]) }))).toBe(1);
    const after = openStore(root);
    expect(after.getTask(2)?.status).toBe("in-progress");
    expect(after.getTask(3)?.status).toBe("open");
    after.close();
    const state = JSON.parse(readFileSync(path.join(runFolderOf(root), "run.json"), "utf8")) as RunState;
    expect(state.skippedInProgress).toEqual([{ taskId: 2, title: "Task b" }]);
    expect(state.tasks.find((run) => run.taskId === 3)?.reason).toContain("Blocked by task #2");
  });

  it("TC-AUTO-004, TC-AUTO-016, TC-AUTO-018: branches, worktrees and commits, with untracked files left alone", async () => {
    const root = repository();
    writeFileSync(path.join(root, "notes.txt"), "mine\n");
    roadmap(root, planned("a"), planned("b"));
    const start = git(root, "rev-parse", "main");
    const harness = agentHarness({ rules: happyRules([1, 2]) });
    expect(await auto(root, harness)).toBe(0);
    const runId = path.basename(runFolderOf(root));
    const runBranch = `luseen/auto/${runId}/run`;
    expect(git(root, "merge-base", runBranch, "main")).toBe(start);
    for (const id of [1, 2]) {
      const branch = `luseen/auto/${runId}/task-${id}`;
      expect(git(root, "log", "-1", "--format=%B", branch)).toBe(
        `#${id} Task ${String.fromCharCode(96 + id)}\n\nRequirements: FR-CORE-001`,
      );
      expect(git(root, "show", "--name-only", "--format=", branch)).toContain(`src/t${id}.txt`);
    }
    const merges = git(root, "log", "--merges", "--format=%P", runBranch).split("\n");
    expect(merges).toHaveLength(2);
    for (const parents of merges) expect(parents.split(" ")).toHaveLength(2);
    for (const call of harness.calls()) {
      const id = /Task #(\d+):/.exec(call.prompt)?.[1];
      expect(path.basename(call.cwd)).toBe(`task-${id}`);
      expect(call.cwd).toContain(path.join(".luseen/auto", runId, "worktrees"));
    }
    expect(readFileSync(path.join(root, "notes.txt"), "utf8")).toBe("mine\n");
    expect(git(root, "log", "--all", "--name-only", "--format=")).not.toContain("notes.txt");
  });

  it("TC-AUTO-017: the user's branch, index and status are unchanged, and nothing is pushed", async () => {
    const root = repository();
    const remote = makeTempFolder();
    git(remote, "init", "-q", "--bare");
    git(root, "remote", "add", "origin", remote);
    writeFileSync(path.join(root, "staged.txt"), "staged\n");
    git(root, "add", "staged.txt");
    roadmap(root, planned("a"));
    const before = {
      head: git(root, "rev-parse", "main"),
      branch: git(root, "branch", "--show-current"),
      status: git(root, "status", "--porcelain"),
    };
    expect(await auto(root, agentHarness({ rules: happyRules([1]) }), { yes: true })).toBe(0);
    expect(git(root, "rev-parse", "main")).toBe(before.head);
    expect(git(root, "branch", "--show-current")).toBe(before.branch);
    expect(git(root, "status", "--porcelain")).toBe(before.status);
    expect(git(remote, "for-each-ref")).toBe("");
    const branches = git(root, "branch", "--format=%(refname:short)").split("\n");
    expect(branches.filter((branch) => branch !== "main").every((branch) => branch.startsWith("luseen/auto/"))).toBe(
      true,
    );
  });

  it("TC-AUTO-050: a committed tasks.db doesn't stop the next run, and is the only tracked change", async () => {
    const root = repository();
    roadmap(root, planned("a"), planned("b"));
    git(root, "add", "-f", ".luseen/tasks.db");
    git(root, "commit", "-q", "-m", "share the roadmap");
    expect(await auto(root, agentHarness({ rules: happyRules([1]) }), { developers: 1 })).not.toBe(2);
    const store = openStore(root);
    store.setStatus(2, "open");
    store.close();
    expect(await auto(root, agentHarness({ rules: happyRules([2]) }))).toBe(0);
    expect(git(root, "status", "--porcelain", "--untracked-files=no")).toBe("M .luseen/tasks.db");
  });

  it("TC-AUTO-009: a dependent task's branch starts from the run branch with its dependency merged", async () => {
    const root = repository();
    roadmap(root, planned("a"), planned("b", ["a"]));
    expect(await auto(root, agentHarness({ rules: happyRules([1, 2]) }))).toBe(0);
    const runId = path.basename(runFolderOf(root));
    expect(git(root, "show", `luseen/auto/${runId}/task-2:src/t1.txt`)).toBe("task 1");
  });

  it("TC-AUTO-010: a task whose dependency is already done starts at once", async () => {
    const root = repository();
    roadmap(root, planned("a"), planned("b", ["a"]));
    const store = openStore(root);
    store.setStatus(1, "done");
    store.close();
    const harness = agentHarness({ rules: happyRules([2]) });
    expect(await auto(root, harness)).toBe(0);
    expect(harness.calls()[0]?.prompt).toContain("Task #2:");
  });

  it("TC-AUTO-019: a merge conflict fails the attempt and leaves the run branch clean", async () => {
    const root = repository();
    roadmap(root, planned("a"), planned("b"));
    const rules = happyRules(
      [1, 2],
      [1, 2].map((id) => ({
        match: `developer agent.*Task #${id}:.*## Stage: implement`,
        times: 0,
        write: { "src/shared.txt": `from ${id}\n` },
      })),
    );
    expect(await auto(root, agentHarness({ rules }), { maxAttempts: 1 })).toBe(1);
    const state = JSON.parse(readFileSync(path.join(runFolderOf(root), "run.json"), "utf8")) as {
      tasks: { status: string; reason: string | null }[];
    };
    // No diagnosis rule answers, so the conflicting task ends up asking the user (FR-AUTO-048).
    expect(state.tasks.map((item) => item.status).sort()).toEqual(["done", "needs-you"]);
    expect(state.tasks.find((item) => item.status === "needs-you")?.reason).toContain("src/shared.txt");
    const runBranch = `luseen/auto/${path.basename(runFolderOf(root))}/run`;
    expect(git(root, "show", `${runBranch}:src/shared.txt`)).not.toContain("<<<<<<<");
  });

  it("TC-AUTO-020, TC-AUTO-045: worktrees are removed, branches kept, and a blocked task is retried later on a new branch", async () => {
    const root = repository();
    roadmap(root, planned("a"), planned("b"));
    const failingQa: FakeClaudeRule = {
      match: "QA agent.*Task #2:",
      times: 0,
      output: { result: "fail", failures: [{ testCase: "TC-X-1", output: "no" }], summary: "bad" },
    };
    expect(await auto(root, agentHarness({ rules: happyRules([1, 2], [failingQa]) }))).toBe(1);
    expect(git(root, "worktree", "list").split("\n")).toHaveLength(1);
    const firstRun = path.basename(runFolderOf(root));
    const blocked = `luseen/auto/${firstRun}/task-2`;
    expect(git(root, "log", "-1", "--format=%s", blocked)).toContain("WIP");
    const oldTip = git(root, "rev-parse", blocked);
    const store = openStore(root);
    expect(store.getTask(2)?.status).toBe("blocked");
    store.close();
    const harness = agentHarness({ rules: happyRules([2]) });
    expect(await auto(root, harness)).toBe(0);
    const runs = readdirSync(path.join(root, ".luseen/auto")).filter((name) => name !== ".lock" && name !== firstRun);
    expect(git(root, "rev-parse", "--verify", `luseen/auto/${runs[0]}/task-2`)).not.toBe("");
    expect(git(root, "rev-parse", blocked)).toBe(oldTip);
  });

  it("TC-AUTO-022: developers and QA can run any command in their worktree; the PM only reads; none can change Git", async () => {
    const root = repository();
    roadmap(root, planned("a"));
    const harness = agentHarness({ rules: happyRules([1]) });
    await auto(root, harness);
    const between = (args: readonly string[], from: string, to: string) =>
      args.slice(args.indexOf(from) + 1, args.indexOf(to));
    for (const call of harness.calls()) {
      const isPm = call.prompt.includes("You are the PM agent");
      const tools = between(call.args, "--tools", "--allowedTools");
      const allowed = between(call.args, "--allowedTools", "--disallowedTools");
      const denied = between(call.args, "--disallowedTools", "--permission-mode");
      expect(denied).toEqual(expect.arrayContaining(["Bash(git commit *)", "Bash(sudo *)", "Read(**/.env)"]));
      expect(denied).not.toContain("Bash(git *)");
      if (isPm) {
        expect(tools).toEqual(["Read", "Glob", "Grep"]);
      } else {
        expect(tools).toEqual(expect.arrayContaining(["Write", "Edit", "Bash"]));
        expect(allowed).toEqual(expect.arrayContaining(["Write(./**)", "Edit(./**)", "Bash"]));
      }
      expect(call.args).toContain("--safe-mode");
    }
  });

  it("TC-AUTO-076: QA can chain, prefix and pipe commands, remove files and read Git, but can't commit or read .env", async () => {
    const root = repository({
      "package.json": '{ "name": "app" }\n',
      "tmp.txt": "scratch\n",
      ".env.example": "API_URL=\n",
      ".env.sample": "API_URL=\n",
    });
    roadmap(root, planned("a"));
    // QA run 5: ordinary commands that name no secret file, and read-only Git, stay allowed.
    const ordinary = [
      "grep -rn credentials . || true",
      "cat .env.sample",
      "git status --short",
      "git log --oneline -1",
      "git show --stat HEAD",
      // Code review run 2: a property named like a secret file isn't one.
      "grep -rn process.env . || true",
      'grep -rn "process.env" . || true',
      "echo '{}' | jq '.key' || true",
      // TC-AUTO-094: listing branches is read-only.
      "git branch -a",
      "git branch --show-current",
    ];
    const commands = [
      "cat package.json; SITE_URL=x npm run build 2>&1 | tail -5",
      "rm tmp.txt",
      "git diff HEAD --stat",
      // QA run 1 (DEF-1): a template isn't a secret, and a secret file is denied by any path.
      "cat .env.example",
      ...ordinary,
      "git commit -m x",
      "git branch -D main",
      "git update-ref refs/heads/main HEAD",
      "git --git-dir=../../.git commit -m x",
      "git pull",
      "cat .env",
      "cat ./.env",
      "cat src/../.env.local",
      'cat ".env"',
      "cat '.env.production'",
      "cat .env>copy.txt",
      // QA run 4 (DEF-3, DEF-4): other .env files, secret files and Git's short global options.
      "cat .env.dev",
      "cat certs/server.pem",
      "cat ~/.ssh/id_rsa",
      "git -P commit -m x",
      "git bisect start",
    ];
    const qa: FakeClaudeRule = {
      match: "QA agent",
      times: 1,
      commands,
      output: { result: "pass", failures: [], summary: "" },
    };
    const harness = agentHarness({ rules: happyRules([1], [qa]) });
    writeFileSync(path.join(harness.bin, "npm"), "#!/bin/sh\necho built\n");
    chmodSync(path.join(harness.bin, "npm"), 0o755);
    expect(await auto(root, harness)).toBe(0);
    const ran = readFileSync(`${harness.recordFile}.commands.jsonl`, "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as { command: string; code: number; stdout: string });
    expect(ran.map((item) => item.command)).toEqual(commands.slice(0, 4 + ordinary.length));
    expect(ran.every((item) => item.code === 0)).toBe(true);
    expect(ran[0]?.stdout).toContain("built");
    const log = readFileSync(path.join(runFolderOf(root), "logs", "task-1-qa-1.txt"), "utf8");
    expect(log).toContain("Bash: git commit -m x");
    expect(log).toContain("Bash: git branch -D main");
    expect(log).toContain("Bash: cat .env");
    expect(log).toContain("Bash: git update-ref refs/heads/main HEAD");
    expect(log).toContain("Bash: git --git-dir=../../.git commit -m x");
    expect(log).toContain("Bash: git pull");
    expect(log).toContain("Bash: cat ./.env");
    expect(log).toContain("Bash: cat src/../.env.local");
    expect(log).toContain('Bash: cat ".env"');
    expect(log).toContain("Bash: cat '.env.production'");
    expect(log).toContain("Bash: cat .env>copy.txt");
    for (const command of commands.slice(-5)) expect(log).toContain(`Bash: ${command}`);
    expect(log).not.toContain("Bash: cat .env.example");
    expect(log).not.toContain("Bash: rm tmp.txt");
    for (const command of ordinary) expect(log).not.toContain(`Bash: ${command}`);
    // A denial means QA couldn't do its work, so it ran again without counting a round (FR-AUTO-023).
    const state = JSON.parse(readFileSync(path.join(runFolderOf(root), "run.json"), "utf8")) as RunState;
    expect(state.tasks[0]?.rounds.qaRuns).toBe(1);
  });

  it("TC-AUTO-077: a failed attempt is kept as WIP, diagnosed read-only, and the next attempt starts with the fix", async () => {
    const root = repository();
    roadmap(root, planned("a"), planned("b"));
    const store = openStore(root);
    store.setStatus(2, "done");
    store.close();
    const fix = "start Postgres with docker compose up -d db";
    const rules = happyRules(
      [1],
      [
        {
          match: "QA agent",
          times: 3,
          output: { result: "fail", failures: [], summary: "connection refused on 5432" },
        },
        {
          match: "diagnosis agent",
          times: 1,
          output: {
            cause: "environment",
            evidence: "connection refused on 5432",
            fix,
            question: "",
            isCausedByLuseen: false,
          },
        },
        // Postgres is already set up by task 2, which is done.
        {
          match: "who does the work",
          times: 1,
          output: { existingTaskId: 2, title: "", description: "", spec: null, role: "devops" },
        },
      ],
    );
    const harness = agentHarness({ rules });
    expect(await auto(root, harness)).toBe(0);
    const diagnosis = harness.calls().find((call) => call.prompt.startsWith("You are luseen's diagnosis agent"));
    const between = (args: readonly string[], from: string, to: string) =>
      args.slice(args.indexOf(from) + 1, args.indexOf(to));
    expect(between(diagnosis?.args ?? [], "--tools", "--allowedTools")).toEqual(["Read", "Glob", "Grep"]);
    expect(diagnosis?.prompt).toContain("connection refused on 5432");
    const retried = harness.calls().find((call) => call.cwd.endsWith("task-1-attempt-2"));
    expect(retried?.prompt.indexOf(fix)).toBeLessThan(retried?.prompt.indexOf("## Stage: spec") ?? 0);
    const folder = runFolderOf(root);
    const runId = path.basename(folder);
    expect(git(root, "log", "-1", "--format=%s", `luseen/auto/${runId}/task-1`)).toContain("WIP");
    const state = JSON.parse(readFileSync(path.join(folder, "run.json"), "utf8")) as RunState;
    expect(state.tasks[0]).toMatchObject({
      status: "done",
      attempt: 2,
      branch: `luseen/auto/${runId}/task-1-attempt-2`,
    });
    expect(state.tasks[0]?.attempts[0]?.diagnosis).toMatchObject({ cause: "environment", fix });
    expect(readFileSync(path.join(folder, "logs", "task-1-diagnosis-1.txt"), "utf8")).toContain(fix);
    expect(readFileSync(path.join(folder, "report.md"), "utf8")).toContain(fix);
    const after = openStore(root);
    expect(after.getTask(1)?.dependsOn).toContain(2);
    after.close();
  });

  it("TC-AUTO-084, TC-PLAN-098: the PM adds a DevOps task to the milestone, done first, and the task goes on from it", async () => {
    const root = repository();
    roadmap(root, planned("a"));
    const rules = happyRules(
      [1],
      [
        {
          match: "QA agent.*Task #1:",
          times: 3,
          output: { result: "fail", failures: [], summary: "connection refused on 5432" },
        },
        {
          match: "diagnosis agent",
          times: 1,
          output: {
            cause: "environment",
            evidence: "connection refused on 5432",
            fix: "use the Postgres service",
            question: "",
            isCausedByLuseen: false,
          },
        },
        {
          match: "who does the work",
          times: 1,
          output: {
            existingTaskId: null,
            title: "Run Postgres for development and tests",
            description: "Postgres runs in Docker Compose. Accepted when the tests connect to it.",
            spec: null,
            role: "devops",
          },
        },
        {
          match: "DevOps agent.*Task #2:.*## Stage: spec",
          times: 0,
          write: { ".luseen/sdd/specs/t2.md": "# t2\n" },
        },
        {
          match: "DevOps agent.*Task #2:.*## Stage: implement",
          times: 0,
          // Code review run 1: a .env the DevOps agent writes must never reach a branch or a diff.
          write: { "docker-compose.yml": "services:\n  db:\n    image: postgres\n", ".env": "DB_PASSWORD=secret\n" },
        },
      ],
    );
    const harness = agentHarness({ rules });
    expect(await auto(root, harness)).toBe(0);
    const runId = path.basename(runFolderOf(root));
    const store = openStore(root);
    expect(store.getTask(2)).toMatchObject({
      title: "Run Postgres for development and tests",
      milestoneId: 1,
      status: "done",
      addedBy: "auto-run",
      addedInRun: runId,
      addedForTask: 1,
      role: "devops",
    });
    expect(store.getTask(1)).toMatchObject({ status: "done", dependsOn: [2] });
    store.close();
    const devops = harness
      .calls()
      .filter((call) => /Task #2:/.test(call.prompt) && call.prompt.startsWith("You are the DevOps agent."));
    expect(devops.length).toBeGreaterThan(0);
    expect(devops[0]?.prompt).toContain("local environment");
    expect(git(root, "show", `luseen/auto/${runId}/task-1-attempt-2:docker-compose.yml`)).toContain("postgres");
    for (const branch of [`luseen/auto/${runId}/task-2`, `luseen/auto/${runId}/run`])
      expect(git(root, "ls-tree", "-r", "--name-only", branch).split("\n"), branch).not.toContain(".env");
    expect(harness.calls().some((call) => call.prompt.includes("DB_PASSWORD"))).toBe(false);

    // TC-PLAN-098: the added task is in the roadmap's milestone, marked as added by the run's PM.
    const tasksHarness = agentHarness();
    const program = new Command().exitOverride().enablePositionalOptions();
    addTasksCommand(program, tasksHarness.context);
    await program.parseAsync(["tasks", "roadmap", "show", "1", "--json", "-C", root], { from: "user" });
    const shown = JSON.parse(tasksHarness.output.out) as {
      roadmap: { milestones: { tasks: { id: number; addedBy: string; addedForTask: number | null }[] }[] };
    };
    expect(shown.roadmap.milestones[0]?.tasks).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: 2, addedBy: "auto-run", addedForTask: 1 })]),
    );
    const refused = await program
      .parseAsync(["tasks", "add", "--title", "X", "--milestone", "1", "-C", root], { from: "user" })
      .catch((caught: unknown) => caught);
    expect(exitCodeFor(refused)).toBe(2);
  });

  it("TC-AUTO-083: an answer to a waiting task is saved in the run's folder and taken by the run once", async () => {
    const root = repository();
    roadmap(root, planned("a"), planned("b"));
    const question = "Which Stripe account key should payments use?";
    const rules = happyRules(
      [2],
      [
        { match: "QA agent.*Task #1:", times: 0, output: { result: "fail", failures: [], summary: "no key" } },
        {
          match: "diagnosis agent",
          times: 0,
          output: {
            cause: "needs-user",
            evidence: "STRIPE_KEY is missing",
            fix: "",
            question,
            isCausedByLuseen: false,
          },
        },
        ...happyRules([1]).slice(0, 2),
      ],
    );
    expect(await auto(root, agentHarness({ rules }), { developers: 1, maxAttempts: 1 })).toBe(1);
    const folder = runFolderOf(root);
    const runId = path.basename(folder);
    const state = JSON.parse(readFileSync(path.join(folder, "run.json"), "utf8")) as RunState;
    expect(state).toMatchObject({ outcome: "needs-you" });
    expect(state.tasks.find((item) => item.taskId === 1)).toMatchObject({ status: "needs-you", question });
    expect(readFileSync(path.join(folder, "report.md"), "utf8").split("\n")[2]).toBe("## Needs you");

    await expect(saveRunAnswer(root, runId, 2, "x")).rejects.toThrow(UsageError);
    await expect(saveRunAnswer(root, runId, 1, " ")).rejects.toThrow(UsageError);
    await saveRunAnswer(root, runId, 1, "Use the test key.");
    expect(await takeRunAnswer(folder, 1)).toBe("Use the test key.");
    expect(await takeRunAnswer(folder, 1)).toBeUndefined();

    // FR-AUTO-049: a run that continues it starts the task with the answer given after it ended.
    await saveRunAnswer(root, runId, 1, "Use the test key.");
    const store = openStore(root);
    store.setStatus(2, "open");
    store.close();
    const harness = agentHarness({ rules: happyRules([1, 2]) });
    expect(await auto(root, harness)).toBe(0);
    expect(harness.calls()[0]?.prompt).toContain("Use the test key.");
  });

  it("Code review run 1: Continue takes an answer whatever the last run's outcome, and only for tasks it runs", async () => {
    const root = repository();
    roadmap(root, planned("a"), planned("b"));
    const question = "Which Stripe account key should payments use?";
    const rules = happyRules(
      [2],
      [
        { match: "QA agent.*Task #1:", times: 0, output: { result: "fail", failures: [], summary: "no key" } },
        {
          match: "diagnosis agent",
          times: 0,
          output: {
            cause: "needs-user",
            evidence: "STRIPE_KEY is missing",
            fix: "",
            question,
            isCausedByLuseen: false,
          },
        },
      ],
    );
    expect(await auto(root, agentHarness({ rules }), { developers: 1 })).toBe(1);
    const folder = runFolderOf(root);
    const runId = path.basename(folder);
    // The run was stopped while task 1 waited for the user.
    const state = JSON.parse(readFileSync(path.join(folder, "run.json"), "utf8")) as RunState;
    writeFileSync(path.join(folder, "run.json"), JSON.stringify({ ...state, outcome: "interrupted" }));
    await saveRunAnswer(root, runId, 1, "Use the test key.");

    // A run that doesn't take task 1 leaves its answer for later.
    const store = openStore(root);
    store.setStatus(1, "done");
    store.setStatus(2, "open");
    store.close();
    expect(await auto(root, agentHarness({ rules: happyRules([2]) }))).toBe(0);
    expect(existsSync(path.join(folder, "answers", "task-1.json"))).toBe(true);

    const reopened = openStore(root);
    reopened.setStatus(1, "open");
    reopened.close();
    const harness = agentHarness({ rules: happyRules([1]) });
    expect(await auto(root, harness)).toBe(0);
    expect(harness.calls()[0]?.prompt).toContain("Use the test key.");
  });

  it("TC-AUTO-121: luseen auto answer sends the answer to a running run where the PM answered the task", async () => {
    const root = repository();
    const write = (runId: string, state: Record<string, unknown>) => {
      const folder = path.join(root, ".luseen", "auto", runId);
      mkdirSync(folder, { recursive: true });
      writeFileSync(path.join(folder, "run.json"), JSON.stringify({ runId, ...state }));
      return folder;
    };
    // An older ended run asked too; the newest run with the question waiting takes the answer.
    write("20261101-100000", { finishedAt: "2026-11-01T11:00:00.000Z", tasks: [{ taskId: 2, status: "needs-you" }] });
    const pm = { question: "Which account?", answer: "Use a mock", afterAttempt: 8, by: "pm" };
    const live = write("20261102-100000", {
      finishedAt: null,
      tasks: [{ taskId: 2, status: "running", answers: [pm] }],
    });
    const harness = agentHarness();
    await runAutoAnswerCommand(2, "Use the staging account", { dir: root }, harness.context);
    expect(harness.output.out.trim()).toBe("Sent your answer to task #2 (run 20261102-100000).");
    expect(await takeRunAnswer(live, 2)).toBe("Use the staging account");
    expect(harness.calls()).toEqual([]);
  });

  it("TC-AUTO-122 (review run 1): a question a later run has done since waits no more, and nothing is saved", async () => {
    const root = repository();
    const write = (runId: string, status: string) => {
      const folder = path.join(root, ".luseen", "auto", runId);
      mkdirSync(folder, { recursive: true });
      writeFileSync(
        path.join(folder, "run.json"),
        JSON.stringify({ runId, finishedAt: "2026-11-01T11:00:00.000Z", tasks: [{ taskId: 2, status }] }),
      );
      return folder;
    };
    const asked = write("20261101-100000", "needs-you");
    write("20261102-100000", "done");
    const harness = agentHarness();
    await expect(runAutoAnswerCommand(2, "Use a mock", { dir: root }, harness.context)).rejects.toThrow(
      "No automated run has a question waiting for task #2.",
    );
    expect(existsSync(path.join(asked, "answers"))).toBe(false);
    // A later run that only skipped the task, still blocked, leaves the question with the run that asked it.
    write("20261103-100000", "skipped");
    rmSync(path.join(root, ".luseen", "auto", "20261102-100000"), { recursive: true });
    await runAutoAnswerCommand(2, "Use a mock", { dir: root }, harness.context);
    expect(harness.output.out.trim()).toBe("Sent your answer to task #2 (run 20261101-100000).");
  });

  it("QA run 4 (DEF-5): Continue takes a task's newest answer and drops its older ones, so they never answer a later question", async () => {
    const root = repository();
    for (const runId of ["20261101-100000", "20261102-100000"]) {
      const folder = path.join(root, ".luseen", "auto", runId);
      mkdirSync(folder, { recursive: true });
      const tasks = [{ taskId: 1, status: "needs-you", question: `Question in ${runId}?` }];
      writeFileSync(path.join(folder, "run.json"), JSON.stringify({ runId, tasks }));
      await saveRunAnswer(root, runId, 1, `Answer in ${runId}.`);
    }
    const first = await takeEarlierAnswers(root, new Set([1]));
    expect(first.get(1)?.answer).toBe("Answer in 20261102-100000.");
    expect(first.get(1)?.question).toBe("Question in 20261102-100000?");
    expect((await takeEarlierAnswers(root, new Set([1]))).size).toBe(0);
  });

  it("TC-AUTO-021: every agent call is non-interactive, keeps its own session, uses the run's model and effort, and passes no dollar limit", async () => {
    const root = repository();
    roadmap(root, planned("a"));
    const harness = agentHarness({ rules: happyRules([1]).map((rule) => ({ ...rule, cost: 0.5 })) });
    expect(await auto(root, harness, { model: "sonnet", effort: "high", developers: 1 })).toBe(0);
    const calls = harness.calls();
    expect(calls).toHaveLength(5);
    const after = (args: readonly string[], flag: string) => args[args.indexOf(flag) + 1];
    calls.forEach((call) => {
      expect(call.args[0]).toBe("-p");
      expect(after(call.args, "--permission-mode")).toBe("dontAsk");
      expect(call.args).toContain("--safe-mode");
      expect(call.args).not.toContain("--no-session-persistence");
      expect(after(call.args, "--session-id")).toMatch(/^[0-9a-f-]{36}$/);
      expect(after(call.args, "--model")).toBe("sonnet");
      expect(after(call.args, "--effort")).toBe("high");
      expect(call.args).not.toContain("--max-budget-usd");
    });
    expect(new Set(calls.map((call) => after(call.args, "--session-id"))).size).toBe(calls.length);
  });

  it("TC-AUTO-057: each agent call has a session file with its task, role, step, folder and transcript, and no prompt or output", async () => {
    const root = repository();
    roadmap(root, planned("a"), planned("b"));
    const harness = agentHarness({ rules: happyRules([1, 2]) });
    expect(await auto(root, harness, { developers: 1 })).toBe(0);
    const folder = path.join(runFolderOf(root), "sessions");
    const calls = harness.calls();
    const ids = calls.map((call) => call.args[call.args.indexOf("--session-id") + 1]);
    expect(readdirSync(folder).sort()).toEqual(ids.map((id) => `${id}.json`).sort());
    const home = harness.environment["HOME"] ?? "";
    for (const [index, call] of calls.entries()) {
      const text = readFileSync(path.join(folder, `${ids[index]}.json`), "utf8");
      const session = agentSessionSchema.parse(JSON.parse(text));
      expect(session.taskId).toBe(Number(/Task #(\d+):/.exec(call.prompt)?.[1]));
      expect(["developer", "pm", "qa"]).toContain(session.role);
      expect(session.step).toMatch(/^[a-z-]+-\d+$/);
      // The worktree is gone by now, so the real path is worked out from the project's.
      expect(path.join(realpathSync(root), path.relative(root, session.cwd))).toBe(call.cwd);
      const projectFolder = call.cwd.replace(/[^a-zA-Z0-9]/g, "-");
      expect(session.transcriptPath).toBe(
        path.join(home, ".claude", "projects", projectFolder, `${session.sessionId}.jsonl`),
      );
      expect(session.endedAt).not.toBeNull();
      expect(session.exitCode).toBe(0);
      expect(text).not.toContain(call.prompt.slice(0, 40));
      expect(text).not.toContain("Done.");
    }
  });

  it("TC-AUTO-058: the session file exists before the agent starts, and a crashed agent gets its end time and exit code", async () => {
    const root = repository();
    roadmap(root, planned("a"));
    const crash: FakeClaudeRule = { match: "QA agent", times: 1, exitCode: 3 };
    const harness = agentHarness({ rules: happyRules([1], [crash]) });
    await auto(root, harness);
    const calls = harness.calls();
    expect(calls.every((call) => call.sessionRecorded === true)).toBe(true);
    const sessions = readdirSync(path.join(runFolderOf(root), "sessions")).map((name) =>
      agentSessionSchema.parse(JSON.parse(readFileSync(path.join(runFolderOf(root), "sessions", name), "utf8"))),
    );
    const crashed = sessions.find((session) => session.role === "qa" && session.exitCode !== 0);
    expect(crashed?.exitCode).toBe(3);
    expect(crashed?.endedAt).not.toBeNull();
  });

  it("TC-AUTO-060: a session file records the cost the agent reported, or null when it reported none", async () => {
    const root = repository();
    roadmap(root, planned("a"));
    const priced: FakeClaudeRule = {
      match: "reviewing a spec change",
      times: 1,
      cost: 0.12,
      output: { verdict: "approve", feedback: "" },
    };
    const crash: FakeClaudeRule = { match: "QA agent", times: 1, exitCode: 3, silent: true };
    const harness = agentHarness({ rules: happyRules([1], [priced, crash]) });
    await auto(root, harness);
    const folder = path.join(runFolderOf(root), "sessions");
    const sessions = readdirSync(folder).map((name) =>
      agentSessionSchema.parse(JSON.parse(readFileSync(path.join(folder, name), "utf8"))),
    );
    expect(sessions.find((session) => session.step === "spec-review-1")?.costUsd).toBe(0.12);
    const crashed = sessions.find((session) => session.step === "qa-1");
    expect(crashed).toMatchObject({ costUsd: null, exitCode: 3 });
    expect(crashed?.endedAt).not.toBeNull();
  });

  it("TC-AUTO-032, TC-AUTO-033: run.json, logs and the report are written, with secrets redacted", async () => {
    const root = repository();
    roadmap(root, planned("a"));
    const secret: FakeClaudeRule = {
      match: "developer agent.*## Stage: spec",
      times: 0,
      message: "Set ANTHROPIC_API_KEY=sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789 to run it.",
    };
    await auto(root, agentHarness({ rules: happyRules([1], [secret]) }));
    const folder = runFolderOf(root);
    const state = JSON.parse(readFileSync(path.join(folder, "run.json"), "utf8")) as {
      tasks: Record<string, unknown>[];
    };
    expect(state.tasks[0]).toMatchObject({
      status: "done",
      rounds: { specReviews: 1, qaRuns: 1, implementationReviews: 1 },
    });
    expect(state.tasks[0]?.branch).toContain("task-1");
    const logs = readdirSync(path.join(folder, "logs"));
    expect(logs).toEqual(expect.arrayContaining(["task-1-spec-1.txt", "task-1-qa-1.txt", "task-1-review-1.txt"]));
    for (const file of [...logs.map((name) => path.join("logs", name)), "run.json", "report.md"]) {
      expect(readFileSync(path.join(folder, file), "utf8"), file).not.toContain("sk-ant-api03-abcdefghijklmnop");
    }
    const report = readFileSync(path.join(folder, "report.md"), "utf8");
    for (const part of ["Roadmap: #1 Launch", "Outcome: completed", "git merge luseen/auto/"])
      expect(report).toContain(part);
  });

  it("TC-AUTO-061: a dry run prints the plan as JSON and starts nothing", async () => {
    const root = repository();
    roadmap(root, planned("a"), planned("b", ["a"]));
    const harness = agentHarness({ rules: happyRules([1, 2]) });
    const branchesBefore = git(root, "branch", "--list");
    expect(await auto(root, harness, { dryRun: true, json: true, yes: false })).toBe(0);
    const result = JSON.parse(harness.output.out.trim()) as Record<string, unknown>;
    expect(result).toMatchObject({ status: "plan", roadmapId: 1, runnable: [1, 2], blocked: [] });
    expect(result["plan"]).toContain("Roadmap #1: Launch");
    expect(harness.calls()).toEqual([]);
    expect(existsSync(path.join(root, ".luseen/auto"))).toBe(false);
    expect(git(root, "branch", "--list")).toBe(branchesBefore);
  });

  it("TC-AUTO-062: a dry run is refused for the same reasons as a run, with the same message, creating nothing", async () => {
    const root = repository();
    roadmap(root, planned("a"));
    writeProject(root, { "src/shared.txt": "changed\n" });
    const real = await auto(root, agentHarness()).catch((caught: unknown) => caught);
    const dry = await auto(root, agentHarness(), { dryRun: true }).catch((caught: unknown) => caught);
    expect(dry).toBeInstanceOf(UsageError);
    expect((dry as Error).message).toBe((real as Error).message);

    const locked = repository();
    roadmap(locked, planned("a"));
    writeProject(locked, { ".luseen/auto/.lock": JSON.stringify({ pid: process.pid, runId: "20261112-100000" }) });
    const refused = await auto(locked, agentHarness(), { dryRun: true }).catch((caught: unknown) => caught);
    expect(refused).toBeInstanceOf(UsageError);
    expect((refused as Error).message).toContain("Automated run 20261112-100000");
    expect(readdirSync(path.join(locked, ".luseen/auto"))).toEqual([".lock"]);
  });

  it("TC-AUTO-062: a dry run refuses a model the run would refuse, without opening a menu", async () => {
    const root = repository();
    roadmap(root, planned("a"));
    // No --model or --effort, so the run reads them from the environment.
    const run = (dryRun: boolean) =>
      runAutoCommand(
        { dir: root, roadmap: 1, developers: 1, timeoutMinutes: 30, yes: true, dryRun },
        agentHarness({ env: { LUSEEN_MODEL: "not-a-model" } }).context,
      ).catch((caught: unknown) => caught);
    const dry = await run(true);
    const real = await run(false);
    expect(dry).toBeInstanceOf(UsageError);
    expect((dry as Error).message).toBe((real as Error).message);
    expect(existsSync(path.join(root, ".luseen/auto"))).toBe(false);
  });

  it("TC-AUTO-030: a plan usage limit ends the run limit-reached, with the reset time in the report, exit 1", async () => {
    const resetsAt = 1794532800;
    const rejected = {
      type: "rate_limit_event",
      rate_limit_info: {
        status: "rejected",
        resetsAt,
        unifiedWindows: { five_hour: { utilization: 1, resetsAt, status: "rejected" } },
      },
    };
    const root = repository();
    roadmap(root, planned("a"), planned("b"), planned("c"));
    const limit: FakeClaudeRule = {
      match: "reviewing a spec change",
      times: 1,
      events: [rejected],
      exitCode: 1,
      message: "You've hit your session limit · resets 4am",
    };
    const harness = agentHarness({ rules: happyRules([1, 2, 3], [limit]) });
    expect(await auto(root, harness, { developers: 1 })).toBe(1);
    const state = JSON.parse(readFileSync(path.join(runFolderOf(root), "run.json"), "utf8")) as RunState;
    expect(state.outcome).toBe("limit-reached");
    expect(state.tasks.map((item) => item.status)).toEqual(["open", "open", "open"]);
    expect(harness.calls()).toHaveLength(2);
    const report = readFileSync(path.join(runFolderOf(root), "report.md"), "utf8");
    expect(report).toContain(`It resets ${new Date(resetsAt * 1000).toISOString()}`);
    expect(report).not.toContain("$");
  });

  it("FR-AUTO-025: a plain HTTP 429 with no usage-limit message or event fails the round, not the run", async () => {
    const root = repository();
    roadmap(root, planned("a"), planned("b"));
    const throttled: FakeClaudeRule = {
      match: "reviewing a spec change",
      times: 1,
      exitCode: 1,
      apiErrorStatus: 429,
      message: "API Error: 429 rate_limit_error",
    };
    const harness = agentHarness({ rules: happyRules([1, 2], [throttled]) });
    await auto(root, harness, { developers: 1 });
    const state = JSON.parse(readFileSync(path.join(runFolderOf(root), "run.json"), "utf8")) as RunState;
    expect(state.outcome).not.toBe("limit-reached");
    expect(state.limitResetsAt).toBeNull();
    expect(state.tasks[1]?.status).toBe("done");
  });

  it("TC-AUTO-039: a lock left by a process that has ended is replaced", async () => {
    const root = repository();
    roadmap(root, planned("a"));
    writeProject(root, { ".luseen/auto/.lock": JSON.stringify({ pid: 999_999_999, runId: "old" }) });
    expect(await auto(root, agentHarness({ rules: happyRules([1]) }))).toBe(0);
  });

  it("TC-AUTO-040: luseen clean keeps run folders", async () => {
    const root = repository();
    roadmap(root, planned("a"));
    await auto(root, agentHarness({ rules: happyRules([1]) }));
    const report = path.join(runFolderOf(root), "report.md");
    const before = readFileSync(report, "utf8");
    const harness = agentHarness();
    await runClean(root, { yes: true }, harness.context);
    expect(readFileSync(report, "utf8")).toBe(before);
  });

  it("TC-AUTO-005: a dependency cycle exits 2, naming the tasks, before anything starts", async () => {
    const root = repository();
    roadmap(root, planned("a"), planned("b", ["a"]), planned("c", ["b"]));
    const { DatabaseSync } = await import("node:sqlite");
    const database = new DatabaseSync(tasksDatabaseFile(path.join(root, ".luseen")));
    database.exec("INSERT INTO task_dependencies (task_id, depends_on_id) VALUES (1, 3)");
    database.close();
    const harness = agentHarness();
    const error = await auto(root, harness).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(UsageError);
    expect(String(error)).toContain("#1 -> #3 -> #2 -> #1");
    expect(harness.calls()).toEqual([]);
    expect(existsSync(path.join(root, ".luseen/auto"))).toBe(false);
  });

  it("TC-AUTO-006: a task depending on an unfinished task in another roadmap is blocked before the run", async () => {
    const root = repository();
    savePlan(root, {
      roadmap: { title: "Other", goal: "" },
      milestones: [{ title: "X", goal: "", tasks: [planned("x")] }],
    });
    savePlan(root, {
      roadmap: { title: "Launch", goal: "" },
      milestones: [{ title: "M", goal: "", tasks: [planned("a", [1])] }],
    });
    const harness = agentHarness({ rules: happyRules([2]) });
    expect(await auto(root, harness, { roadmap: 2 })).toBe(1);
    expect(harness.calls()).toEqual([]);
    expect(harness.output.out).toContain("#2 Task a: skipped (Blocked by task #1");
  });

  it("TC-AUTO-008: without --yes, the plan is shown and declining starts nothing", async () => {
    const root = repository();
    roadmap(root, planned("a"), planned("b", ["a"]));
    process.stdin.isTTY = true;
    confirmMock.mockResolvedValueOnce(false);
    const harness = agentHarness();
    const error = await auto(root, harness, { yes: false }).catch((caught: unknown) => caught);
    expect(exitCodeFor(error)).toBe(2);
    for (const part of ["Roadmap #1: Launch", "#2 Task b (after #1)", "Run branch: luseen/auto/", "Developers: 2"]) {
      expect(harness.output.err, part).toContain(part);
    }
    expect(git(root, "branch", "--list", "luseen/*")).toBe("");
  });

  it("TC-AUTO-042: without --roadmap, the menu lists roadmaps and the chosen one runs", async () => {
    const root = repository();
    roadmap(root, planned("a"));
    savePlan(root, {
      roadmap: { title: "Second", goal: "" },
      milestones: [{ title: "X", goal: "", tasks: [planned("b"), planned("c")] }],
    });
    process.stdin.isTTY = true;
    selectMock.mockResolvedValueOnce(2);
    const harness = agentHarness({ rules: happyRules([2, 3]) });
    expect(
      await runAutoCommand(
        { dir: root, developers: 2, timeoutMinutes: 30, model: "haiku", effort: "low", yes: true },
        harness.context,
      ),
    ).toBe(0);
    const menu = selectMock.mock.calls[0]?.[0] as unknown as { options: { label: string }[] };
    expect(menu.options.map((choice) => choice.label)).toEqual([
      "#1 Launch [planned] - 1 tasks to run",
      "#2 Second [planned] - 2 tasks to run",
    ]);
    expect(harness.output.out).toContain("#2 Task b: done");
  });

  it("TC-AUTO-098: --max-attempts sets the failed attempts before a task asks, saved in run.json and shown in the plan", async () => {
    const root = repository();
    roadmap(root, planned("a"));
    const rules = happyRules(
      [1],
      [{ match: "QA agent.*Task #1:", times: 0, output: { result: "fail", failures: [], summary: "no" } }],
    );
    const harness = agentHarness({ rules });
    expect(await auto(root, harness, { maxAttempts: 2 })).toBe(1);
    const state = JSON.parse(readFileSync(path.join(runFolderOf(root), "run.json"), "utf8")) as RunState;
    expect(state.maxAttempts).toBe(2);
    expect(state.tasks[0]).toMatchObject({ status: "needs-you", attempt: 2 });
    expect(harness.output.out + harness.output.err).toContain("Attempts per task: 2");
  });

  it("TC-AUTO-089: a run first brings in the work of earlier runs that HEAD doesn't have, oldest first", async () => {
    const root = repository();
    roadmap(root, planned("a"), planned("b"), planned("c", ["a", "b"]));
    markDone(root, 1, 2);
    earlierRun(root, "20261101-100000", 1, { "src/one.txt": "one\n" });
    earlierRun(root, "20261102-100000", 2, { "src/two.txt": "two\n" });
    const rules = happyRules(
      [3],
      [
        {
          match: "developer agent.*Task #3:.*## Stage: implement",
          times: 1,
          commands: ["test -f src/one.txt && test -f src/two.txt"],
          write: { "src/t3.txt": "task 3\n" },
        },
      ],
    );
    const harness = agentHarness({ rules });
    expect(await auto(root, harness)).toBe(0);
    const state = JSON.parse(readFileSync(path.join(runFolderOf(root), "run.json"), "utf8")) as RunState;
    const subjects = git(root, "log", "--format=%s", "--reverse", "--merges", state.runBranch).split("\n");
    const first = subjects.indexOf("Bring in run 20261101-100000: tasks #1");
    const second = subjects.indexOf("Bring in run 20261102-100000: tasks #2");
    expect(first).toBeGreaterThanOrEqual(0);
    expect(second).toBeGreaterThan(first);
    expect(subjects.findIndex((subject) => subject.startsWith("Merge task #3"))).toBeGreaterThan(second);
    const ran = readFileSync(`${harness.recordFile}.commands.jsonl`, "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as { code: number });
    expect(ran.map((item) => item.code)).toEqual([0]);
    expect(state.earlierRuns?.map((run) => [run.runId, run.result])).toEqual([
      ["20261101-100000", "merged"],
      ["20261102-100000", "merged"],
    ]);
    expect(readFileSync(path.join(runFolderOf(root), "report.md"), "utf8")).toContain("## Earlier runs brought in");
  });

  it("TC-AUTO-090: an earlier run already in HEAD, or with no task merged, isn't brought in", async () => {
    const root = repository();
    roadmap(root, planned("a"), planned("b"));
    markDone(root, 1);
    const merged = earlierRun(root, "20261101-100000", 1, { "src/one.txt": "one\n" });
    git(root, "merge", "-q", "--no-ff", "-m", "merge run", merged);
    git(root, "branch", "luseen/auto/20261102-100000/run", "main");
    git(root, "checkout", "-q", "luseen/auto/20261102-100000/run");
    writeProject(root, { "src/wip.txt": "wip\n" });
    git(root, "add", "--", "src/wip.txt");
    git(root, "commit", "-q", "-m", "#2 WIP");
    git(root, "checkout", "-q", "main");
    expect(await auto(root, agentHarness({ rules: happyRules([2]) }))).toBe(0);
    const state = JSON.parse(readFileSync(path.join(runFolderOf(root), "run.json"), "utf8")) as RunState;
    expect(state.earlierRuns).toEqual([]);
    expect(git(root, "log", "--format=%s", state.runBranch)).not.toContain("Bring in run");
  });

  it("TC-AUTO-091: conflicting earlier runs are integrated by a developer and QA, then luseen commits the merge", async () => {
    const root = repository();
    roadmap(root, planned("a"), planned("b"), planned("c", ["a", "b"]));
    markDone(root, 1, 2);
    earlierRun(root, "20261101-100000", 1, { "src/shared.txt": "one\n" });
    earlierRun(root, "20261102-100000", 2, { "src/shared.txt": "two\n" });
    const rules = happyRules(
      [3],
      [
        {
          match: "developer agent.*bringing the work of an earlier automated run",
          times: 0,
          write: { "src/shared.txt": "one\ntwo\n" },
        },
      ],
    );
    const harness = agentHarness({ rules });
    expect(await auto(root, harness)).toBe(0);
    const state = JSON.parse(readFileSync(path.join(runFolderOf(root), "run.json"), "utf8")) as RunState;
    expect(git(root, "show", `${state.runBranch}:src/shared.txt`)).toBe("one\ntwo");
    expect(state.earlierRuns?.map((run) => run.result)).toEqual(["merged", "integrated"]);
    const integration = git(
      root,
      "log",
      "--format=%H %P",
      "-1",
      `luseen/auto/${state.runId}/integrate-20261102-100000`,
    );
    expect(integration.split(" ")).toHaveLength(3);
    const developer = harness
      .calls()
      .find((call) => call.prompt.includes("developer agent") && call.prompt.includes("bringing the work"));
    expect(developer?.prompt).toContain("- src/shared.txt");
    expect(
      harness.calls().some((call) => /QA agent[\s\S]*bringing the work of an earlier automated run/.test(call.prompt)),
    ).toBe(true);
    expect(state.tasks.find((run) => run.taskId === 3)?.status).toBe("done");
    // The integration step's sessions are readable, recorded under task 0 (QA of the preview, 2026-11-24).
    const sessions = readdirSync(path.join(runFolderOf(root), "sessions")).map((name) =>
      agentSessionSchema.parse(JSON.parse(readFileSync(path.join(runFolderOf(root), "sessions", name), "utf8"))),
    );
    expect(sessions.some((session) => session.taskId === 0 && session.step.startsWith("integrate-"))).toBe(true);
  });

  it("TC-AUTO-092: an earlier run whose conflicts are never resolved is left out, and the roadmap still runs", async () => {
    const root = repository();
    roadmap(root, planned("a"), planned("b"), planned("c"));
    markDone(root, 1, 2);
    earlierRun(root, "20261101-100000", 1, { "src/shared.txt": "one\n" });
    earlierRun(root, "20261102-100000", 2, { "src/shared.txt": "two\n" });
    const rules = happyRules([3], [{ match: "bringing the work of an earlier automated run", times: 0 }]);
    expect(await auto(root, agentHarness({ rules }))).toBe(0);
    const state = JSON.parse(readFileSync(path.join(runFolderOf(root), "run.json"), "utf8")) as RunState;
    expect(state.earlierRuns?.map((run) => run.result)).toEqual(["merged", "left-out"]);
    expect(state.earlierRuns?.[1]?.reason).toContain("src/shared.txt");
    expect(state.outcome).toBe("completed");
    expect(state.tasks.every((run) => run.question === null)).toBe(true);
    expect(git(root, "show", `${state.runBranch}:src/shared.txt`)).toBe("one");
  });
});

describe("notifications", () => {
  function notifier(name: string, exitCode = 0) {
    const bin = makeTempFolder();
    const record = path.join(bin, "calls.txt");
    writeFileSync(path.join(bin, name), `#!/bin/sh\necho "$@" >> "${record}"\nexit ${exitCode}\n`);
    chmodSync(path.join(bin, name), 0o755);
    return { environment: { PATH: `${bin}:/usr/bin:/bin` }, record };
  }

  const message = { title: "luseen: Launch", message: "Run completed: 2 done, 0 blocked." };

  it("TC-AUTO-034: macOS uses osascript, Linux notify-send, and otherwise the terminal bell", async () => {
    const mac = notifier("osascript");
    expect(
      await notifyUser({
        ...message,
        platform: "darwin",
        environment: mac.environment,
        writeTerminal: () => undefined,
      }),
    ).toBe("osascript");
    expect(readFileSync(mac.record, "utf8")).toContain("Run completed: 2 done, 0 blocked.");
    const linux = notifier("notify-send");
    expect(
      await notifyUser({
        ...message,
        platform: "linux",
        environment: linux.environment,
        writeTerminal: () => undefined,
      }),
    ).toBe("notify-send");
    expect(readFileSync(linux.record, "utf8")).toContain("luseen: Launch");
    let written = "";
    expect(
      await notifyUser({
        ...message,
        platform: "linux",
        environment: { PATH: makeTempFolder() },
        writeTerminal: (text) => (written += text),
      }),
    ).toBe("terminal");
    expect(written).toBe("\u0007luseen: Launch: Run completed: 2 done, 0 blocked.\n");
  });

  it("TC-AUTO-035: a failing notifier falls back to the terminal, without failing", async () => {
    const broken = notifier("osascript", 1);
    let written = "";
    expect(
      await notifyUser({
        ...message,
        platform: "darwin",
        environment: broken.environment,
        writeTerminal: (text) => (written += text),
      }),
    ).toBe("terminal");
    expect(written).toContain("Run completed");
  });
});

describe("the workflow switch in automated runs", () => {
  it("TC-AUTO-117: no run starts while the project's workflow is off, not even a dry run", async () => {
    const root = repository();
    roadmap(root, planned("a"));
    writeProject(root, { ".luseen/settings.json": JSON.stringify({ workflow: "off" }) });
    for (const options of [{}, { dryRun: true }]) {
      const refused = await auto(root, agentHarness(), options).catch((caught: unknown) => caught);
      expect(refused).toBeInstanceOf(UsageError);
      expect((refused as Error).message).toContain("luseen enable");
    }
    expect(existsSync(path.join(root, ".luseen/auto"))).toBe(false);
    expect(git(root, "branch", "--list", "luseen/*")).toBe("");
  });

  it("TC-AUTO-118: a task with the workflow off is built and merged with no spec review, QA or reviews", async () => {
    const root = repository();
    roadmap(root, planned("a"), planned("b"));
    const store = openStore(root);
    store.setWorkflow(1, "off");
    store.close();
    const rules = happyRules(
      [2],
      [
        {
          match: "developer agent.*Task #1:.*## Stage: work without the workflow",
          times: 0,
          write: { "src/t1.txt": "task 1\n" },
          output: { result: "done", summary: "ok" },
        },
      ],
    );
    const harness = agentHarness({ rules });
    expect(await auto(root, harness, { dryRun: true })).toBe(0);
    expect(harness.output.out).toContain("#1 Task a (workflow off)");
    expect(await auto(root, harness)).toBe(0);
    const forTask1 = harness.calls().filter((call) => /Task #1:/.test(call.prompt));
    expect(forTask1.map((call) => /^You are (?:a |the |luseen's )?(\w+)/.exec(call.prompt)?.[1])).toEqual([
      "developer",
    ]);
    const forTask2 = harness.calls().filter((call) => /Task #2:/.test(call.prompt));
    expect(forTask2.some((call) => call.prompt.includes("QA agent"))).toBe(true);
    expect(forTask2.some((call) => call.prompt.startsWith("You are the PM agent, reviewing a spec change"))).toBe(true);
    expect(forTask2.some((call) => call.prompt.startsWith("You are the PM agent, reviewing finished work"))).toBe(true);
    expect(forTask1.some((call) => call.prompt.includes("Stage: spec"))).toBe(false);
    const state = JSON.parse(readFileSync(path.join(runFolderOf(root), "run.json"), "utf8")) as RunState;
    expect(git(root, "log", "--format=%B", "-1", `luseen/auto/${state.runId}/task-1`).trim()).toBe("#1 Task a");
    expect(readFileSync(path.join(runFolderOf(root), "report.md"), "utf8")).toContain("done, workflow off");
    const after = openStore(root);
    expect([after.getTask(1)?.status, after.getTask(2)?.status]).toEqual(["done", "done"]);
    after.close();
  });

  it("TC-AUTO-119: a developer that doesn't finish a task with the workflow off fails the attempt", async () => {
    const root = repository();
    roadmap(root, planned("a"));
    const store = openStore(root);
    store.setWorkflow(1, "off");
    store.close();
    const rules: FakeClaudeRule[] = [
      {
        match: "developer agent.*Task #1:.*## Stage: work without the workflow",
        times: 0,
        output: { result: "stuck", summary: "can't" },
      },
    ];
    const harness = agentHarness({ rules });
    expect(await auto(root, harness, { maxAttempts: 1 })).toBe(1);
    expect(harness.calls().some((call) => call.prompt.startsWith("You are luseen's diagnosis agent"))).toBe(true);
    const work = harness.calls().filter((call) => call.prompt.includes("## Stage: work without the workflow"));
    expect(work).toHaveLength(3);
    expect(work[0]?.prompt).not.toContain("The previous round didn't finish the work");
    expect(work[1]?.prompt).toContain("The previous round didn't finish the work:\ncan't");
    const state = JSON.parse(readFileSync(path.join(runFolderOf(root), "run.json"), "utf8")) as RunState;
    expect(state.tasks[0]?.attempts[0]?.failedStep).toBe("work");
    expect(git(root, "log", "--format=%s", state.runBranch)).not.toContain("#1 Task a");
  });
});
