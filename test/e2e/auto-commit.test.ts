/** `luseen auto --commit` through the built binary, with a scripted fake `claude` (spec: automated-mode FR-AUTO-043). */
import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { openTaskStore } from "../../src/adapters/storage/task-store.js";
import { AUTO_REQUIRED_SKILLS } from "../../src/core/constants/agents.js";
import { PROJECT_COMMIT_MESSAGE } from "../../src/core/constants/git.js";
import { makeTempFolder, writeProject, type FakeClaudeRule } from "../support/helpers.js";

const REPO = fileURLToPath(new URL("../..", import.meta.url));

function git(root: string, ...args: string[]): string {
  return spawnSync("git", args, { cwd: root, encoding: "utf8" }).stdout.trim();
}

const approving: FakeClaudeRule[] = [
  { match: "developer agent", times: 0 },
  { match: "QA agent", times: 0, output: { result: "pass", failures: [], summary: "ok" } },
  { match: "reviewing a spec change", times: 0, output: { verdict: "approve", feedback: "" } },
  { match: "reviewing finished work", times: 0, output: { verdict: "approve", feedback: "", requirementIds: [] } },
];

function environment(): NodeJS.ProcessEnv {
  const bin = makeTempFolder();
  symlinkSync(process.execPath, path.join(bin, "node"));
  copyFileSync(path.join(REPO, "test/fixtures/fake-claude/claude"), path.join(bin, "claude"));
  chmodSync(path.join(bin, "claude"), 0o755);
  const work = makeTempFolder();
  writeFileSync(path.join(work, "script.json"), JSON.stringify(approving));
  const home = makeTempFolder();
  return {
    PATH: `${bin}:/usr/bin:/bin`,
    HOME: home,
    XDG_CONFIG_HOME: path.join(home, "c"),
    FAKE_CLAUDE_SCRIPT: path.join(work, "script.json"),
    FAKE_CLAUDE_RECORD: path.join(work, "calls.jsonl"),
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

/** The skills and roadmap 1 with one task, committed, then changed by `state` into one that isn't. */
function project(state: "no repository" | "no commit" | "tracked change" | "skills not committed"): string {
  const root = makeTempFolder();
  writeProject(root, { "src/app.txt": "app\n", ".luseen/sdd/README.md": "# Specs\n" });
  const store = openTaskStore(path.join(root, ".luseen"), "create");
  store?.savePlan({
    roadmap: { title: "Launch", goal: "Ship" },
    milestones: [
      { title: "M", goal: "", tasks: [{ key: "t1", title: "Task 1", description: "", spec: null, dependsOn: [] }] },
    ],
  });
  store?.close();
  if (state !== "no repository") {
    git(root, "init", "-q", "-b", "main");
    git(root, "config", "user.email", "dev@example.com");
    git(root, "config", "user.name", "Dev");
  }
  if (state === "tracked change" || state === "skills not committed") {
    git(root, "add", "-A");
    git(root, "commit", "-q", "-m", "start");
  }
  const skills = Object.fromEntries(
    AUTO_REQUIRED_SKILLS.map((skill) => [`.claude/skills/${skill}/SKILL.md`, `# ${skill}\n`]),
  );
  writeProject(root, skills);
  if (state === "tracked change") {
    git(root, "add", "-A");
    git(root, "commit", "-q", "-m", "skills");
    writeProject(root, { "src/app.txt": "changed\n" });
  }
  return root;
}

function gitFolders(root: string): string[] {
  return readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isDirectory() && entry.name === ".git")
    .map((entry) => path.relative(root, path.join(entry.parentPath, entry.name)));
}

const STATES = ["no repository", "no commit", "tracked change", "skills not committed"] as const;
const base = (root: string): string[] => ["auto", "-C", root, "--roadmap", "1", "--yes"];

describe("luseen auto --commit", () => {
  it("TC-AUTO-069: each uncommitted project is committed with --commit and runs; without it, exit 2 naming --commit", () => {
    for (const state of STATES) {
      const refused = project(state);
      const env = environment();
      const plain = luseen(base(refused), env);
      expect(plain.code, state).toBe(2);
      expect(plain.stderr, state).toContain("--commit");
      const json = luseen([...base(refused), "--json"], env);
      expect(json.code, state).toBe(2);
      expect(JSON.parse(json.stdout.trim()), state).toMatchObject({ status: "error", exitCode: 2, fix: "commit" });
      expect(git(refused, "log", "--format=%s"), state).not.toContain(PROJECT_COMMIT_MESSAGE);

      const root = project(state);
      const result = luseen([...base(root), "--commit"], env);
      expect(result.code, `${state}: ${result.stderr}`).toBe(0);
      const branch = git(root, "branch", "--show-current");
      expect(git(root, "log", "-1", "--format=%s", branch), state).toBe(PROJECT_COMMIT_MESSAGE);
      expect(gitFolders(root), state).toEqual([".git"]);
      expect(result.stdout, state).toContain("#1 Task 1: done");
      rmSync(root, { recursive: true, force: true });
    }
  });
});
