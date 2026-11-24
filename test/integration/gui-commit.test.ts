/// <reference lib="dom" />
/** Commit the project from Run with AI (spec: gui FR-GUI-028, FR-GUI-091). */
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { chromium, type Browser, type Page } from "@playwright/test";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { openTaskStore } from "../../src/adapters/storage/task-store.js";
import type { JobProcess } from "../../src/application/gui-jobs.js";
import { AUTO_REQUIRED_SKILLS } from "../../src/core/constants/agents.js";
import { PROJECT_COMMIT_MESSAGE } from "../../src/core/constants/git.js";
import { agentHarness, makeTempFolder, writeProject, type FakeClaudeRule } from "../support/helpers.js";
import { sendTo, startTestGui, type TestGui } from "../support/gui.js";

let browser: Browser;
const running: TestGui[] = [];

beforeAll(async () => {
  browser = await chromium.launch();
});

afterAll(async () => {
  await browser.close();
});

afterEach(async () => {
  await Promise.all(browser.contexts().map((context) => context.close()));
  await Promise.all(running.splice(0).map((gui) => gui.stop()));
});

function git(root: string, ...args: string[]): { readonly ok: boolean; readonly out: string } {
  const result = spawnSync("git", args, { cwd: root, encoding: "utf8" });
  return { ok: result.status === 0, out: result.stdout.trim() };
}

/** The skills, a `.env` and roadmap 1 "Launch" with tasks 1 and 2, in a repository with no commit. */
function uncommitted(): string {
  const root = makeTempFolder();
  writeProject(root, {
    "README.md": "# App\n",
    ".env": "KEY=1\n",
    ".luseen/sdd/README.md": "# Specs\n",
    ...Object.fromEntries(AUTO_REQUIRED_SKILLS.map((skill) => [`.claude/skills/${skill}/SKILL.md`, `# ${skill}\n`])),
  });
  git(root, "init", "-q", "-b", "main");
  git(root, "config", "user.email", "dev@example.com");
  git(root, "config", "user.name", "Dev");
  const store = openTaskStore(path.join(root, ".luseen"), "create");
  store?.savePlan({
    roadmap: { title: "Launch", goal: "Ship" },
    milestones: [
      {
        title: "M1",
        goal: "Start",
        tasks: [
          { key: "a", title: "Task a", description: "", spec: null, dependsOn: [] },
          { key: "b", title: "Task b", description: "", spec: null, dependsOn: ["a"] },
        ],
      },
    ],
  });
  store?.close();
  return root;
}

async function startReal(root: string, rules: FakeClaudeRule[] = []): Promise<TestGui> {
  const gui = await startTestGui(root, {}, {}, agentHarness({ rules }).environment);
  running.push(gui);
  return gui;
}

async function openDialog(gui: TestGui): Promise<Page> {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  await page.goto(`http://127.0.0.1:${gui.port}/?token=${gui.token}`);
  await page.locator('[data-key="task-1"]').waitFor();
  await page.locator('[data-frame="roadmap-1"] button[data-action="run-ai"]').click();
  await page.locator("#auto-dialog #auto-show-plan").click();
  return page;
}

const hasCommit = (root: string) => git(root, "rev-parse", "--verify", "HEAD").ok;
const autoRequest = { command: "auto", options: { roadmap: 1 } };

describe("Commit the project in Run with AI", () => {
  it("TC-GUI-142: a project with no commit shows the reason and Commit the project, and no plan", async () => {
    const root = uncommitted();
    const gui = await startReal(root);
    const reply = await sendTo(gui, "POST", "/api/jobs", autoRequest);
    expect(reply.status).toBe(409);
    const body = JSON.parse(reply.body) as { error: string; fix?: string };
    expect(body.error).toContain("no commits yet");
    expect(body.fix).toBe("commit");

    const page = await openDialog(gui);
    const dialog = page.locator("#auto-dialog");
    await expect
      .poll(() => dialog.locator("#auto-error").textContent(), { timeout: 15_000 })
      .toContain("The repository has no commits yet.");
    expect(await dialog.locator("#auto-commit").isVisible()).toBe(true);
    expect(await dialog.locator("#auto-commit").textContent()).toBe("Commit the project");
    expect(await dialog.locator("#auto-plan").isHidden()).toBe(true);
    expect(await dialog.locator("#auto-start").isHidden()).toBe(true);
    expect(hasCommit(root)).toBe(false);
  }, 30_000);

  it("TC-GUI-143: Commit the project commits, says what it kept out, shows the plan by itself, and the run starts", async () => {
    const root = uncommitted();
    const gui = await startReal(root, [{ match: "developer agent", hang: true, times: 0 }]);
    const page = await openDialog(gui);
    const dialog = page.locator("#auto-dialog");
    await dialog.locator("#auto-commit").waitFor({ state: "visible", timeout: 15_000 });
    await dialog.locator("#auto-commit").click();
    await expect
      .poll(() => dialog.locator("#auto-plan").textContent(), { timeout: 15_000 })
      .toContain("Roadmap #1: Launch");
    expect(git(root, "rev-list", "--count", "HEAD").out).toBe("1");
    expect(git(root, "log", "-1", "--format=%s").out).toBe(PROJECT_COMMIT_MESSAGE);
    const committed = await dialog.locator("#auto-committed").textContent();
    expect(committed).toMatch(/Committed \d+ files/);
    expect(committed).toContain("Kept out of Git, in .gitignore: .env.");
    expect(await dialog.locator("#auto-commit").isHidden()).toBe(true);
    expect(await dialog.locator("#auto-error").textContent()).toBe("");

    await dialog.locator("#auto-start").click();
    const frame = page.locator('[data-frame="roadmap-1"]');
    await expect.poll(() => frame.locator('button[data-action="stop-run"]').count(), { timeout: 20_000 }).toBe(1);
  }, 60_000);

  it("TC-GUI-144: when Git refuses, the dialog shows its reason and keeps the button, and nothing is committed", async () => {
    const root = uncommitted();
    mkdirSync(path.join(root, ".git/hooks"), { recursive: true });
    writeFileSync(path.join(root, ".git/hooks/pre-commit"), "#!/bin/sh\necho 'the hook says no' >&2\nexit 1\n");
    chmodSync(path.join(root, ".git/hooks/pre-commit"), 0o755);
    const gui = await startReal(root);
    const page = await openDialog(gui);
    const dialog = page.locator("#auto-dialog");
    await dialog.locator("#auto-commit").waitFor({ state: "visible", timeout: 15_000 });
    await dialog.locator("#auto-commit").click();
    await expect
      .poll(() => dialog.locator("#auto-error").textContent(), { timeout: 15_000 })
      .toContain("the hook says no");
    expect(await dialog.locator("#auto-commit").isVisible()).toBe(true);
    expect(await dialog.locator("#auto-commit").isDisabled()).toBe(false);
    expect(await dialog.locator("#auto-plan").isHidden()).toBe(true);
    expect(hasCommit(root)).toBe(false);
    expect(git(root, "diff", "--cached", "--name-only").out).toBe("");
  }, 30_000);

  it("QA run 1 (DEF-3): when committing can't fix the refusal, the dialog says so and stops offering the button", async () => {
    const root = uncommitted();
    writeFileSync(path.join(root, ".gitignore"), ".claude/\n");
    const gui = await startReal(root);
    const page = await openDialog(gui);
    const dialog = page.locator("#auto-dialog");
    await dialog.locator("#auto-commit").waitFor({ state: "visible", timeout: 15_000 });
    await dialog.locator("#auto-commit").click();
    await expect
      .poll(() => dialog.locator("#auto-error").textContent(), { timeout: 15_000 })
      .toContain("Committing the project didn't fix it.");
    expect(await dialog.locator("#auto-commit").isHidden()).toBe(true);
    expect(await dialog.locator("#auto-plan").isHidden()).toBe(true);
    expect(hasCommit(root)).toBe(true);
  }, 30_000);

  it("TC-GUI-145: a run refused for another reason shows it with no Commit the project", async () => {
    const root = uncommitted();
    mkdirSync(path.join(root, ".luseen/auto"), { recursive: true });
    writeFileSync(
      path.join(root, ".luseen/auto/.lock"),
      JSON.stringify({ pid: process.pid, runId: "20261112-150000" }),
    );
    const gui = await startReal(root);
    const reply = await sendTo(gui, "POST", "/api/jobs", autoRequest);
    expect(reply.status).toBe(409);
    const body = JSON.parse(reply.body) as { error: string; fix?: string };
    expect(body.error).toContain("Automated run 20261112-150000");
    expect(body.fix).toBeUndefined();

    const page = await openDialog(gui);
    const dialog = page.locator("#auto-dialog");
    await expect
      .poll(() => dialog.locator("#auto-error").textContent(), { timeout: 15_000 })
      .toContain("Automated run 20261112-150000");
    expect(await dialog.locator("#auto-commit").isHidden()).toBe(true);
    // A run started elsewhere stops the commit too.
    expect((await sendTo(gui, "POST", "/api/project/commit")).status).toBe(409);
    expect(hasCommit(root)).toBe(false);
  }, 30_000);

  it("TC-GUI-146: the commit endpoint refuses while a run job is going, and commits nothing", async () => {
    const root = uncommitted();
    // A confirmed run keeps going until it's stopped.
    const startJob = (): JobProcess => {
      let exit: ((code: number) => void) | undefined;
      return {
        onOutput: () => undefined,
        onExit: (listener) => {
          exit = listener;
        },
        signal: () => exit?.(130),
      };
    };
    const gui = await startTestGui(root, {}, { startJob, every: () => () => undefined });
    running.push(gui);
    expect((await sendTo(gui, "POST", "/api/jobs", { ...autoRequest, confirmed: true })).status).toBe(201);
    const reply = await sendTo(gui, "POST", "/api/project/commit");
    expect(reply.status).toBe(409);
    expect((JSON.parse(reply.body) as { error: string }).error).toMatch(/^Can't commit the project while luseen auto/);
    expect(hasCommit(root)).toBe(false);
    expect(git(root, "ls-files").out).toBe("");
  });
});
