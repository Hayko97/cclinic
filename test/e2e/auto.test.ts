/** `luseen auto` through the built binary, with a scripted fake `claude`. */
import { spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { openTaskStore } from "../../src/adapters/storage/task-store.js";
import { openWorkflowStore } from "../../src/adapters/storage/workflow-store.js";
import {
  ANSWER_MAX_CHARS,
  AUTO_FOLDER,
  AUTO_REQUIRED_SKILLS,
  RUN_ANSWERS_FOLDER,
} from "../../src/core/constants/agents.js";
import { beginChange } from "../../src/core/workflow.js";
import { makeTempFolder, writeProject, type FakeClaudeRule } from "../support/helpers.js";

const REPO = fileURLToPath(new URL("../..", import.meta.url));

function git(root: string, ...args: string[]): string {
  return spawnSync("git", args, { cwd: root, encoding: "utf8" }).stdout.trim();
}

function environment(
  rules: readonly FakeClaudeRule[],
  options: { withClaude?: boolean; env?: NodeJS.ProcessEnv } = {},
) {
  const bin = makeTempFolder();
  symlinkSync(process.execPath, path.join(bin, "node"));
  if (options.withClaude !== false) {
    copyFileSync(path.join(REPO, "test/fixtures/fake-claude/claude"), path.join(bin, "claude"));
    chmodSync(path.join(bin, "claude"), 0o755);
  }
  const work = makeTempFolder();
  const script = path.join(work, "script.json");
  writeFileSync(script, JSON.stringify(rules));
  const home = makeTempFolder();
  return {
    env: {
      PATH: `${bin}:/usr/bin:/bin`,
      HOME: home,
      XDG_CONFIG_HOME: path.join(home, "c"),
      FAKE_CLAUDE_SCRIPT: script,
      FAKE_CLAUDE_RECORD: path.join(work, "calls.jsonl"),
      FAKE_CLAUDE_PIDS: path.join(work, "pids"),
      ...options.env,
    },
    record: path.join(work, "calls.jsonl"),
    pids: path.join(work, "pids"),
  };
}

function luseen(args: readonly string[], env: NodeJS.ProcessEnv) {
  const result = spawnSync(process.execPath, [path.join(REPO, "bin/luseen.js"), ...args], {
    encoding: "utf8",
    env,
    input: "",
  });
  return { code: result.status, stdout: result.stdout, stderr: result.stderr };
}

function project(taskCount = 1): string {
  const root = makeTempFolder();
  writeProject(root, {
    "src/app.txt": "app\n",
    ".luseen/sdd/README.md": "# Specs\n",
    ...Object.fromEntries(AUTO_REQUIRED_SKILLS.map((skill) => [`.claude/skills/${skill}/SKILL.md`, `# ${skill}\n`])),
  });
  git(root, "init", "-q", "-b", "main");
  git(root, "config", "user.email", "dev@example.com");
  git(root, "config", "user.name", "Dev");
  git(root, "add", "-A");
  git(root, "commit", "-q", "-m", "start");
  const store = openTaskStore(path.join(root, ".luseen"), "create");
  store?.savePlan({
    roadmap: { title: "Launch", goal: "Ship" },
    milestones: [
      {
        title: "M",
        goal: "",
        tasks: Array.from({ length: taskCount }, (_unused, index) => ({
          key: `t${index + 1}`,
          title: `Task ${index + 1}`,
          description: "",
          spec: null,
          dependsOn: [],
        })),
      },
    ],
  });
  store?.close();
  return root;
}

const approving: FakeClaudeRule[] = [
  { match: "developer agent", times: 0 },
  { match: "QA agent", times: 0, output: { result: "pass", failures: [], summary: "ok" } },
  { match: "reviewing a spec change", times: 0, output: { verdict: "approve", feedback: "" } },
  { match: "reviewing finished work", times: 0, output: { verdict: "approve", feedback: "", requirementIds: [] } },
];

const base = (root: string): string[] => ["auto", "-C", root, "--roadmap", "1", "--yes"];

describe("luseen auto", () => {
  it("TC-AUTO-113: --keep-going shows in the plan of a dry run, and without it the plan doesn't say so", () => {
    const root = project();
    const { env } = environment(approving);
    const keepGoing = luseen(["auto", "-C", root, "--roadmap", "1", "--keep-going", "--dry-run", "--json"], env);
    expect(keepGoing.code, keepGoing.stderr).toBe(0);
    expect((JSON.parse(keepGoing.stdout) as { plan: string }).plan).toContain(
      "Keeps going until every task is done or you stop it.",
    );
    const once = luseen(["auto", "-C", root, "--roadmap", "1", "--dry-run", "--json"], env);
    expect((JSON.parse(once.stdout) as { plan: string }).plan).not.toContain("Keeps going");
  });

  it("TC-AUTO-002, TC-AUTO-064: invalid options, and the removed --max-budget-usd, exit 2, and nothing starts", () => {
    const root = project();
    const { env, record } = environment(approving);
    for (const args of [
      ["--developers", "0"],
      ["--developers", "9"],
      // TC-AUTO-098
      ["--max-attempts", "0"],
      ["--max-attempts", "51"],
      ["--max-budget-usd", "5"],
      ["--roadmap", "abc"],
    ]) {
      const result = luseen([...base(root), ...args], env);
      expect(result.code, args.join(" ")).toBe(2);
      expect(result.stderr).toContain(args[0]);
    }
    const unknown = luseen([...base(root), "--roadmap", "99"], env);
    expect(unknown.code).toBe(2);
    expect(unknown.stderr).toContain("Roadmap 99");
    expect(existsSync(record)).toBe(false);
    expect(git(root, "branch", "--list", "luseen/*")).toBe("");
  });

  it("TC-AUTO-003: each failed check exits 2, names it, and creates nothing", () => {
    const cases: [string, (root: string) => NodeJS.ProcessEnv | undefined, string][] = [
      ["provider", () => ({ LUSEEN_PROVIDER: "anthropic-api" }), "LUSEEN_PROVIDER"],
      ["no claude", () => undefined, "Install Claude Code"],
      [
        "not a repository",
        (root) => (rmSync(path.join(root, ".git"), { recursive: true }), undefined),
        "isn't a Git repository",
      ],
      [
        "tracked change",
        (root) => (writeFileSync(path.join(root, "src/app.txt"), "changed\n"), undefined),
        "uncommitted changes",
      ],
      [
        "skills",
        (root) => {
          git(root, "rm", "-rq", ".claude");
          git(root, "commit", "-qm", "drop skills");
          return undefined;
        },
        "luseen skills",
      ],
      [
        "nothing to run",
        (root) => {
          const store = openTaskStore(path.join(root, ".luseen"), "update");
          store?.setStatus(1, "done");
          store?.close();
          return undefined;
        },
        "no open or blocked tasks",
      ],
    ];
    for (const [name, change, message] of cases) {
      const root = project();
      const extra = change(root);
      const { env, record } = environment(approving, {
        withClaude: name !== "no claude",
        ...(extra === undefined ? {} : { env: extra }),
      });
      const result = luseen(base(root), env);
      expect(result.code, name).toBe(2);
      expect(result.stderr, name).toContain(message);
      expect(existsSync(record), name).toBe(false);
      expect(existsSync(path.join(root, ".luseen/auto")), name).toBe(false);
    }
  });

  it("TC-AUTO-007: with no terminal and no --yes, it exits 2", () => {
    const root = project();
    const { env } = environment(approving);
    const result = luseen(["auto", "-C", root, "--roadmap", "1"], env);
    expect(result.code).toBe(2);
    expect(result.stderr).toContain("--yes");
  });

  it("TC-AUTO-036, TC-AUTO-064: with no budget, --json prints one document, exit 0 when all is done, 1 when a task needs you", () => {
    const done = project();
    const ok = luseen([...base(done), "--json"], environment(approving).env);
    expect(ok.code).toBe(0);
    expect(ok.stdout).not.toContain("costUsd");
    const parsed = JSON.parse(ok.stdout) as {
      outcome: string;
      runBranch: string;
      report: string;
      tasks: { status: string }[];
    };
    expect(parsed).toMatchObject({ outcome: "completed" });
    expect(parsed.runBranch).toMatch(/^luseen\/auto\/\d{8}-\d{6}\/run$/);
    expect(existsSync(parsed.report)).toBe(true);
    expect(parsed.tasks.map((task) => task.status)).toEqual(["done"]);

    const blocked = project();
    const failing = [
      { match: "QA agent", times: 0, output: { result: "fail", failures: [], summary: "no" } },
      ...approving,
    ];
    const partial = luseen([...base(blocked), "--json"], environment(failing).env);
    expect(partial.code).toBe(1);
    // No diagnosis rule answers, so the failing task ends up asking the user (FR-AUTO-048, FR-AUTO-049).
    expect(JSON.parse(partial.stdout)).toMatchObject({ outcome: "needs-you", tasks: [{ status: "needs-you" }] });

    const usage = luseen([...base(blocked), "--json", "--developers", "0"], environment(approving).env);
    expect(usage.code).toBe(2);
    expect(JSON.parse(usage.stdout)).toMatchObject({ status: "error", exitCode: 2 });
  });

  it("TC-AUTO-043, TC-AUTO-044: without --roadmap and a terminal, it lists the roadmaps or points to luseen plan", () => {
    const root = project();
    const store = openTaskStore(path.join(root, ".luseen"), "update");
    store?.savePlan({ roadmap: { title: "Second", goal: "" }, milestones: [] });
    store?.close();
    const { env } = environment(approving);
    const listed = luseen(["auto", "-C", root, "--yes"], env);
    expect(listed.code).toBe(2);
    expect(listed.stderr).toContain("Roadmaps: 1, 2");
    expect(listed.stderr).toContain("luseen tasks roadmaps");
    const empty = project();
    const removing = openTaskStore(path.join(empty, ".luseen"), "update");
    removing?.removeRoadmap(1);
    removing?.close();
    const none = luseen(["auto", "-C", empty, "--yes"], env);
    expect(none.code).toBe(2);
    expect(none.stderr).toContain("luseen plan");
  });

  it("TC-AUTO-049: --task is not an option", () => {
    const root = project();
    const result = luseen(["auto", "-C", root, "--task", "1", "--yes"], environment(approving).env);
    expect(result.code).toBe(2);
    expect(result.stderr).toContain("unknown option");
  });

  it("TC-AUTO-038: a second run on the same project exits 2 and names the first", async () => {
    const root = project();
    const slow = [{ match: "developer agent", times: 0, delayMs: 3000 }, ...approving];
    const first = environment(slow);
    const running = spawn(process.execPath, [path.join(REPO, "bin/luseen.js"), ...base(root)], { env: first.env });
    const finished = new Promise<number | null>((resolve) => running.on("close", resolve));
    await waitFor(() => existsSync(first.pids));
    const second = luseen(base(root), environment(approving).env);
    expect(second.code).toBe(2);
    expect(second.stderr).toMatch(/Automated run \d{8}-\d{6} \(process \d+\) is already working/);
    expect(await finished).toBe(0);
  });

  it("TC-AUTO-116: a --keep-going run with nothing it can do stays alive and waiting, and exits 130 on Ctrl+C", async () => {
    const root = project(1);
    // Task 1 waits for task 2, which someone works on by hand, so the run can do nothing.
    const store = openTaskStore(path.join(root, ".luseen"), "update");
    const byHand = store?.addTask({ title: "By hand" });
    if (store === undefined || byHand === undefined) throw new Error("No store");
    store.setStatus(byHand.id, "in-progress");
    store.addDependency(1, byHand.id);
    store.close();
    mkdirSync(path.join(root, ".luseen/workflow"), { recursive: true });
    await openWorkflowStore(root).save(
      beginChange(
        { changeType: "feature", spec: "core", taskId: byHand.id },
        { key: `task-${byHand.id}`, approverMode: "user", now: new Date().toISOString() },
      ),
    );
    const { env } = environment(approving);
    const child = spawn(process.execPath, [path.join(REPO, "bin/luseen.js"), ...base(root), "--keep-going"], { env });
    const finished = new Promise<number | null>((resolve) => child.on("close", resolve));
    const runJson = (): string | undefined => {
      const folder = path.join(root, ".luseen/auto");
      const runId = existsSync(folder) ? readdirSync(folder).find((name) => name !== ".lock") : undefined;
      const file = runId === undefined ? undefined : path.join(folder, runId, "run.json");
      return file !== undefined && existsSync(file) ? readFileSync(file, "utf8") : undefined;
    };
    await waitFor(() => runJson()?.includes("Nothing can go on now") === true);
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    expect(child.exitCode).toBeNull();
    child.kill("SIGINT");
    expect(await finished).toBe(130);
    expect(JSON.parse(runJson() ?? "{}")).toMatchObject({ outcome: "interrupted" });
  });

  it("TC-AUTO-037: Ctrl+C stops the agents, keeps branches, reopens tasks, writes the report and exits 130", async () => {
    for (const [signal, code] of [
      ["SIGINT", 130],
      ["SIGTERM", 143],
    ] as const) {
      const root = project(2);
      const hanging = [{ match: "developer agent.*Task #2:", times: 0, hang: true }, ...approving];
      const { env, pids } = environment(hanging);
      const child = spawn(process.execPath, [path.join(REPO, "bin/luseen.js"), ...base(root), "--developers", "1"], {
        env,
      });
      const finished = new Promise<number | null>((resolve) => child.on("close", resolve));
      await waitFor(() => existsSync(pids) && readFileSync(pids, "utf8").trim().split("\n").length >= 6);
      child.kill(signal);
      expect(await finished).toBe(code);
      for (const pid of readFileSync(pids, "utf8").trim().split("\n").map(Number)) {
        expect(() => process.kill(pid, 0), String(pid)).toThrow();
      }
      const runs = git(root, "branch", "--list", "luseen/*", "--format=%(refname:short)").split("\n");
      expect(runs.some((branch) => branch.endsWith("/run"))).toBe(true);
      expect(runs.some((branch) => branch.endsWith("/task-2"))).toBe(true);
      expect(git(root, "worktree", "list").split("\n")).toHaveLength(1);
      const store = openTaskStore(path.join(root, ".luseen"), "read");
      expect(store?.getTask(1)?.status).toBe("done");
      expect(store?.getTask(2)?.status).toBe("open");
      store?.close();
      const runId = runs[0]?.split("/")[2] ?? "";
      const runBranch = `luseen/auto/${runId}/run`;
      expect(git(root, "log", "--format=%s", runBranch)).not.toContain("#2");
      expect(readFileSync(path.join(root, ".luseen/auto", runId, "report.md"), "utf8")).toContain(
        "Outcome: interrupted",
      );
    }
  });
});

async function waitFor(check: () => boolean, timeoutMs = 20_000): Promise<void> {
  const started = Date.now();
  while (!check()) {
    if (Date.now() - started > timeoutMs) throw new Error("Timed out waiting");
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

describe("luseen auto answer", () => {
  const failing: FakeClaudeRule[] = [
    { match: "QA agent", times: 0, output: { result: "fail", failures: [], summary: "no" } },
    ...approving,
  ];

  /** A run that ended needing the user for task 1, and its run ID. */
  function blockedRun() {
    const root = project();
    const run = luseen([...base(root), "--json", "--max-attempts", "1"], environment(failing).env);
    expect(run.code, run.stderr).toBe(1);
    const parsed = JSON.parse(run.stdout) as { outcome: string; runBranch: string; report: string };
    expect(parsed.outcome).toBe("needs-you");
    const runId = parsed.runBranch.split("/")[2] ?? "";
    return { root, runId, report: parsed.report };
  }

  const runFiles = (root: string) =>
    readdirSync(path.join(root, AUTO_FOLDER), { recursive: true, encoding: "utf8" })
      .sort()
      .map((name) => {
        const file = path.join(root, AUTO_FOLDER, name);
        return statSync(file).isFile() ? `${name}:${readFileSync(file, "utf8")}` : name;
      });

  it("TC-AUTO-120, TC-AUTO-123: the answer is saved in the run that asked, with no Claude, and the next run acts on it", () => {
    const { root, runId, report } = blockedRun();
    expect(readFileSync(report, "utf8")).toContain('luseen auto answer 1 "<answer>"');
    const terminal = luseen([...base(project()), "--max-attempts", "1"], environment(failing).env);
    expect(terminal.code).toBe(1);
    expect(terminal.stdout).toContain('Answer with: luseen auto answer 1 "<answer>"');
    const branches = git(root, "branch", "--list");
    const worktrees = git(root, "worktree", "list");
    const quiet = environment(approving);
    const answered = luseen(["auto", "answer", "1", "Use a mock", "-C", root], quiet.env);
    expect(answered.code, answered.stderr).toBe(0);
    expect(answered.stdout.trim()).toBe(`Sent your answer to task #1 (run ${runId}).`);
    expect(existsSync(quiet.record)).toBe(false);
    expect(git(root, "branch", "--list")).toBe(branches);
    expect(git(root, "worktree", "list")).toBe(worktrees);
    const saved = path.join(root, AUTO_FOLDER, runId, RUN_ANSWERS_FOLDER, "task-1.json");
    expect(JSON.parse(readFileSync(saved, "utf8"))).toEqual({ answer: "Use a mock" });

    const next = environment(approving);
    const resumed = luseen([...base(root), "--json"], next.env);
    expect(resumed.code, resumed.stderr).toBe(0);
    const developer = readFileSync(next.record, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as { prompt: string })
      .find((call) => call.prompt.includes("developer agent"));
    expect(developer?.prompt).toContain("Use a mock");
  });

  it("TC-AUTO-122: no waiting question, an empty answer or one too long exits 2 and changes no run", () => {
    const { root } = blockedRun();
    const before = runFiles(root);
    const { env, record } = environment(approving);
    for (const [args, reason] of [
      [["5", "Yes"], "No automated run has a question waiting for task #5."],
      [["1", ""], `An answer needs 1 to ${ANSWER_MAX_CHARS} characters.`],
      [["1", "x".repeat(ANSWER_MAX_CHARS + 1)], `An answer needs 1 to ${ANSWER_MAX_CHARS} characters.`],
    ] as const) {
      const result = luseen(["auto", "answer", ...args, "-C", root], env);
      expect(result.code, reason).toBe(2);
      expect(result.stderr, reason).toContain(reason);
    }
    expect(runFiles(root)).toEqual(before);
    expect(existsSync(record)).toBe(false);
  });
});
