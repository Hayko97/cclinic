/** QA for task #78: the terminal new-project roadmap step draws one spinner while the PM works (FR-ONB-011). */
import { chmodSync, copyFileSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { stripVTControlCharacters } from "node:util";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { makeTempFolder } from "../support/helpers.js";
import { isPseudoTerminalAvailable, KEYS, startInTerminal } from "../support/terminal.js";

const REPO = fileURLToPath(new URL("../..", import.meta.url));
const BIN = path.join(REPO, "bin/luseen.js");

const BRIEF = [
  "# Clinic booking",
  "## What it is",
  "A web app where patients book visits with a clinic's doctors.",
  "## Who uses it",
  "- Patient: books and cancels visits",
  "## Main features",
  "### Booking",
  "- A visit is 30 minutes",
  "## Stack",
  "React with TypeScript, Vitest.",
  "## How we write code",
  "ESLint, Prettier, a test for every rule.",
  "## Out of scope for now",
  "Payments.",
].join("\n\n");

const ROADMAP = {
  roadmap: { title: "First release", goal: "Patients book visits" },
  milestones: [
    {
      title: "Foundation",
      goal: "A runnable app shell",
      tasks: [{ key: "shell", title: "Scaffold the app", description: "Vite and tests", spec: null, dependsOn: [] }],
    },
  ],
  openQuestions: [],
};

const RULES = [
  {
    match: "The specs are written in",
    message: "Here's the first release.",
    delayMs: 2500,
    tools: [{ name: "plan_propose", input: { proposal: ROADMAP } }],
  },
  {
    match: "empty folder",
    message: "Here's the brief.",
    tools: [{ name: "brief_propose", input: { markdown: BRIEF, hasScreens: false } }],
  },
];

describe.runIf(isPseudoTerminalAvailable)("QA #78 in a pseudo-terminal", () => {
  it("QA-078-PTY: the roadmap step of a terminal new project shows one rail entry and one spinner while the PM thinks", async () => {
    const root = makeTempFolder();
    mkdirSync(path.join(root, ".git"));
    const bin = makeTempFolder();
    symlinkSync(process.execPath, path.join(bin, "node"));
    copyFileSync(path.join(REPO, "test/fixtures/fake-claude/claude"), path.join(bin, "claude"));
    chmodSync(path.join(bin, "claude"), 0o755);
    const work = makeTempFolder();
    const script = path.join(work, "script.json");
    writeFileSync(script, JSON.stringify(RULES));
    const home = makeTempFolder();
    const terminal = startInTerminal([process.execPath, BIN], {
      cwd: root,
      env: {
        PATH: `${bin}:/usr/bin:/bin`,
        HOME: home,
        XDG_CONFIG_HOME: path.join(home, "config"),
        FAKE_CLAUDE_RECORD: path.join(work, "calls.jsonl"),
        FAKE_CLAUDE_SCRIPT: script,
        FAKE_CLAUDE_FALLBACK: "1",
        FORCE_COLOR: "0",
      },
    });
    try {
      await terminal.waitFor("Start a new project with the PM?");
      await terminal.press(KEYS.enter);
      await terminal.waitFor("You ›");
      await terminal.press(...Array.from("A clinic booking app"), KEYS.enter);
      await terminal.waitFor("/approve to save it");
      await terminal.press(...Array.from("/approve"), KEYS.enter);
      await terminal.waitFor("Planning the first roadmap", 120_000);
      await terminal.waitFor("The PM is thinking", 60_000);
      await terminal.waitFor("Roadmap", 60_000);
      const code = await Promise.race([
        terminal.exited,
        new Promise<string>((resolve) => {
          setTimeout(() => {
            resolve("timeout");
          }, 60_000);
        }),
      ]);
      expect(code).not.toBe("timeout");
    } finally {
      writeFileSync(path.join(work, "raw.txt"), terminal.raw());
    }
    const raw = readFileSync(path.join(work, "raw.txt"), "utf8");
    const screen = stripVTControlCharacters(raw);
    const from = screen.indexOf("Planning the first roadmap [");
    const to = screen.indexOf("◇  Planning the first roadmap [");
    expect(from).toBeGreaterThan(-1);
    expect(to).toBeGreaterThan(from);
    const during = screen.slice(from, to);
    // One spinner: every frame of the step redraws the same line, so no newline and no rail entry inside it.
    expect(during).toContain("The PM is thinking [");
    expect(during).not.toContain("\n");
    expect(screen).not.toContain("The PM replied [2s]");
    expect(screen.indexOf("PM › Here's the first release.")).toBeGreaterThan(to);
  }, 300_000);
});
