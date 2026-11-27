/// <reference lib="dom" />
/** Reviewing a finished run from the GUI: its branch, Review section, notice, preview and merge (spec: gui). */
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { chromium, type Browser } from "@playwright/test";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { openTaskStore } from "../../src/adapters/storage/task-store.js";
import type { JobProcess } from "../../src/application/gui-jobs.js";
import type { RunState } from "../../src/core/automation.js";
import type { CanvasView } from "../../src/core/canvas.js";
import { makeTempFolder, writeProject } from "../support/helpers.js";
import { sendTo, startTestGui, type TestGui } from "../support/gui.js";

const RUN = "20261125-100000";
const OLDER_RUN = "20261124-100000";
const RUN_BRANCH = `luseen/auto/${RUN}/run`;
const REVIEW_FOLDER = `.luseen/auto/${RUN}/worktrees/review`;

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

function git(root: string, ...args: string[]): string {
  const result = spawnSync("git", args, { cwd: root, encoding: "utf8" });
  if (result.status !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr}`);
  return result.stdout.trim();
}

/** A committed project on `main` with roadmap 1 "Launch", and `.luseen/auto/` kept out of Git as runs keep it. */
function repository(): string {
  const root = makeTempFolder();
  writeProject(root, {
    "README.md": "# App\n",
    "src/a.ts": "export const a = 1;\n",
    ".gitignore": ".luseen/\n",
    ".luseen/sdd/README.md": "# Specs\n",
  });
  git(root, "init", "-q", "-b", "main");
  git(root, "config", "user.email", "dev@example.com");
  git(root, "config", "user.name", "Dev");
  git(root, "add", "-A");
  git(root, "commit", "-q", "-m", "start");
  const store = openTaskStore(path.join(root, ".luseen"), "create");
  if (store === undefined) throw new Error("No store");
  store.savePlan({
    roadmap: { title: "Launch", goal: "Ship" },
    milestones: [
      {
        title: "M1",
        goal: "Start",
        tasks: [
          { key: "a", title: "Task a", description: "", spec: null, dependsOn: [] },
          { key: "b", title: "Task b", description: "", spec: null, dependsOn: [] },
        ],
      },
    ],
  });
  store.close();
  return root;
}

/** The run branch with two commits that `main` doesn't have: one changing `src/a.ts`, one adding `src/b.ts`. */
function runBranch(root: string, branch = RUN_BRANCH, aText = "export const a = 2;\n"): string {
  git(root, "checkout", "-q", "-b", branch);
  writeFileSync(path.join(root, "src/a.ts"), aText);
  git(root, "commit", "-q", "-am", "Task a");
  writeFileSync(path.join(root, "src/b.ts"), "export const b = 1;\n");
  git(root, "add", "src/b.ts");
  git(root, "commit", "-q", "-m", "Task b");
  const tip = git(root, "rev-parse", "HEAD");
  git(root, "checkout", "-q", "main");
  return tip;
}

function runState(runId: string, change: Partial<RunState> = {}): RunState {
  const task = (taskId: number, status: RunState["tasks"][number]["status"]) => ({
    taskId,
    title: `Task ${taskId}`,
    dependsOn: [],
    status,
    branch: `luseen/auto/${runId}/task-${taskId}`,
    rounds: { specReviews: 1, qaRuns: 1, implementationReviews: 1 },
    costUsd: 0,
    reason: null,
    requirementIds: [],
    role: "developer" as const,
    attempt: 1,
    attempts: [],
    question: null,
    answers: [],
    waitingFor: null,
    addedForTask: null,
  });
  return {
    runId,
    roadmapId: 1,
    roadmapTitle: "Launch",
    runBranch: `luseen/auto/${runId}/run`,
    startedAt: "2026-11-25T10:00:00.000Z",
    finishedAt: "2026-11-25T11:00:00.000Z",
    outcome: "completed",
    model: "haiku",
    effort: "low",
    timeoutMinutes: 30,
    limitResetsAt: null,
    spentUsd: 0,
    developers: 1,
    tasks: [task(1, "done"), task(2, "done")],
    skippedInProgress: [],
    ...change,
  };
}

function writeRun(root: string, state: RunState): void {
  const folder = path.join(root, ".luseen/auto", state.runId);
  mkdirSync(path.join(folder, "logs"), { recursive: true });
  writeFileSync(path.join(folder, "run.json"), JSON.stringify(state));
  writeFileSync(path.join(folder, "report.md"), `# Automated run ${state.runId}\n`);
}

/** The project's environment: one web part whose start command records where and at which commit it ran. */
function writeEnvironment(folder: string, start = "pwd > started.txt && git rev-parse HEAD >> started.txt"): void {
  mkdirSync(path.join(folder, ".luseen/environment"), { recursive: true });
  writeFileSync(
    path.join(folder, ".luseen/environment/environment.json"),
    JSON.stringify({
      version: 1,
      alias: "app",
      parts: [
        {
          name: "web",
          type: "web",
          start,
          stop: "true",
          url: "http://app.localhost:3000",
          fallbackUrl: "http://localhost:3000",
          review: "Open the store and check the product page.",
        },
      ],
    }),
  );
}

/** Jobs that write what `onStart` writes, then exit with `code`, recording their arguments. */
function scriptedJobs(code = 0, onStart: (args: readonly string[]) => void = () => undefined) {
  const started: string[][] = [];
  const startJob = (args: readonly string[]): JobProcess => {
    started.push([...args]);
    return {
      onOutput: () => undefined,
      onExit: (listener) => {
        void Promise.resolve().then(() => {
          onStart(args);
          listener(code);
        });
      },
      signal: () => undefined,
    };
  };
  return { started, startJob };
}

async function start(root: string, jobs = scriptedJobs()): Promise<TestGui> {
  const gui = await startTestGui(root, {}, { startJob: jobs.startJob });
  running.push(gui);
  return gui;
}

const canvasOf = async (gui: TestGui) =>
  JSON.parse((await sendTo(gui, "GET", "/api/canvas")).body) as { canvas: CanvasView; nextStep: unknown };

/** Merge sends the branch the user confirmed, as the page does (FR-GUI-099). */
const post = (gui: TestGui, action: string, runId = RUN, into = "main") =>
  sendTo(gui, "POST", `/api/runs/${runId}/${action}`, action === "merge" ? { into } : undefined);

async function page(gui: TestGui) {
  const context = await browser.newContext();
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const opened = await context.newPage();
  await opened.goto(`http://127.0.0.1:${gui.port}/?token=${gui.token}`);
  await opened.locator(".frame").first().waitFor();
  return opened;
}

describe("A finished run's branch and Review section", () => {
  it("TC-GUI-153: a live run's branch shows on the frame and the panel, and Copy copies it", async () => {
    const root = repository();
    writeRun(root, runState(RUN, { finishedAt: null, outcome: null }));
    writeFileSync(path.join(root, ".luseen/auto/.lock"), JSON.stringify({ pid: process.pid, runId: RUN }));
    const gui = await start(root);
    expect((await canvasOf(gui)).canvas.roadmaps[0]?.branch).toBe(RUN_BRANCH);
    const opened = await page(gui);
    await expect.poll(() => opened.locator(".frame-meta .run-branch code").textContent()).toBe(RUN_BRANCH);
    await opened.getByRole("button", { name: "Open Launch" }).click();
    const panelBranch = opened.locator("#panel-body .run-branch");
    await expect.poll(() => panelBranch.locator("code").textContent()).toBe(RUN_BRANCH);
    await panelBranch.getByRole("button", { name: `Copy ${RUN_BRANCH}` }).click();
    await expect.poll(() => opened.evaluate(() => navigator.clipboard.readText())).toBe(RUN_BRANCH);
  });

  it("TC-GUI-154: the newest ended run is ready to review, with what merging brings; an older one isn't", async () => {
    const root = repository();
    runBranch(root);
    runBranch(root, `luseen/auto/${OLDER_RUN}/run`);
    writeRun(root, runState(RUN));
    writeRun(root, runState(OLDER_RUN, { outcome: "partial" }));
    const gui = await start(root);
    const { canvas, nextStep } = await canvasOf(gui);
    expect(canvas.roadmaps[0]).toMatchObject({
      branch: RUN_BRANCH,
      review: {
        runId: RUN,
        outcome: "completed",
        runBranch: RUN_BRANCH,
        currentBranch: "main",
        commits: 2,
        fileCount: 2,
        files: ["src/a.ts", "src/b.ts"],
        isMerged: false,
      },
    });
    expect(nextStep).toEqual({ kind: "review", roadmapId: 1, runId: RUN });
    const opened = await page(gui);
    await opened.getByRole("button", { name: "Ready to review: the run of Launch" }).click();
    const review = opened.locator("#review");
    await review.waitFor();
    const text = await review.textContent();
    for (const part of [RUN, "completed", "2 / 2 tasks done", RUN_BRANCH, "main", "2 commits", "2 changed files"])
      expect(text).toContain(part);
    await review.locator("summary").click();
    expect(await review.locator(".review-files li").allTextContents()).toEqual(["src/a.ts", "src/b.ts"]);
    for (const name of ["Preview", "Report", "Merge into main"])
      expect(await review.getByRole("button", { name, exact: true }).count()).toBe(1);
    expect(await opened.locator(".review").count()).toBe(1);
    await review.getByRole("button", { name: "Report" }).click();
    await expect.poll(() => opened.locator(".run-report").textContent()).toContain(`Automated run ${RUN}`);
  });

  it("TC-GUI-155: after a merge in the terminal, the section says merged and the badge is gone", async () => {
    const root = repository();
    runBranch(root);
    writeRun(root, runState(RUN));
    const gui = await start(root);
    const opened = await page(gui);
    await opened.getByRole("button", { name: "Ready to review: the run of Launch" }).waitFor();
    git(root, "merge", "-q", "--no-ff", "-m", "merge", RUN_BRANCH);
    await expect
      .poll(async () => opened.getByRole("button", { name: "Ready to review: the run of Launch" }).count())
      .toBe(0);
    await opened.getByRole("button", { name: "Open Launch" }).click();
    await expect.poll(() => opened.locator("#review").textContent()).toContain("Merged into main.");
    expect(await opened.locator("#review").getByRole("button", { name: "Merge into main" }).count()).toBe(0);
  });

  it("TC-GUI-156: a deleted run branch, or a live run of the roadmap, means nothing is ready to review", async () => {
    const root = repository();
    writeRun(root, runState(RUN));
    const gui = await start(root);
    expect((await canvasOf(gui)).canvas.roadmaps[0]?.review).toBeNull();
    runBranch(root, `luseen/auto/${OLDER_RUN}/run`);
    writeRun(root, runState(OLDER_RUN));
    const live = "20261126-100000";
    writeRun(root, runState(live, { finishedAt: null, outcome: null }));
    writeFileSync(path.join(root, ".luseen/auto/.lock"), JSON.stringify({ pid: process.pid, runId: live }));
    expect((await canvasOf(gui)).canvas.roadmaps[0]).toMatchObject({
      review: null,
      branch: `luseen/auto/${live}/run`,
    });
  });
});

describe("The notice when a run ends", () => {
  it("TC-GUI-158: a run that ends while the page is open shows a notice that stays, whose Review opens the section", async () => {
    const root = repository();
    runBranch(root);
    writeRun(root, runState(RUN, { finishedAt: null, outcome: null }));
    writeFileSync(path.join(root, ".luseen/auto/.lock"), JSON.stringify({ pid: process.pid, runId: RUN }));
    const gui = await start(root);
    const context = await browser.newContext();
    const opened = await context.newPage();
    await opened.clock.install();
    await opened.goto(`http://127.0.0.1:${gui.port}/?token=${gui.token}`);
    await opened.locator(".frame").first().waitFor();
    const ended = runState(RUN);
    writeRun(root, {
      ...ended,
      tasks: [
        ...ended.tasks,
        { ...ended.tasks[0], taskId: 3, status: "done" },
        { ...ended.tasks[0], taskId: 4, status: "blocked" },
      ] as RunState["tasks"],
    });
    rmSync(path.join(root, ".luseen/auto/.lock"));
    const notice = opened.locator(".notice-item.sticky");
    await notice.waitFor({ timeout: 2_000 });
    expect(await notice.textContent()).toContain('Roadmap #1 "Launch" run ended: completed, 3 done, 1 blocked.');
    await opened.clock.fastForward(10_000);
    expect(await notice.count()).toBe(1);
    await expect.poll(() => opened.locator("#next-step").textContent()).toContain("ready to review");
    await notice.getByRole("button", { name: "Review" }).click();
    await opened.locator("#review").waitFor();
    expect(await opened.evaluate(() => document.activeElement?.id)).toBe("review");
  });
});

describe("Preview", () => {
  it("TC-GUI-159: Preview runs the environment in a detached review worktree at the run's tip", async () => {
    const root = repository();
    const tip = runBranch(root);
    writeRun(root, runState(RUN));
    writeEnvironment(root);
    const gui = await start(root);
    const reply = await post(gui, "preview");
    expect(reply.status).toBe(200);
    const { preview } = JSON.parse(reply.body) as { preview: { status: string; detail: string } };
    expect(preview.status).toBe("started");
    expect(preview.detail).toContain("http://app.localhost:3000");
    expect(preview.detail).toContain("Open the store and check the product page.");
    const folder = path.join(root, REVIEW_FOLDER);
    expect(git(folder, "rev-parse", "HEAD")).toBe(tip);
    expect(spawnSync("git", ["symbolic-ref", "-q", "HEAD"], { cwd: folder }).status).not.toBe(0);
    expect(existsSync(path.join(folder, ".luseen/environment/environment.json"))).toBe(true);
    const [ranIn, ranAt] = readFileSync(path.join(folder, "started.txt"), "utf8").trim().split("\n");
    expect(path.resolve(ranIn ?? "")).toBe(
      path.resolve(spawnSync("realpath", [folder], { encoding: "utf8" }).stdout.trim()),
    );
    expect(ranAt).toBe(tip);
    expect(git(root, "symbolic-ref", "--short", "HEAD")).toBe("main");
    expect(readFileSync(path.join(root, "src/a.ts"), "utf8")).toBe("export const a = 1;\n");
  });

  it("TC-GUI-160: a start command that fails says the preview didn't start, with its output", async () => {
    const root = repository();
    runBranch(root);
    writeRun(root, runState(RUN));
    writeEnvironment(root, "echo 'port in use' && exit 1");
    const gui = await start(root);
    const { preview } = JSON.parse((await post(gui, "preview")).body) as {
      preview: { status: string; detail: string };
    };
    expect(preview.status).toBe("failed");
    expect(preview.detail).toContain("port in use");
  });

  it("TC-GUI-161: Preview again after the run branch moved on checks out its new tip", async () => {
    const root = repository();
    runBranch(root);
    writeRun(root, runState(RUN));
    writeEnvironment(root);
    const gui = await start(root);
    await post(gui, "preview");
    git(root, "checkout", "-q", RUN_BRANCH);
    writeFileSync(path.join(root, "src/c.ts"), "export const c = 1;\n");
    git(root, "add", "src/c.ts");
    git(root, "commit", "-q", "-m", "More");
    const newTip = git(root, "rev-parse", "HEAD");
    git(root, "checkout", "-q", "main");
    expect((await post(gui, "preview")).status).toBe(200);
    expect(git(path.join(root, REVIEW_FOLDER), "rev-parse", "HEAD")).toBe(newTip);
  });

  it("TC-GUI-162: with no environment, Set up preview runs the environment step in the worktree, then previews", async () => {
    const root = repository();
    runBranch(root);
    writeRun(root, runState(RUN));
    const jobs = scriptedJobs(0, () => {
      writeEnvironment(path.join(root, REVIEW_FOLDER));
    });
    const gui = await start(root, jobs);
    const first = JSON.parse((await post(gui, "preview")).body) as { preview: { status: string } };
    expect(first.preview.status).toBe("needs-setup");
    const setup = await post(gui, "preview-setup");
    expect(setup.status).toBe(201);
    expect(jobs.started).toEqual([["environment", REVIEW_FOLDER, "--yes", "--json"]]);
    const { job } = JSON.parse(setup.body) as { job: { id: string } };
    await vi.waitFor(async () => {
      const current = JSON.parse((await sendTo(gui, "GET", `/api/jobs/${job.id}`)).body) as {
        job: { isRunning: boolean };
      };
      expect(current.job.isRunning).toBe(false);
    });
    const after = JSON.parse((await post(gui, "preview")).body) as { preview: { status: string } };
    expect(after.preview.status).toBe("started");
    expect(readFileSync(path.join(root, ".luseen/environment/environment.json"), "utf8")).toBe(
      readFileSync(path.join(root, REVIEW_FOLDER, ".luseen/environment/environment.json"), "utf8"),
    );
    expect(existsSync(path.join(root, REVIEW_FOLDER, "started.txt"))).toBe(true);
  });

  it("TC-GUI-163: a failed setup copies nothing into the project and starts no preview", async () => {
    const root = repository();
    runBranch(root);
    writeRun(root, runState(RUN));
    const gui = await start(
      root,
      scriptedJobs(1, () => {
        writeEnvironment(path.join(root, REVIEW_FOLDER));
      }),
    );
    const { job } = JSON.parse((await post(gui, "preview-setup")).body) as { job: { id: string } };
    await vi.waitFor(async () => {
      const current = JSON.parse((await sendTo(gui, "GET", `/api/jobs/${job.id}`)).body) as {
        job: { isRunning: boolean; exitCode: number };
      };
      expect(current.job).toMatchObject({ isRunning: false, exitCode: 1 });
    });
    const { preview } = JSON.parse((await post(gui, "preview")).body) as { preview: { status: string } };
    expect(preview.status).toBe("needs-setup");
    expect(existsSync(path.join(root, ".luseen/environment"))).toBe(false);
    expect(existsSync(path.join(root, REVIEW_FOLDER, "started.txt"))).toBe(false);
  });
});

describe("Merge", () => {
  it("TC-GUI-164: Merge makes a merge commit of the run branch on main and keeps the branches", async () => {
    const root = repository();
    const tip = runBranch(root);
    git(root, "branch", `luseen/auto/${RUN}/task-1`, tip);
    writeRun(root, runState(RUN));
    const gui = await start(root);
    const reply = await post(gui, "merge");
    expect(reply.status).toBe(200);
    expect(JSON.parse(reply.body)).toEqual({ message: `Merged ${RUN_BRANCH} into main.` });
    expect(git(root, "log", "-1", "--format=%P")).toBe(`${git(root, "rev-parse", "HEAD~1")} ${tip}`);
    expect(git(root, "log", "-1", "--format=%s")).toBe(`Merge luseen run ${RUN}: roadmap #1 Launch`);
    expect(git(root, "branch", "--list", "luseen/auto/*")).toContain(RUN_BRANCH);
    expect(git(root, "branch", "--list", "luseen/auto/*")).toContain(`luseen/auto/${RUN}/task-1`);
    expect((await canvasOf(gui)).canvas.roadmaps[0]?.review?.isMerged).toBe(true);
    const again = await post(gui, "merge");
    expect(again.status).toBe(409);
    expect((JSON.parse(again.body) as { error: string }).error).toContain("already merged");
  });

  it("TC-GUI-165: Merge refuses, changing nothing, when merging isn't safe", async () => {
    const root = repository();
    runBranch(root);
    writeRun(root, runState(RUN));
    const gui = await start(root);
    const before = () => ({
      head: git(root, "rev-parse", "HEAD"),
      branches: git(root, "branch", "--list"),
      index: git(root, "diff", "--cached", "--name-only"),
    });
    const refused = async (expected: string, fix?: string) => {
      const was = before();
      const reply = await post(gui, "merge");
      expect(reply.status).toBe(409);
      const body = JSON.parse(reply.body) as { error: string; fix?: string };
      expect(body.error).toContain(expected);
      expect(body.fix).toBe(fix);
      expect(before()).toEqual(was);
    };

    git(root, "checkout", "-q", "--detach");
    await refused("HEAD is detached");
    git(root, "checkout", "-q", "main");

    git(root, "checkout", "-q", "-b", "side");
    writeFileSync(path.join(root, "README.md"), "# Side\n");
    git(root, "commit", "-q", "-am", "side");
    git(root, "checkout", "-q", "main");
    writeFileSync(path.join(root, "README.md"), "# Main\n");
    git(root, "commit", "-q", "-am", "main");
    spawnSync("git", ["merge", "side"], { cwd: root });
    await refused("in progress (MERGE_HEAD)");
    git(root, "merge", "--abort");

    writeFileSync(path.join(root, "src/a.ts"), "export const a = 9;\n");
    await refused("uncommitted changes", "commit");
    git(root, "checkout", "--", "src/a.ts");

    writeFileSync(
      path.join(root, ".luseen/auto/.lock"),
      JSON.stringify({ pid: process.pid, runId: "20261126-100000" }),
    );
    await refused("already working on this project");
    rmSync(path.join(root, ".luseen/auto/.lock"));

    git(root, "checkout", "-q", "-b", "luseen/auto/x/run");
    await refused("one of luseen's run branches");
  });

  it("TC-GUI-166: a conflicting merge is aborted and lists the conflicting file", async () => {
    const root = repository();
    runBranch(root, RUN_BRANCH, "export const a = 'run';\n");
    writeFileSync(path.join(root, "src/a.ts"), "export const a = 'main';\n");
    git(root, "commit", "-q", "-am", "main change");
    const head = git(root, "rev-parse", "HEAD");
    writeRun(root, runState(RUN));
    const gui = await start(root);
    const reply = await post(gui, "merge");
    expect(reply.status).toBe(409);
    expect((JSON.parse(reply.body) as { error: string }).error).toContain("conflicts in: src/a.ts");
    expect(git(root, "rev-parse", "HEAD")).toBe(head);
    expect(git(root, "status", "--porcelain", "--untracked-files=no")).toBe("");
    expect(spawnSync("git", ["rev-parse", "-q", "--verify", "MERGE_HEAD"], { cwd: root }).status).not.toBe(0);
  });

  it("TC-GUI-167: Merge asks first, naming both branches and what it brings; Cancel merges nothing", async () => {
    const root = repository();
    runBranch(root);
    writeRun(root, runState(RUN));
    const head = git(root, "rev-parse", "HEAD");
    const gui = await start(root);
    const opened = await page(gui);
    await opened.getByRole("button", { name: "Ready to review: the run of Launch" }).click();
    await opened.locator("#review").getByRole("button", { name: "Merge into main" }).click();
    const message = await opened.locator("#confirm-message").textContent();
    for (const part of [RUN_BRANCH, "main", "2 commits", "2 files"]) expect(message).toContain(part);
    await opened.locator('#confirm button[value="cancel"]').click();
    expect(git(root, "rev-parse", "HEAD")).toBe(head);
  });

  it("TC-GUI-168: a malformed run ID, or a run that isn't a review run, is not found and changes nothing", async () => {
    const root = repository();
    runBranch(root);
    runBranch(root, `luseen/auto/${OLDER_RUN}/run`);
    writeRun(root, runState(RUN));
    writeRun(root, runState(OLDER_RUN));
    const head = git(root, "rev-parse", "HEAD");
    const gui = await start(root);
    for (const action of ["preview", "preview-setup", "merge"]) {
      expect((await post(gui, action, "not-a-run")).status).toBe(404);
      expect((await post(gui, action, OLDER_RUN)).status).toBe(404);
    }
    expect(git(root, "rev-parse", "HEAD")).toBe(head);
    expect(existsSync(path.join(root, `.luseen/auto/${OLDER_RUN}/worktrees/review`))).toBe(false);
  });
});

describe("Fixes from QA run 1", () => {
  it("TC-GUI-169: a project in a subfolder of its repository previews and sets up from that subfolder", async () => {
    const repo = makeTempFolder();
    writeProject(repo, {
      "app/README.md": "# App\n",
      "app/src/a.ts": "export const a = 1;\n",
      ".gitignore": ".luseen/\n",
    });
    git(repo, "init", "-q", "-b", "main");
    git(repo, "config", "user.email", "dev@example.com");
    git(repo, "config", "user.name", "Dev");
    git(repo, "add", "-A");
    git(repo, "commit", "-q", "-m", "start");
    const root = path.join(repo, "app");
    writeProject(root, { ".luseen/sdd/README.md": "# Specs\n" });
    const store = openTaskStore(path.join(root, ".luseen"), "create");
    store?.savePlan({
      roadmap: { title: "Launch", goal: "Ship" },
      milestones: [
        {
          title: "M1",
          goal: "Start",
          tasks: [{ key: "a", title: "Task a", description: "", spec: null, dependsOn: [] }],
        },
      ],
    });
    store?.close();
    git(repo, "checkout", "-q", "-b", RUN_BRANCH);
    writeFileSync(path.join(root, "src/b.ts"), "export const b = 1;\n");
    git(repo, "add", "app/src/b.ts");
    git(repo, "commit", "-q", "-m", "Task b");
    git(repo, "checkout", "-q", "main");
    writeRun(root, runState(RUN));
    writeEnvironment(root, "test -f src/b.ts");
    const jobs = scriptedJobs();
    const gui = await start(root, jobs);
    const { preview } = JSON.parse((await post(gui, "preview")).body) as {
      preview: { status: string; detail: string };
    };
    expect(preview).toMatchObject({ status: "started" });
    expect(existsSync(path.join(root, REVIEW_FOLDER, "app/.luseen/environment/environment.json"))).toBe(true);
    expect((await post(gui, "preview-setup")).status).toBe(201);
    expect(jobs.started).toEqual([["environment", `${REVIEW_FOLDER}/app`, "--yes", "--json"]]);
  });

  it("TC-GUI-170: an invalid environment file offers Set up preview and starts nothing", async () => {
    const root = repository();
    runBranch(root);
    writeRun(root, runState(RUN));
    mkdirSync(path.join(root, ".luseen/environment"), { recursive: true });
    writeFileSync(path.join(root, ".luseen/environment/environment.json"), "{ not json");
    const gui = await start(root);
    const { preview } = JSON.parse((await post(gui, "preview")).body) as {
      preview: { status: string; detail: string };
    };
    expect(preview.status).toBe("needs-setup");
    expect(preview.detail).toContain("isn't valid");
    expect(preview.detail).toContain("Set up preview");
    expect(existsSync(path.join(root, REVIEW_FOLDER))).toBe(false);
  });

  it("TC-GUI-171: two merges at once make one merge commit and leave the working tree clean", async () => {
    const root = repository();
    runBranch(root);
    writeRun(root, runState(RUN));
    const before = git(root, "rev-parse", "HEAD");
    const gui = await start(root);
    const replies = await Promise.all([post(gui, "merge"), post(gui, "merge")]);
    expect(replies.map((reply) => reply.status).sort()).toEqual([200, 409]);
    expect(git(root, "rev-list", "--count", `${before}..HEAD`, "--merges")).toBe("1");
    expect(git(root, "status", "--porcelain", "--untracked-files=no")).toBe("");
  });
});

describe("Fixes from code review run 1", () => {
  it("TC-GUI-172: Merge into a branch other than the one checked out is refused and merges nothing", async () => {
    const root = repository();
    runBranch(root);
    writeRun(root, runState(RUN));
    const head = git(root, "rev-parse", "HEAD");
    const gui = await start(root);
    const reply = await post(gui, "merge", RUN, "release");
    expect(reply.status).toBe(409);
    expect((JSON.parse(reply.body) as { error: string }).error).toContain(
      "You confirmed merging into release, but main is checked out now.",
    );
    expect(git(root, "rev-parse", "HEAD")).toBe(head);
  });

  it("TC-GUI-173: the page can't start the review-environment job", async () => {
    const root = repository();
    const jobs = scriptedJobs();
    const gui = await start(root, jobs);
    const reply = await sendTo(gui, "POST", "/api/jobs", { command: "review-environment", folder: REVIEW_FOLDER });
    expect(reply.status).toBe(400);
    expect(jobs.started).toEqual([]);
  });

  it("TC-GUI-174: a second Preview stops the first one before replacing its files", async () => {
    const root = repository();
    runBranch(root);
    writeRun(root, runState(RUN));
    const stopped = path.join(root, "stopped.txt");
    writeEnvironment(root);
    const file = path.join(root, ".luseen/environment/environment.json");
    const environment = JSON.parse(readFileSync(file, "utf8")) as { parts: { stop: string }[] };
    environment.parts = environment.parts.map((part) => ({ ...part, stop: `echo stopped >> '${stopped}'` }));
    writeFileSync(file, JSON.stringify(environment));
    const gui = await start(root);
    await post(gui, "preview");
    expect(existsSync(stopped)).toBe(false);
    const { preview } = JSON.parse((await post(gui, "preview")).body) as { preview: { status: string } };
    expect(preview.status).toBe("started");
    expect(readFileSync(stopped, "utf8")).toBe("stopped\n");
  });

  it("TC-GUI-175: while a merge runs, Commit the project and new jobs are refused", async () => {
    const root = repository();
    runBranch(root);
    writeRun(root, runState(RUN));
    // The merge waits in its hook until the test lets it go (at most 30 s), however slow the machine is.
    const hook = path.join(root, ".git/hooks/pre-merge-commit");
    writeFileSync(
      hook,
      "#!/bin/sh\ntouch .git/merging\ni=0\nwhile [ ! -f .git/release ] && [ $i -lt 300 ]; do sleep 0.1; i=$((i+1)); done\n",
    );
    chmodSync(hook, 0o755);
    const jobs = scriptedJobs();
    const gui = await start(root, jobs);
    const merging = post(gui, "merge");
    try {
      await vi.waitFor(
        () => {
          expect(existsSync(path.join(root, ".git/merging"))).toBe(true);
        },
        { timeout: 20_000 },
      );
      for (const reply of [
        await sendTo(gui, "POST", "/api/project/commit"),
        await sendTo(gui, "POST", "/api/jobs", { command: "doctor" }),
      ]) {
        expect(reply.status).toBe(409);
        expect((JSON.parse(reply.body) as { error: string }).error).toContain("in progress");
      }
      expect(jobs.started).toEqual([]);
    } finally {
      writeFileSync(path.join(root, ".git/release"), "");
    }
    expect((await merging).status).toBe(200);
  });
});
