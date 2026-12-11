/// <reference lib="dom" />
/** The workflow switches in the GUI's page, in a headless browser (spec: gui FR-GUI-103 to FR-GUI-105). */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { chromium, type Browser, type Page } from "@playwright/test";
import { Command } from "commander";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { openTaskStore } from "../../src/adapters/storage/task-store.js";
import { openWorkflowStore } from "../../src/adapters/storage/workflow-store.js";
import type { JobProcess } from "../../src/application/gui-jobs.js";
import { createReporter } from "../../src/cli/reporter.js";
import { addTasksCommand } from "../../src/cli/tasks-command.js";
import { runSwitchCommand } from "../../src/cli/workflow-switch-command.js";
import { exitCodeFor } from "../../src/core/errors.js";
import { beginChange, stateKey } from "../../src/core/workflow.js";
import { makeTempFolder, writeProject } from "../support/helpers.js";
import { startTestGui, type TestGui } from "../support/gui.js";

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

/** A set-up project with roadmap "Launch" holding tasks 1 and 2. */
function project(): string {
  const root = makeTempFolder();
  writeProject(root, { ".luseen/sdd/README.md": "# Specs\n" });
  const store = openTaskStore(path.join(root, ".luseen"), "create");
  if (store === undefined) throw new Error("No store");
  const planned = (key: string) => ({ key, title: `Task ${key}`, description: "", spec: null, dependsOn: [] });
  store.savePlan({
    roadmap: { title: "Launch", goal: "Ship" },
    milestones: [{ title: "One", goal: "", tasks: [planned("a"), planned("b")] }],
  });
  store.close();
  return root;
}

/** Runs the job's `luseen` command in this process, as the real child process would, writing its JSON and exit code. */
function inProcessJobs(root: string) {
  const started: string[][] = [];
  const startJob = (args: readonly string[]): JobProcess => {
    started.push([...args]);
    let output: ((stream: "stdout" | "stderr", chunk: string) => void) | undefined;
    return {
      onOutput: (listener) => {
        output = listener;
      },
      onExit: (listener) => {
        void (async () => {
          let out = "";
          const reporter = createReporter({
            quiet: true,
            debug: false,
            color: "never",
            environment: {},
            stdout: { write: (text: string) => (out += text) },
            stderr: { write: () => true },
          });
          const context = { reporter, environment: {}, signal: new AbortController().signal, version: "0.1.0" };
          let code = 0;
          try {
            if (args[0] === "enable" || args[0] === "disable")
              await runSwitchCommand(args[0] === "enable" ? "on" : "off", { dir: root, json: true }, context);
            else {
              const program = new Command().exitOverride();
              addTasksCommand(program, context);
              await program.parseAsync([...args, "-C", root], { from: "user" });
            }
          } catch (error) {
            code = exitCodeFor(error);
            out = `${JSON.stringify({ status: "error", exitCode: code, message: (error as Error).message })}\n`;
            output?.("stderr", `${(error as Error).message}\n`);
          }
          output?.("stdout", out);
          listener(code);
        })();
      },
      signal: () => undefined,
    };
  };
  return { started, startJob };
}

/** Checks for changes made elsewhere, as the real GUI does, but often. */
function every(ms: number, run: () => Promise<void>): () => void {
  const timer = setInterval(() => void run(), Math.min(ms, 200));
  return () => {
    clearInterval(timer);
  };
}

async function open(root: string): Promise<{ page: Page; started: string[][] }> {
  const jobs = inProcessJobs(root);
  const gui = await startTestGui(root, {}, { startJob: jobs.startJob, every }, { HOME: makeTempFolder() });
  running.push(gui);
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  await page.goto(`http://127.0.0.1:${gui.port}/?token=${gui.token}`);
  await page.locator('[data-key="task-1"]').waitFor();
  return { page, started: jobs.started };
}

const settingsFile = (root: string) => path.join(root, ".luseen/settings.json");
const settings = (root: string) =>
  existsSync(settingsFile(root)) ? (JSON.parse(readFileSync(settingsFile(root), "utf8")) as unknown) : undefined;

function qaOf(root: string, id: number): string | undefined {
  const store = openTaskStore(path.join(root, ".luseen"), "read");
  const qa = store?.getTask(id)?.qa;
  store?.close();
  return qa;
}

function workflowOf(root: string, id: number): string | undefined {
  const store = openTaskStore(path.join(root, ".luseen"), "read");
  const workflow = store?.getTask(id)?.workflow;
  store?.close();
  return workflow;
}

describe("the project's workflow switch", () => {
  it("TC-GUI-182: the top bar's switch turns the workflow off with no confirmation, and the banner turns it on", async () => {
    const root = project();
    const { page } = await open(root);
    const toggle = page.locator("#workflow-switch");
    expect(await toggle.isChecked()).toBe(true);
    expect(await page.locator("#workflow-banner").isHidden()).toBe(true);
    await page.getByRole("switch", { name: "Workflow" }).first().click();
    await expect.poll(() => settings(root)).toEqual({ workflow: "off" });
    expect(await page.locator("#confirm").isVisible()).toBe(false);
    await expect.poll(() => page.locator("#workflow-banner").isVisible()).toBe(true);
    expect(await page.locator("#workflow-banner").textContent()).toContain(
      "Workflow off: agents work without spec, QA, review or approval",
    );
    const run = page.locator('[data-action="run-ai"]').first();
    await expect.poll(() => run.isDisabled()).toBe(true);
    expect(await run.getAttribute("title")).toContain("workflow is off");
    await page.locator("#workflow-on").click();
    await expect.poll(() => settings(root)).toEqual({ workflow: "on" });
    await expect.poll(() => page.locator("#workflow-banner").isHidden()).toBe(true);
    await expect.poll(() => run.isDisabled()).toBe(false);
  });

  it("TC-GUI-183: a switch made in a terminal shows within 2 seconds, without a reload", async () => {
    const root = project();
    const { page } = await open(root);
    writeFileSync(settingsFile(root), JSON.stringify({ workflow: "off" }));
    await expect.poll(() => page.locator("#workflow-switch").isChecked(), { timeout: 2000 }).toBe(false);
    expect(await page.locator("#workflow-banner").isVisible()).toBe(true);
  });

  it("TC-GUI-184: invalid settings show their error, and the switch stays on", async () => {
    const root = project();
    writeFileSync(settingsFile(root), "not json");
    const { page } = await open(root);
    await page.locator("#workflow-switch").click();
    await expect.poll(() => page.locator("#notice").textContent()).toContain(".luseen/settings.json");
    await expect.poll(() => page.locator("#workflow-switch").isChecked()).toBe(true);
    expect(readFileSync(settingsFile(root), "utf8")).toBe("not json");
  });
});

describe("a task's workflow switch", () => {
  it("TC-GUI-185: the task panel's switch turns a task off, the card and List show it, and a task in a change is refused", async () => {
    const root = project();
    await openWorkflowStore(root).save(
      beginChange(
        { changeType: "feature", spec: "core", taskId: 2 },
        { key: stateKey(2, "main"), approverMode: "user", now: new Date().toISOString() },
      ),
    );
    const { page } = await open(root);
    await page.locator('[data-key="task-1"]').click();
    await page.locator('#panel-body [data-focus="task-workflow"]').click();
    await expect.poll(() => workflowOf(root, 1)).toBe("off");
    await expect.poll(() => page.locator('[data-key="task-1"] .badge.workflow-off').textContent()).toBe("Workflow off");
    await page.locator('[data-layout="list"]').click();
    await expect
      .poll(() => page.locator("tr", { hasText: "#1 Task a" }).locator(".badge.workflow-off").count())
      .toBe(1);
    await page.locator('[data-layout="canvas"]').click();
    await page.locator('[data-key="task-2"]').click();
    await page.locator('#panel-body [data-focus="task-workflow"]').click();
    await expect.poll(() => page.locator("#notice").textContent()).toContain("open change task-2");
    expect(workflowOf(root, 2)).toBe("on");
    await expect.poll(() => page.locator('#panel-body [data-focus="task-workflow"]').isChecked()).toBe(true);
  });

  it("TC-GUI-186: the add-task form adds a task with the workflow off when its box is unchecked", async () => {
    const root = project();
    const { page, started } = await open(root);
    for (const [title, isOn] of [
      ["A", false],
      ["B", true],
    ] as const) {
      await page.locator("#add-task-open").click();
      await page.locator('input[name="title"]').fill(title);
      if (!isOn) await page.locator('#add-task-form input[name="workflow"]').uncheck();
      await page.locator('#add-task-form button[type="submit"]').click();
      await expect.poll(() => page.locator("#add-task").isVisible()).toBe(false);
    }
    expect(started.filter((args) => args[1] === "add")).toEqual([
      ["tasks", "add", "--title=A", "--no-workflow", "--json"],
      ["tasks", "add", "--title=B", "--json"],
    ]);
    expect([workflowOf(root, 3), workflowOf(root, 4)]).toEqual(["off", "on"]);
    await expect.poll(() => page.locator('[data-key="task-3"] .badge.workflow-off').count()).toBe(1);
  });
});

describe("a task's automated QA switch (FR-GUI-112, FR-GUI-113)", () => {
  it("TC-GUI-187: the panel's Automated QA choice sets the task's switch, and the card and List show QA off", async () => {
    const root = project();
    const { page } = await open(root);
    await page.locator('[data-key="task-1"]').click();
    const choice = page.locator('#panel-body [data-focus="task-qa"]');
    expect(await choice.inputValue()).toBe("ask");
    await choice.selectOption("off");
    await expect.poll(() => qaOf(root, 1), { timeout: 2000 }).toBe("off");
    await expect.poll(() => page.locator('[data-key="task-1"] .badge', { hasText: "QA off" }).count()).toBe(1);
    await page.locator('[data-layout="list"]').click();
    await expect.poll(() => page.locator("tr", { hasText: "#1 Task a" }).getByText("QA off").count()).toBe(1);
    await page.locator('[data-layout="canvas"]').click();
    await page.locator('[data-key="task-1"]').click();
    await page.locator('#panel-body [data-focus="task-qa"]').selectOption("ask");
    await expect.poll(() => qaOf(root, 1)).toBe("ask");
    await expect.poll(() => page.locator('[data-key="task-1"] .badge', { hasText: "QA off" }).count()).toBe(0);
  });

  it("TC-GUI-188: a task in an open change can have its QA turned off, with no refusal", async () => {
    const root = project();
    await openWorkflowStore(root).save(
      beginChange(
        { changeType: "feature", spec: "core", taskId: 2 },
        { key: stateKey(2, "main"), approverMode: "user", now: new Date().toISOString() },
      ),
    );
    const { page } = await open(root);
    await page.locator('[data-key="task-2"]').click();
    await page.locator('#panel-body [data-focus="task-qa"]').selectOption("off");
    await expect.poll(() => qaOf(root, 2)).toBe("off");
    await expect.poll(() => page.locator('[data-key="task-2"] .badge', { hasText: "QA off" }).count()).toBe(1);
  });

  it("TC-GUI-187, TC-GUI-188: the panel's choice is labelled Automated QA, and a task in a change goes from on to off with no refusal", async () => {
    const root = project();
    const store = openTaskStore(path.join(root, ".luseen"), "update");
    store?.setQa(2, "on");
    store?.close();
    await openWorkflowStore(root).save(
      beginChange(
        { changeType: "feature", spec: "core", taskId: 2 },
        { key: stateKey(2, "main"), approverMode: "user", now: new Date().toISOString() },
      ),
    );
    const { page } = await open(root);
    await page.locator('[data-key="task-2"]').click();
    const choice = page.locator("#panel-body").getByLabel("Automated QA");
    expect(await choice.inputValue()).toBe("on");
    expect(await choice.locator("option").allTextContents()).toEqual(["Ask each time", "On", "Off"]);
    await choice.selectOption("off");
    await expect.poll(() => qaOf(root, 2)).toBe("off");
    await expect.poll(() => page.locator("#notice").textContent()).toContain("Automated QA for task #2: Off.");
    await expect.poll(() => page.locator('[data-key="task-2"] .badge', { hasText: "QA off" }).count()).toBe(1);
  });

  it("TC-GUI-189: the add-task form adds a task with the Automated QA chosen, Ask each time by default", async () => {
    const root = project();
    const { page, started } = await open(root);
    for (const [title, qa] of [
      ["A", undefined],
      ["B", "off"],
    ] as const) {
      await page.locator("#add-task-open").click();
      await page.locator('input[name="title"]').fill(title);
      expect(await page.locator('#add-task-form select[name="qa"]').inputValue()).toBe("ask");
      if (qa !== undefined) await page.locator('#add-task-form select[name="qa"]').selectOption(qa);
      await page.locator('#add-task-form button[type="submit"]').click();
      await expect.poll(() => page.locator("#add-task").isVisible()).toBe(false);
    }
    expect(started.filter((args) => args[1] === "add")).toEqual([
      ["tasks", "add", "--title=A", "--json"],
      ["tasks", "add", "--title=B", "--qa=off", "--json"],
    ]);
    expect([qaOf(root, 3), qaOf(root, 4)]).toEqual(["ask", "off"]);
    await expect.poll(() => page.locator('[data-key="task-4"] .badge', { hasText: "QA off" }).count()).toBe(1);
  });
});
