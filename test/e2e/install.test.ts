/** `luseen install`, `luseen uninstall` and the terminal's look, against the built binary and a fake `claude`. */
import { spawn } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  symlinkSync,
  writeFileSync,
  lstatSync,
} from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { makeTempFolder, writeProject } from "../support/helpers.js";
import { isPseudoTerminalAvailable, KEYS, startInTerminal } from "../support/terminal.js";

const REPO = fileURLToPath(new URL("../..", import.meta.url));
const BIN = path.join(REPO, "bin/luseen.js");
const FAKE = path.join(REPO, "test/fixtures/fake-claude/claude");
const { version } = JSON.parse(readFileSync(path.join(REPO, "package.json"), "utf8")) as { version: string };
const SLOW = 60_000;

/** A machine: an empty HOME, a PATH with the fake `claude` (and Git unless left out), and a folder to run in. */
function machine(options: { readonly withGit?: boolean; readonly withClaude?: boolean } = {}) {
  const home = makeTempFolder();
  const bin = makeTempFolder();
  symlinkSync(process.execPath, path.join(bin, "node"));
  if (options.withClaude !== false) {
    copyFileSync(FAKE, path.join(bin, "claude"));
    chmodSync(path.join(bin, "claude"), 0o755);
  }
  if (options.withGit !== false) symlinkSync("/usr/bin/git", path.join(bin, "git"));
  const record = path.join(makeTempFolder(), "calls.jsonl");
  const cwd = makeTempFolder();
  writeProject(cwd, { "notes.txt": "the current folder\n" });
  const env: Record<string, string> = {
    PATH: bin,
    HOME: home,
    XDG_CONFIG_HOME: path.join(home, ".config"),
    FAKE_CLAUDE_RECORD: record,
  };
  const calls = (): string[][] =>
    existsSync(record)
      ? readFileSync(record, "utf8")
          .split("\n")
          .filter(Boolean)
          .map((line) => (JSON.parse(line) as { args: string[] }).args)
      : [];
  const mcpCalls = (): string[] =>
    calls()
      .filter((args) => args[0] === "mcp")
      .map((args) => args.join(" "));
  const claudeMd = path.join(home, ".claude", "CLAUDE.md");
  const settingsFile = path.join(home, ".claude.json");
  const run = (args: readonly string[], extraEnv: Record<string, string> = {}) =>
    new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve) => {
      const child = spawn(process.execPath, [BIN, ...args], {
        cwd,
        env: { ...env, ...extraEnv },
        stdio: ["ignore", "pipe", "pipe"],
      });
      let stdout = "";
      let stderr = "";
      child.stdout.on("data", (data: Buffer) => (stdout += data.toString()));
      child.stderr.on("data", (data: Buffer) => (stderr += data.toString()));
      child.on("close", (code) => {
        resolve({ code, stdout, stderr });
      });
    });
  const terminal = (args: readonly string[], folder = cwd) =>
    startInTerminal([process.execPath, BIN, ...args], { cwd: folder, env });
  const serverOf = (): unknown =>
    existsSync(settingsFile)
      ? (JSON.parse(readFileSync(settingsFile, "utf8")) as { mcpServers?: Record<string, unknown> }).mcpServers?.luseen
      : undefined;
  const setServer = (command: string, args: readonly string[]): void => {
    writeFileSync(settingsFile, JSON.stringify({ mcpServers: { luseen: { type: "stdio", command, args, env: {} } } }));
  };
  const saveModel = (model: string, effort: string): void => {
    mkdirSync(path.join(home, ".config", "luseen"), { recursive: true });
    writeFileSync(path.join(home, ".config", "luseen", "config.json"), JSON.stringify({ model, effort }));
  };
  return { home, cwd, env, run, terminal, calls, mcpCalls, claudeMd, settingsFile, serverOf, setServer, saveModel };
}

const ADD = `mcp add --scope user luseen -- npx -y luseen@${version} mcp`;
const REMOVE = "mcp remove --scope user luseen";
/** The rail's characters, spinner frames and ANSI escapes, none of which plain output may hold (FR-ONB-014). */
const RAIL_MARKS = /[◇│┌└◒◐◓◑■]|\u001b\[/;

function listing(folder: string): string[] {
  return readdirSync(folder, { recursive: true, encoding: "utf8" }).sort();
}

describe("luseen install", () => {
  it(
    "TC-ONB-001: installs with --yes --json, adds the server and the section, and leaves the current folder alone",
    async () => {
      const test = machine();
      const before = listing(test.cwd);
      const result = await test.run(["install", "--yes", "--json"]);
      expect(result.code, result.stderr).toBe(0);
      const json = JSON.parse(result.stdout) as Record<string, unknown>;
      expect(json).toMatchObject({
        status: "installed",
        model: "sonnet",
        effort: "medium",
        mcpServer: "added",
        globalSection: "added",
      });
      expect(String(json["path"]).endsWith(path.join(".claude", "CLAUDE.md"))).toBe(true);
      expect(test.mcpCalls()).toEqual([ADD]);
      expect(readFileSync(test.claudeMd, "utf8")).toContain("<!-- luseen:global:start -->");
      expect(listing(test.cwd)).toEqual(before);
      expect(test.calls().some((args) => args[0] === "-p")).toBe(false);
    },
    SLOW,
  );

  it(
    "TC-ONB-002: an old Node.js, no claude, or no login exits 2 naming the fix, before changing anything",
    async () => {
      const noClaude = machine({ withClaude: false });
      const missing = await noClaude.run(["install", "--yes"]);
      expect(missing.code).toBe(2);
      expect(missing.stderr).toContain("npm i -g @anthropic-ai/claude-code");
      expect(listing(noClaude.home)).toEqual([]);

      const loggedOut = machine();
      const result = await loggedOut.run(["install", "--yes"], { FAKE_CLAUDE_LOGGED_OUT: "1" });
      expect(result.code).toBe(2);
      expect(result.stderr).toContain("claude auth login");
      expect(loggedOut.mcpCalls()).toEqual([]);
      expect(listing(loggedOut.home)).toEqual([]);
      // The Node.js case is in test/integration/install.test.ts, where the version can be given.
    },
    SLOW,
  );

  it(
    "TC-ONB-003: no git on the PATH is only a warning",
    async () => {
      const test = machine({ withGit: false });
      const result = await test.run(["install", "--yes"]);
      expect(result.code, result.stderr).toBe(0);
      expect(result.stderr).toMatch(/Warning:.*Git isn't installed/);
    },
    SLOW,
  );

  it(
    "TC-ONB-005: with --yes and --model, it saves that model, keeping the saved reasoning level",
    async () => {
      const test = machine();
      test.saveModel("haiku", "low");
      const result = await test.run(["install", "--yes", "--model", "sonnet", "--json"]);
      expect(result.code, result.stderr).toBe(0);
      expect(JSON.parse(result.stdout)).toMatchObject({ model: "sonnet", effort: "low" });
      const list = await test.run(["model", "--list", "--json"]);
      expect(JSON.parse(list.stdout)).toMatchObject({ current: { model: "sonnet", effort: "low" } });
    },
    SLOW,
  );

  it(
    "TC-ONB-006: an older luseen server is removed, then added at this version",
    async () => {
      const test = machine();
      test.setServer("npx", ["-y", "luseen@0.0.1", "mcp"]);
      const result = await test.run(["install", "--yes", "--json"]);
      expect(result.code, result.stderr).toBe(0);
      expect(test.mcpCalls()).toEqual([REMOVE, ADD]);
      expect(JSON.parse(result.stdout)).toMatchObject({ mcpServer: "updated" });
      expect(test.serverOf()).toMatchObject({ command: "npx", args: ["-y", `luseen@${version}`, "mcp"] });
    },
    SLOW,
  );

  it(
    "TC-ONB-007: a luseen server that isn't luseen's is left alone, with a warning naming its command",
    async () => {
      const test = machine();
      test.setServer("node", ["my-server.js"]);
      const result = await test.run(["install", "--yes", "--json"]);
      expect(result.code, result.stderr).toBe(0);
      expect(test.mcpCalls()).toEqual([]);
      expect(JSON.parse(result.stdout)).toMatchObject({ mcpServer: "foreign" });
      expect(result.stderr).toContain("node my-server.js");
    },
    SLOW,
  );

  it(
    "TC-ONB-008: a failed claude mcp add exits 1 with its output, after saving the model, without the section",
    async () => {
      const test = machine();
      const result = await test.run(["install", "--yes"], { FAKE_CLAUDE_MCP_FAIL: "boom" });
      expect(result.code).toBe(1);
      expect(result.stderr).toContain("boom");
      expect(result.stderr).not.toContain("unexpected");
      expect(existsSync(path.join(test.home, ".config", "luseen", "config.json"))).toBe(true);
      expect(existsSync(test.claudeMd)).toBe(false);
    },
    SLOW,
  );

  it(
    "TC-ONB-010: a symlinked CLAUDE.md stays a link, and its target gets the section",
    async () => {
      const test = machine();
      const target = path.join(makeTempFolder(), "shared-claude.md");
      writeFileSync(target, "# Shared rules\n");
      mkdirSync(path.dirname(test.claudeMd), { recursive: true });
      symlinkSync(target, test.claudeMd);
      const result = await test.run(["install", "--yes"]);
      expect(result.code, result.stderr).toBe(0);
      expect(lstatSync(test.claudeMd).isSymbolicLink()).toBe(true);
      expect(readFileSync(target, "utf8")).toMatch(/^# Shared rules\n\n<!-- luseen:global:start -->/);
    },
    SLOW,
  );

  it(
    "TC-ONB-012: a second install changes nothing and reports each item as unchanged",
    async () => {
      const test = machine();
      expect((await test.run(["install", "--yes"])).code).toBe(0);
      const before = statSync(test.claudeMd).mtimeMs;
      const bytes = readFileSync(test.claudeMd, "utf8");
      const settings = readFileSync(test.settingsFile, "utf8");
      const again = await test.run(["install", "--yes", "--json"]);
      expect(again.code, again.stderr).toBe(0);
      expect(JSON.parse(again.stdout)).toMatchObject({ mcpServer: "unchanged", globalSection: "unchanged" });
      expect(readFileSync(test.claudeMd, "utf8")).toBe(bytes);
      expect(statSync(test.claudeMd).mtimeMs).toBe(before);
      expect(readFileSync(test.settingsFile, "utf8")).toBe(settings);
      expect(test.mcpCalls()).toEqual([ADD]);
    },
    SLOW,
  );
});

describe("luseen uninstall", () => {
  it(
    "TC-ONB-013: removes the section and its blank line, keeps the user's text, and removes the server",
    async () => {
      const test = machine();
      const user = "# My rules\n\nBe brief.\n";
      mkdirSync(path.dirname(test.claudeMd), { recursive: true });
      writeFileSync(test.claudeMd, user);
      expect((await test.run(["install", "--yes"])).code).toBe(0);
      const result = await test.run(["uninstall", "--yes"]);
      expect(result.code, result.stderr).toBe(0);
      expect(readFileSync(test.claudeMd, "utf8")).toBe(user);
      expect(test.mcpCalls()).toEqual([ADD, REMOVE]);
      expect(test.serverOf()).toBeUndefined();
      expect(result.stdout).toContain("Removed luseen from Claude Code");
    },
    SLOW,
  );

  it(
    "TC-ONB-014: a foreign server is kept; with nothing installed it says so and exits 0",
    async () => {
      const test = machine();
      test.setServer("node", ["my-server.js"]);
      const foreign = await test.run(["uninstall", "--yes"]);
      expect(foreign.code, foreign.stderr).toBe(0);
      expect(test.mcpCalls()).toEqual([]);
      expect(test.serverOf()).toMatchObject({ command: "node" });
      expect(foreign.stdout).toContain("Nothing to remove");

      const empty = machine();
      const nothing = await empty.run(["uninstall", "--yes"]);
      expect(nothing.code).toBe(0);
      expect(nothing.stdout).toContain("Nothing to remove: luseen isn't installed for Claude Code.");
    },
    SLOW,
  );

  it(
    "TC-ONB-015: --json without --yes exits 2 changing nothing",
    async () => {
      const test = machine();
      expect((await test.run(["install", "--yes"])).code).toBe(0);
      const bytes = readFileSync(test.claudeMd, "utf8");
      const result = await test.run(["uninstall", "--json"]);
      expect(result.code).toBe(2);
      expect(JSON.parse(result.stdout)).toMatchObject({ status: "error", exitCode: 2 });
      expect(readFileSync(test.claudeMd, "utf8")).toBe(bytes);
      expect(test.mcpCalls()).toEqual([ADD]);
    },
    SLOW,
  );

  it.skipIf(!isPseudoTerminalAvailable)(
    "TC-ONB-015: in a terminal it asks with default no, and Enter changes nothing",
    async () => {
      const test = machine();
      expect((await test.run(["install", "--yes"])).code).toBe(0);
      const bytes = readFileSync(test.claudeMd, "utf8");
      const terminal = test.terminal(["uninstall"]);
      await terminal.waitFor("Remove luseen from Claude Code? Projects keep their own setup.");
      expect(terminal.screen()).toMatch(/○ Yes \/ ● No/);
      await terminal.press(KEYS.enter);
      expect(await terminal.exited).toBe(0);
      expect(terminal.screen()).toContain("Nothing was removed.");
      expect(readFileSync(test.claudeMd, "utf8")).toBe(bytes);
      expect(test.mcpCalls()).toEqual([ADD]);
    },
    SLOW,
  );
});

describe("luseen doctor", () => {
  it(
    "TC-ONB-016: reports the install as warnings naming npx luseen install, then as ok",
    async () => {
      const test = machine();
      const checksOf = async () =>
        (
          JSON.parse((await test.run(["doctor", "--json"])).stdout) as {
            checks: { name: string; state: string; fix?: string }[];
          }
        ).checks.filter((check) => check.name.startsWith("Claude Code "));
      const before = await checksOf();
      expect(before.map((check) => check.state)).toEqual(["warning", "warning"]);
      expect(before.every((check) => check.fix?.includes("npx luseen install"))).toBe(true);
      expect((await test.run(["install", "--yes"])).code).toBe(0);
      const after = await checksOf();
      expect(after.map((check) => check.state)).toEqual(["passed", "passed"]);
      expect(JSON.stringify(after)).toContain(`npx -y luseen@${version} mcp`);
    },
    SLOW,
  );

  it(
    "TC-ONB-016: a Claude Code file that can't be read is a warning, not a failed doctor run",
    async () => {
      const test = machine();
      mkdirSync(path.join(test.home, ".claude", "CLAUDE.md"), { recursive: true });
      mkdirSync(path.join(test.home, ".claude.json"), { recursive: true });
      const result = await test.run(["doctor", "--json"]);
      const checks = (
        JSON.parse(result.stdout) as { checks: { name: string; state: string; detail: string }[] }
      ).checks.filter((check) => check.name.startsWith("Claude Code "));
      expect(checks.map((check) => check.state)).toEqual(["warning", "warning"]);
      expect(checks[0]?.detail).toContain("can't be read");
    },
    SLOW,
  );
});

describe("the terminal's look", () => {
  it.skipIf(!isPseudoTerminalAvailable)(
    "TC-ONB-004, TC-ONB-017: a terminal install asks the model on the rail, then shows each step and the next step",
    async () => {
      const test = machine();
      const terminal = test.terminal(["install"]);
      await terminal.waitFor("Choose a model");
      // Sonnet is first; Opus is second.
      await terminal.press(KEYS.down, KEYS.enter);
      await terminal.waitFor("Choose a reasoning level");
      // Medium, the default, is chosen first; High is next.
      await terminal.press(KEYS.down, KEYS.enter);
      expect(await terminal.exited).toBe(0);
      const screen = terminal.screen();
      expect(screen).toContain(`luseen ${version}`);
      expect(screen).toContain("┌");
      expect(screen).toMatch(/◇ {2}Checked: Node\.js/);
      expect(screen).toMatch(/◇ {2}Default model: Opus 5\.5 at High reasoning/);
      expect(screen).toMatch(/[◒◐◓◑] {2}Adding the luseen MCP server/);
      expect(screen).toMatch(/◇ {2}MCP server: added \[\d+s\]/);
      expect(screen).toMatch(/◇ {2}Global instructions: added/);
      expect(screen).toMatch(/└ {2}Next: Open any folder in Claude Code or the Claude desktop app/);
      const list = await test.run(["model", "--list", "--json"]);
      expect(JSON.parse(list.stdout)).toMatchObject({ current: { model: "opus", effort: "high" } });
    },
    SLOW,
  );

  it.skipIf(!isPseudoTerminalAvailable)(
    "TC-ONB-005: with a saved default, a terminal install shows it and asks no model question",
    async () => {
      const test = machine();
      test.saveModel("haiku", "low");
      const terminal = test.terminal(["install"]);
      expect(await terminal.exited).toBe(0);
      expect(terminal.screen()).not.toContain("Choose a model");
      expect(terminal.screen()).toContain("Default model: Haiku 5.5 at Low reasoning (saved before)");
    },
    SLOW,
  );

  it.skipIf(!isPseudoTerminalAvailable)(
    "TC-ONB-020: Ctrl+C at the model question shows Cancelled., exits 130 and writes no section",
    async () => {
      const test = machine();
      const terminal = test.terminal(["install"]);
      await terminal.waitFor("Choose a model");
      await terminal.press(KEYS.ctrlC);
      expect(await terminal.exited).toBe(130);
      expect(terminal.screen()).toMatch(/└ {2}Cancelled\./);
      expect(existsSync(test.claudeMd)).toBe(false);
      expect(test.mcpCalls()).toEqual([]);
    },
    SLOW,
  );

  it.skipIf(!isPseudoTerminalAvailable)(
    "TC-ONB-020: Escape at the confirmation of luseen shows Cancelled., exits 130 and writes no .luseen/sdd",
    async () => {
      const test = machine();
      const project = makeTempFolder();
      writeProject(project, { "src/app.ts": "export const a = 1;\n", "README.md": "# App\n" });
      const terminal = test.terminal([], project);
      await terminal.waitFor("Continue?");
      await terminal.press(KEYS.escape);
      expect(await terminal.exited).toBe(130);
      expect(terminal.screen()).toMatch(/Cancelled\./);
      expect(existsSync(path.join(project, ".luseen", "sdd"))).toBe(false);
    },
    SLOW,
  );

  it.skipIf(!isPseudoTerminalAvailable)(
    "TC-ONB-018: luseen draws the scan, reading and writing steps on the rail, and ends with the next step",
    async () => {
      const test = machine();
      const project = makeTempFolder();
      writeProject(project, { "src/app.ts": "export const a = 1;\n", "README.md": "# App\n" });
      const terminal = test.terminal(["--no-environment", "--no-design", "--no-git"], project);
      await terminal.waitFor("Continue?");
      await terminal.press("y", KEYS.enter);
      expect(await terminal.exited).toBe(0);
      const screen = terminal.screen();
      expect(screen).toContain(`luseen ${version}`);
      expect(screen).toMatch(/◇ {2}Scanned .*: 2 files to analyse \[\d+s\]/);
      expect(screen).toMatch(/◇ {2}Read 2 files/);
      expect(screen).toMatch(/[◒◐◓◑] {2}.* \[\d+s\]/);
      expect(screen).toMatch(/◇ {2}Wrote \d+ specs/);
      expect(screen).toMatch(/└ {2}Next: review open-questions\.md/);
    },
    SLOW,
  );

  it.skipIf(!isPseudoTerminalAvailable)(
    "TC-ONB-019: in an empty folder, the new-project question is a confirm with yes as default",
    async () => {
      const test = machine();
      const empty = makeTempFolder();
      const terminal = test.terminal(["--no-git"], empty);
      await terminal.waitFor("This folder is empty. Start a new project with the PM?");
      expect(terminal.screen()).toMatch(/● Yes \/ ○ No/);
      await terminal.press(KEYS.enter);
      await terminal.waitFor("What do you want to build?");
      await terminal.press(KEYS.ctrlC);
      expect(await terminal.exited).toBe(130);
    },
    SLOW,
  );

  it(
    "TC-ONB-021: without a terminal, with --json or with --quiet, the output has no rail, spinner or ANSI codes",
    async () => {
      const test = machine();
      const plain = await test.run(["install", "--yes"]);
      expect(plain.code, plain.stderr).toBe(0);
      expect(plain.stdout + plain.stderr).not.toMatch(RAIL_MARKS);
      expect(plain.stderr).toContain("Checking Node.js, Claude Code and Git...");

      const json = await test.run(["install", "--yes", "--json"]);
      expect(() => JSON.parse(json.stdout) as unknown).not.toThrow();
      expect(json.stdout + json.stderr).not.toMatch(RAIL_MARKS);

      const quiet = await test.run(["install", "--yes", "--quiet"]);
      expect(quiet.code).toBe(0);
      expect(quiet.stderr).toBe("");

      const project = makeTempFolder();
      writeProject(project, { "src/app.ts": "export const a = 1;\n" });
      const dryRun = await test.run(["--dry-run", project]);
      expect(dryRun.code, dryRun.stderr).toBe(0);
      expect(dryRun.stdout + dryRun.stderr).not.toMatch(RAIL_MARKS);
      expect(dryRun.stderr).toContain("Scanning");
      const quietDryRun = await test.run(["--dry-run", "--quiet", project]);
      expect(quietDryRun.stderr).toBe("");
    },
    SLOW,
  );
});

describe("luseen help", () => {
  it("TC-CLI-087: lists install and uninstall with the other commands", async () => {
    const result = await machine().run(["help"]);
    expect(result.code).toBe(0);
    expect(result.stdout).toMatch(/^ {2}install\b/m);
    expect(result.stdout).toMatch(/^ {2}uninstall\b/m);
    expect(result.stdout).toMatch(/^ {2}doctor\b/m);
  });
});
