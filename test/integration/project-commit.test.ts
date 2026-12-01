/** Committing the project before `luseen auto`, on real Git repositories (spec: automated-mode FR-AUTO-043 to FR-AUTO-045). */
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { confirm } from "@clack/prompts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { commitProject, previewProjectCommit } from "../../src/adapters/git/commit-project.js";
import { readRepositoryState } from "../../src/adapters/git/run-branches.js";
import { openTaskStore } from "../../src/adapters/storage/task-store.js";
import { runAutoCommand, type AutoOptions } from "../../src/cli/auto-command.js";
import { AUTO_REQUIRED_SKILLS } from "../../src/core/constants/agents.js";
import { LOCAL_FILES_HEADER, PROJECT_COMMIT_MESSAGE } from "../../src/core/constants/git.js";
import { exitCodeFor, UncommittedProjectError } from "../../src/core/errors.js";
import { agentHarness, makeTempFolder, writeProject, type FakeClaudeRule } from "../support/helpers.js";

vi.mock("@clack/prompts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@clack/prompts")>()),
  confirm: vi.fn(),
  select: vi.fn(),
  multiselect: vi.fn(),
  text: vi.fn(),
}));
const confirmMock = vi.mocked(confirm);

const isTty = process.stdin.isTTY;
beforeEach(() => {
  process.stdin.isTTY = false;
});
afterEach(() => {
  process.stdin.isTTY = isTty;
  vi.resetAllMocks();
});

function git(root: string, ...args: string[]): { readonly ok: boolean; readonly out: string } {
  const result = spawnSync("git", args, { cwd: root, encoding: "utf8" });
  return { ok: result.status === 0, out: result.stdout.trim() };
}

const SKILLS = Object.fromEntries(
  AUTO_REQUIRED_SKILLS.map((skill) => [`.claude/skills/${skill}/SKILL.md`, `# ${skill}\n`]),
);

/** A project with the skills and roadmap 1 with one task, in a repository with no commit. */
function uncommitted(files: Record<string, string> = {}, options: { identity?: boolean } = {}): string {
  const root = makeTempFolder();
  writeProject(root, { "README.md": "# App\n", ".luseen/sdd/README.md": "# Specs\n", ...SKILLS, ...files });
  git(root, "init", "-q", "-b", "main");
  if (options.identity !== false) {
    git(root, "config", "user.email", "dev@example.com");
    git(root, "config", "user.name", "Dev");
  }
  const store = openTaskStore(path.join(root, ".luseen"), "create");
  store?.savePlan({
    roadmap: { title: "Launch", goal: "Ship" },
    milestones: [
      {
        title: "M1",
        goal: "",
        tasks: [{ key: "a", title: "Task a", description: "", spec: null, dependsOn: [] }],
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

function auto(root: string, harness: ReturnType<typeof agentHarness>, options: Partial<AutoOptions> = {}) {
  return runAutoCommand(
    { dir: root, roadmap: 1, developers: 1, timeoutMinutes: 30, yes: true, model: "haiku", effort: "low", ...options },
    harness.context,
  );
}

const committedFiles = (root: string) => git(root, "ls-tree", "-r", "--name-only", "main").out.split("\n");
const commitCount = (root: string) => Number(git(root, "rev-list", "--count", "main").out || "0");

describe("committing the project for luseen auto", () => {
  it("TC-AUTO-067: in a terminal, yes commits the project once, then shows the plan and runs", async () => {
    const root = uncommitted();
    process.stdin.isTTY = true;
    confirmMock.mockResolvedValueOnce(true).mockResolvedValueOnce(true);
    const harness = agentHarness({ rules: approving });
    expect(await auto(root, harness, { yes: false })).toBe(0);
    expect(confirmMock.mock.calls.map(([question]) => question.message)).toEqual([
      "Commit the project now?",
      "Start the automated run?",
    ]);
    expect(harness.output.err).toMatch(/Committing the project would commit \d+ files\./);
    expect(commitCount(root)).toBe(1);
    expect(git(root, "log", "-1", "--format=%s", "main").out).toBe(PROJECT_COMMIT_MESSAGE);
    expect(git(root, "branch", "--show-current").out).toBe("main");
    expect(harness.output.err).toContain("Roadmap #1: Launch");
    expect(harness.output.out).toContain("#1 Task a: done");
  });

  it("TC-AUTO-068: in a terminal, no exits 2 with the no-commit message, and nothing is made", async () => {
    const root = uncommitted();
    process.stdin.isTTY = true;
    confirmMock.mockResolvedValueOnce(false);
    const harness = agentHarness({ rules: approving });
    const error = await auto(root, harness, { yes: false }).catch((caught: unknown) => caught);
    expect(exitCodeFor(error)).toBe(2);
    expect((error as Error).message).toContain("The repository has no commits yet.");
    expect(git(root, "rev-parse", "--verify", "HEAD").ok).toBe(false);
    expect(git(root, "ls-files").out).toBe("");
    expect(existsSync(path.join(root, ".gitignore"))).toBe(false);
    expect(existsSync(path.join(root, ".luseen/.gitignore"))).toBe(false);
    expect(existsSync(path.join(root, ".luseen/auto"))).toBe(false);
    expect(harness.calls()).toEqual([]);
  });

  it("TC-AUTO-070: another failed check is reported first, and no commit is made", async () => {
    const root = uncommitted();
    const harness = agentHarness({ rules: approving, withClaude: false });
    const error = await auto(root, harness, { commit: true }).catch((caught: unknown) => caught);
    expect(exitCodeFor(error)).toBe(2);
    expect((error as Error).message).toContain("Install Claude Code");
    expect(git(root, "rev-parse", "--verify", "HEAD").ok).toBe(false);
    expect(existsSync(path.join(root, ".luseen/.gitignore"))).toBe(false);
  });

  it("TC-AUTO-071: a dry run never commits, even with --commit, and says committing fixes it", async () => {
    const root = uncommitted();
    const harness = agentHarness({ rules: approving });
    const error = await auto(root, harness, { dryRun: true, commit: true, json: true }).catch(
      (caught: unknown) => caught,
    );
    expect(error).toBeInstanceOf(UncommittedProjectError);
    expect((error as UncommittedProjectError).fix).toBe("commit");
    expect(exitCodeFor(error)).toBe(2);
    expect(git(root, "rev-parse", "--verify", "HEAD").ok).toBe(false);
    expect(git(root, "ls-files").out).toBe("");
    expect(existsSync(path.join(root, ".gitignore"))).toBe(false);
    expect(existsSync(path.join(root, ".luseen/.gitignore"))).toBe(false);
  });

  it("TC-AUTO-072: secrets, local settings and luseen's local files stay out; shared project files are committed", async () => {
    const root = uncommitted({
      ".env": "KEY=1\n",
      ".env.example": "KEY=\n",
      "certs/server.pem": "pem\n",
      ".claude/settings.local.json": "{}\n",
      ".claude/settings.json": "{}\n",
      ".mcp.json": "{}\n",
      ".luseen/tasks.db-wal": "wal\n",
      ".luseen/reviews/gui/review.md": "# Review\n",
      "src/index.ts": "export {};\n",
    });
    const harness = agentHarness({ rules: approving });
    expect(await auto(root, harness, { commit: true })).toBe(0);
    const files = committedFiles(root);
    for (const file of [
      ".gitignore",
      ".luseen/.gitignore",
      ".env.example",
      ".claude/settings.json",
      ".mcp.json",
      "src/index.ts",
    ])
      expect(files, file).toContain(file);
    for (const file of [
      ".env",
      "certs/server.pem",
      ".claude/settings.local.json",
      ".luseen/tasks.db",
      ".luseen/tasks.db-wal",
      ".luseen/reviews/gui/review.md",
    ])
      expect(files, file).not.toContain(file);
    const ignore = readFileSync(path.join(root, ".gitignore"), "utf8");
    expect(ignore).toBe(`${LOCAL_FILES_HEADER}\n/.claude/settings.local.json\n/.env\n/certs/server.pem\n`);
    expect(readFileSync(path.join(root, ".luseen/.gitignore"), "utf8")).toBe(
      "tasks.db\ntasks.db-journal\ntasks.db-wal\ntasks.db-shm\nreviews/\n",
    );
    expect(harness.output.err).toContain(
      "Kept out of Git, in .gitignore: .claude/settings.local.json, .env, certs/server.pem.",
    );
  });

  it("TC-AUTO-073: tracked files stay tracked, other ignore lines stay, and luseen's lines aren't added twice", async () => {
    const root = uncommitted({ ".env": "KEY=1\n", ".gitignore": "node_modules/\n", "src/app.ts": "a\n" });
    git(root, "add", "-A");
    git(root, "commit", "-q", "-m", "start");
    writeProject(root, { "src/app.ts": "changed\n", ".env.local": "KEY=2\n" });
    const environment = agentHarness().environment;

    await commitProject(root, environment);
    writeProject(root, { "src/app.ts": "changed again\n" });
    await commitProject(root, environment);

    const tracked = git(root, "ls-files").out.split("\n");
    expect(tracked).toContain(".luseen/tasks.db");
    expect(tracked).toContain(".env");
    expect(tracked).not.toContain(".env.local");
    expect(readFileSync(path.join(root, ".gitignore"), "utf8")).toBe(
      `node_modules/\n\n${LOCAL_FILES_HEADER}\n/.env.local\n`,
    );
    expect(readFileSync(path.join(root, ".luseen/.gitignore"), "utf8").split("\n").filter(Boolean)).toHaveLength(5);
    expect(commitCount(root)).toBe(3);
    expect(git(root, "status", "--porcelain").out).toBe("");
  });

  it("TC-AUTO-074: with no Git identity, the commit uses luseen's run identity, says so, and changes no config", async () => {
    const root = uncommitted({}, { identity: false });
    const home = makeTempFolder();
    const globalConfig = path.join(home, "gitconfig");
    writeFileSync(globalConfig, "");
    const configBefore = readFileSync(path.join(root, ".git/config"), "utf8");
    const harness = agentHarness({
      rules: approving,
      env: { HOME: home, GIT_CONFIG_GLOBAL: globalConfig, GIT_CONFIG_NOSYSTEM: "1" },
    });
    expect(await auto(root, harness, { commit: true })).toBe(0);
    const first = git(root, "rev-list", "--max-parents=0", "main").out;
    expect(git(root, "log", "-1", "--format=%an <%ae>", first).out).toBe("luseen <luseen@localhost>");
    expect(harness.output.err).toContain(
      "Git has no user name or email, so the commit is by luseen <luseen@localhost>",
    );
    expect(readFileSync(path.join(root, ".git/config"), "utf8")).toBe(configBefore);
    expect(readFileSync(globalConfig, "utf8")).toBe("");
  });

  it("TC-AUTO-075: when Git refuses, the error holds its reason, no commit exists and the index is as before", async () => {
    const root = uncommitted();
    mkdirSync(path.join(root, ".git/hooks"), { recursive: true });
    writeFileSync(path.join(root, ".git/hooks/pre-commit"), "#!/bin/sh\necho 'the hook says no' >&2\nexit 1\n");
    chmodSync(path.join(root, ".git/hooks/pre-commit"), 0o755);
    const harness = agentHarness({ rules: approving });
    const error = await auto(root, harness, { commit: true }).catch((caught: unknown) => caught);
    expect((error as Error).message).toContain("the hook says no");
    expect(exitCodeFor(error)).toBe(2);
    expect(git(root, "rev-parse", "--verify", "HEAD").ok).toBe(false);
    expect(git(root, "diff", "--cached", "--name-only").out).toBe("");
    expect(harness.calls()).toEqual([]);
  });

  it("QA run 1 (DEF-2): secret files whose names are special in .gitignore are really kept out", async () => {
    const root = uncommitted({ "#odd.pem": "a\n", "[x].pem": "b\n", "x.pem": "c\n" });
    const commit = await commitProject(root, agentHarness().environment);
    const files = committedFiles(root);
    for (const file of ["#odd.pem", "[x].pem", "x.pem"]) {
      expect(commit.keptOut, file).toContain(file);
      expect(files, file).not.toContain(file);
    }
    expect(git(root, "status", "--porcelain").out).toBe("");
  });

  it("QA run 1 (DEF-4): a project in a subfolder commits only itself, and keeps its ignore lines in its own folder", async () => {
    const repo = makeTempFolder();
    git(repo, "init", "-q", "-b", "main");
    git(repo, "config", "user.email", "dev@example.com");
    git(repo, "config", "user.name", "Dev");
    writeProject(repo, {
      "other/unrelated.txt": "x\n",
      "other/.env": "KEY=1\n",
      "app/src/a.ts": "a\n",
      "app/.env": "KEY=2\n",
    });
    const commit = await commitProject(path.join(repo, "app"), agentHarness().environment);
    expect(commit.keptOut).toEqual([".env"]);
    expect(committedFiles(repo).sort()).toEqual(["app/.gitignore", "app/src/a.ts"]);
    expect(readFileSync(path.join(repo, "app/.gitignore"), "utf8")).toBe(`${LOCAL_FILES_HEADER}\n/.env\n`);
    expect(existsSync(path.join(repo, ".gitignore"))).toBe(false);
  });

  it("QA run 2 (DEF-5): files the user staged outside the project stay staged and out of the commit", async () => {
    const repo = makeTempFolder();
    git(repo, "init", "-q", "-b", "main");
    git(repo, "config", "user.email", "dev@example.com");
    git(repo, "config", "user.name", "Dev");
    writeProject(repo, { "other/x.txt": "x\n", "app/a.ts": "a\n" });
    git(repo, "add", "other/x.txt");
    const commit = await commitProject(path.join(repo, "app"), agentHarness().environment);
    expect(commit.files).toEqual(["a.ts"]);
    expect(committedFiles(repo)).toEqual(["app/a.ts"]);
    expect(git(repo, "diff", "--cached", "--name-only").out).toBe("other/x.txt");
  });

  it("Code review run 1: a repository inside the project, such as a worktree, isn't committed", async () => {
    const root = uncommitted({ "src/a.ts": "a\n" });
    const nested = path.join(root, ".claude/worktrees/agent-1");
    mkdirSync(nested, { recursive: true });
    git(nested, "init", "-q");
    writeFileSync(path.join(nested, "file.txt"), "x\n");
    const preview = await previewProjectCommit(root, { environment: agentHarness().environment });
    expect(preview.files.some((file) => file.startsWith(".claude/worktrees"))).toBe(false);
    const commit = await commitProject(root, agentHarness().environment);
    expect(commit.files.some((file) => file.startsWith(".claude/worktrees"))).toBe(false);
    expect(committedFiles(root).some((file) => file.startsWith(".claude/worktrees"))).toBe(false);
    expect(committedFiles(root)).toContain("src/a.ts");
  });

  it("QA run 4: a Git worktree of the project itself, inside it, isn't committed and its files aren't counted", async () => {
    const root = uncommitted({ "src/a.ts": "a\n" });
    git(root, "add", "-A");
    git(root, "commit", "-q", "-m", "start");
    writeProject(root, { "src/b.ts": "b\n" });
    expect(git(root, "worktree", "add", "-q", "-b", "agent-1", ".claude/worktrees/agent-1").ok).toBe(true);
    writeFileSync(path.join(root, ".claude/worktrees/agent-1/new.txt"), "x\n");
    const preview = await previewProjectCommit(root, { environment: agentHarness().environment });
    expect(preview.files).toContain("src/b.ts");
    expect(preview.files.some((file) => file.startsWith(".claude/worktrees"))).toBe(false);
    const commit = await commitProject(root, agentHarness().environment);
    expect([...commit.files].sort()).toEqual([...preview.files].sort());
    expect(committedFiles(root).some((file) => file.startsWith(".claude/worktrees"))).toBe(false);
    expect(git(root, "worktree", "list").out).toContain("agent-1");
  });

  it("QA run 1 (DEF-4): when a hook refuses silently, the .gitignore files are put back and the error says so", async () => {
    const root = uncommitted({ ".env": "KEY=1\n", ".gitignore": "node_modules/\n" });
    writeFileSync(path.join(root, ".git/hooks/pre-commit"), "#!/bin/sh\nexit 1\n");
    chmodSync(path.join(root, ".git/hooks/pre-commit"), 0o755);
    const error = await commitProject(root, agentHarness().environment).catch((caught: unknown) => caught);
    expect((error as Error).message).toContain("it gave no reason. A Git hook may have stopped it without a message.");
    expect(readFileSync(path.join(root, ".gitignore"), "utf8")).toBe("node_modules/\n");
    expect(existsSync(path.join(root, ".luseen/.gitignore"))).toBe(false);
    expect(git(root, "diff", "--cached", "--name-only").out).toBe("");
  });

  it("QA run 1: changes to a tracked task database's side files don't count as uncommitted changes (FR-AUTO-003)", async () => {
    const root = uncommitted({ ".luseen/tasks.db-wal": "a\n", ".luseen/tasks.db-shm": "a\n" });
    git(root, "add", "-A");
    git(root, "commit", "-q", "-m", "start");
    writeProject(root, { ".luseen/tasks.db-wal": "b\n", ".luseen/tasks.db-shm": "b\n" });
    const state = await readRepositoryState(root, { environment: agentHarness().environment });
    expect(state.hasTrackedChanges).toBe(false);
    writeProject(root, { "README.md": "# Changed\n" });
    expect((await readRepositoryState(root, { environment: agentHarness().environment })).hasTrackedChanges).toBe(true);
  });

  it("TC-GIT-028: committing the project stages and commits once, with no config, remote or push", async () => {
    const root = uncommitted();
    const bin = makeTempFolder();
    const record = path.join(bin, "commands.txt");
    const realGit = spawnSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).stdout.trim();
    writeFileSync(path.join(bin, "git"), `#!/bin/sh\necho "$*" >> "${record}"\nexec "${realGit}" "$@"\n`);
    chmodSync(path.join(bin, "git"), 0o755);
    const environment = { ...agentHarness().environment, PATH: `${bin}:/usr/bin:/bin` };
    const commit = await commitProject(root, environment);
    expect(commit.commit).not.toBeNull();
    const subcommands = readFileSync(record, "utf8")
      .trim()
      .split("\n")
      .map((line) => line.split(" ").find((word, index, words) => !word.startsWith("-") && words[index - 1] !== "-c"));
    expect(subcommands).toContain("add");
    expect(subcommands.filter((name) => name === "commit")).toHaveLength(1);
    for (const forbidden of ["config", "remote", "push"]) expect(subcommands).not.toContain(forbidden);
  });
});
