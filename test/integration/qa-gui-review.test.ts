/// <reference lib="dom" />
/** QA for reviewing a finished run from the GUI: edge cases of its review, preview and merge (spec: gui). */
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { chromium, type Browser } from "@playwright/test";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { openTaskStore } from "../../src/adapters/storage/task-store.js";
import type { RunState } from "../../src/core/automation.js";
import type { CanvasView } from "../../src/core/canvas.js";
import { makeTempFolder, writeProject } from "../support/helpers.js";
import { sendTo, startTestGui, type TestGui } from "../support/gui.js";

const RUN = "20261125-100000";
const RUN_BRANCH = `luseen/auto/${RUN}/run`;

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

function saveRoadmap(project: string): void {
  const store = openTaskStore(path.join(project, ".luseen"), "create");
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
}

/** A committed repository on `main`; the project is `sub` inside it when given. Returns the project folder. */
function repository(sub = ""): { repo: string; project: string } {
  const repo = makeTempFolder();
  const prefix = sub === "" ? "" : `${sub}/`;
  writeProject(repo, {
    "README.md": "# App\n",
    [`${prefix}src/a.ts`]: "export const a = 1;\n",
    ".gitignore": ".luseen/\n",
    [`${prefix}.luseen/sdd/README.md`]: "# Specs\n",
  });
  git(repo, "init", "-q", "-b", "main");
  git(repo, "config", "user.email", "dev@example.com");
  git(repo, "config", "user.name", "Dev");
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "start");
  const project = path.join(repo, sub);
  saveRoadmap(project);
  return { repo, project };
}

function runBranch(project: string, file = "src/b.ts"): string {
  git(project, "checkout", "-q", "-b", RUN_BRANCH);
  writeFileSync(path.join(project, file), "export const b = 1;\n");
  git(project, "add", file);
  git(project, "commit", "-q", "-m", "Task b");
  const tip = git(project, "rev-parse", "HEAD");
  git(project, "checkout", "-q", "main");
  return tip;
}

function writeRun(project: string, change: Partial<RunState> = {}): void {
  const task = (taskId: number) => ({
    taskId,
    title: `Task ${taskId}`,
    dependsOn: [],
    status: "done" as const,
    branch: `luseen/auto/${RUN}/task-${taskId}`,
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
  const state: RunState = {
    runId: RUN,
    roadmapId: 1,
    roadmapTitle: "Launch",
    runBranch: RUN_BRANCH,
    startedAt: "2026-11-25T10:00:00.000Z",
    finishedAt: "2026-11-25T11:00:00.000Z",
    outcome: "completed",
    model: "haiku",
    effort: "low",
    timeoutMinutes: 30,
    limitResetsAt: null,
    spentUsd: 0,
    developers: 1,
    tasks: [task(1), task(2)],
    skippedInProgress: [],
    ...change,
  };
  const folder = path.join(project, ".luseen/auto", RUN);
  mkdirSync(path.join(folder, "logs"), { recursive: true });
  writeFileSync(path.join(folder, "run.json"), JSON.stringify(state));
  writeFileSync(path.join(folder, "report.md"), `# Automated run ${RUN}\n`);
}

function writeEnvironment(folder: string): void {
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
          start: "true",
          stop: "true",
          url: "http://app.localhost:3000",
          fallbackUrl: "http://localhost:3000",
          review: "Look.",
        },
      ],
    }),
  );
}

async function start(root: string): Promise<TestGui> {
  const gui = await startTestGui(root);
  running.push(gui);
  return gui;
}

const canvasOf = async (gui: TestGui) =>
  JSON.parse((await sendTo(gui, "GET", "/api/canvas")).body) as { canvas: CanvasView };

const post = (gui: TestGui, action: string) =>
  sendTo(gui, "POST", `/api/runs/${RUN}/${action}`, action === "merge" ? { into: "main" } : undefined);

const mergeHead = (root: string) =>
  spawnSync("git", ["rev-parse", "-q", "--verify", "MERGE_HEAD"], { cwd: root }).status;

describe("QA: reviewing a finished run", () => {
  it("QA: TC-GUI-165 an untracked file the merge would overwrite refuses, leaves no merge going, and says why", async () => {
    const { project } = repository();
    runBranch(project);
    writeRun(project);
    writeFileSync(path.join(project, "src/b.ts"), "mine\n");
    const head = git(project, "rev-parse", "HEAD");
    const gui = await start(project);
    const reply = await post(gui, "merge");
    expect(reply.status).toBe(409);
    expect((JSON.parse(reply.body) as { error: string }).error).toMatch(/src\/b\.ts|untracked/i);
    expect(git(project, "rev-parse", "HEAD")).toBe(head);
    expect(mergeHead(project)).not.toBe(0);
  });

  it("QA: TC-GUI-165 a cherry-pick in progress refuses the merge", async () => {
    const { project } = repository();
    runBranch(project);
    writeRun(project);
    git(project, "checkout", "-q", "-b", "side");
    writeFileSync(path.join(project, "README.md"), "# Side\n");
    git(project, "commit", "-q", "-am", "side");
    git(project, "checkout", "-q", "main");
    writeFileSync(path.join(project, "README.md"), "# Main\n");
    git(project, "commit", "-q", "-am", "main");
    spawnSync("git", ["cherry-pick", "side"], { cwd: project });
    const gui = await start(project);
    const reply = await post(gui, "merge");
    expect(reply.status).toBe(409);
    expect((JSON.parse(reply.body) as { error: string }).error).toContain("CHERRY_PICK_HEAD");
  });

  it("QA: two browsers press Merge at once: one merges, the other says nothing is left or a merge is going", async () => {
    const { project } = repository();
    runBranch(project);
    writeRun(project);
    const gui = await start(project);
    const replies = await Promise.all([post(gui, "merge"), post(gui, "merge")]);
    const statuses = replies.map((reply) => reply.status).sort();
    expect(statuses).toEqual([200, 409]);
    expect(git(project, "rev-list", "--count", "--merges", "HEAD")).toBe("1");
    expect(mergeHead(project)).not.toBe(0);
    expect(git(project, "status", "--porcelain")).toBe("");
    const refused = replies.find((reply) => reply.status === 409);
    // Edge case "Two browsers press Merge at once": the second says nothing is left to merge, or a merge is going.
    expect((JSON.parse(refused?.body ?? "{}") as { error: string }).error).toMatch(/already merged|in progress/);
  });

  it("QA: a deleted run branch makes Preview and Merge not found", async () => {
    const { project } = repository();
    runBranch(project);
    writeRun(project);
    git(project, "branch", "-D", RUN_BRANCH);
    const gui = await start(project);
    expect((await post(gui, "merge")).status).toBe(404);
    expect((await post(gui, "preview")).status).toBe(404);
  });

  it("QA: FR-GUI-098 an invalid environment.json makes Preview say so and offer Set up preview", async () => {
    const { project } = repository();
    runBranch(project);
    writeRun(project);
    mkdirSync(path.join(project, ".luseen/environment"), { recursive: true });
    writeFileSync(path.join(project, ".luseen/environment/environment.json"), "{ not json");
    const gui = await start(project);
    const reply = await post(gui, "preview");
    expect(reply.status).toBe(200);
    const { preview } = JSON.parse(reply.body) as { preview: { status: string; detail: string } };
    expect(preview.detail).toMatch(/valid/);
    // FR-GUI-098: "no valid environment.json" must offer Set up preview, which the page shows for needs-setup.
    expect(preview.status).toBe("needs-setup");
  });

  it("QA: a project that isn't a Git repository still loads its canvas, with no review", async () => {
    const project = makeTempFolder();
    writeProject(project, { ".luseen/sdd/README.md": "# Specs\n" });
    saveRoadmap(project);
    writeRun(project);
    const gui = await start(project);
    const reply = await sendTo(gui, "GET", "/api/canvas");
    expect(reply.status).toBe(200);
    expect((JSON.parse(reply.body) as { canvas: CanvasView }).canvas.roadmaps[0]?.review).toBeNull();
    expect((await post(gui, "merge")).status).toBe(404);
    const page = await (await browser.newContext()).newPage();
    await page.goto(`http://127.0.0.1:${gui.port}/?token=${gui.token}`);
    await page.locator(".frame").first().waitFor();
    expect(await page.getByRole("button", { name: "Ready to review: the run of Launch" }).count()).toBe(0);
  });

  it("QA: a project in a subfolder of its repository is reviewed and merged", async () => {
    const { repo, project } = repository("app");
    runBranch(project);
    writeRun(project);
    const gui = await start(project);
    const review = (await canvasOf(gui)).canvas.roadmaps[0]?.review;
    expect(review).toMatchObject({ commits: 1, fileCount: 1, isMerged: false });
    expect((await post(gui, "merge")).status).toBe(200);
    expect(git(repo, "log", "-1", "--format=%s")).toBe(`Merge luseen run ${RUN}: roadmap #1 Launch`);
    expect((await canvasOf(gui)).canvas.roadmaps[0]?.review?.isMerged).toBe(true);
  });

  it("QA: a project in a subfolder previews from that subfolder of the review worktree", async () => {
    const { project } = repository("app");
    runBranch(project);
    writeRun(project);
    mkdirSync(path.join(project, ".luseen/environment"), { recursive: true });
    writeFileSync(
      path.join(project, ".luseen/environment/environment.json"),
      JSON.stringify({
        version: 1,
        alias: "app",
        parts: [
          {
            name: "web",
            type: "web",
            start: "test -f src/b.ts && pwd > started.txt",
            stop: "true",
            url: "http://app.localhost:3000",
            fallbackUrl: "http://localhost:3000",
            review: "Look.",
          },
        ],
      }),
    );
    const gui = await start(project);
    const { preview } = JSON.parse((await post(gui, "preview")).body) as {
      preview: { status: string; detail: string };
    };
    // The run's project files are in `app/` of the worktree, where the environment's commands expect them.
    expect(preview.status).toBe("started");
  });
  it("QA: TC-GUI-171 Preview while a merge is going is refused, and works once the merge ends", async () => {
    const { project } = repository();
    runBranch(project);
    writeRun(project);
    writeEnvironment(project);
    // A slow merge: the hook Git runs before the merge commit waits a little.
    const hook = path.join(project, ".git/hooks/pre-merge-commit");
    writeFileSync(hook, "#!/bin/sh\nsleep 2\n");
    chmodSync(hook, 0o755);
    const gui = await start(project);
    const merging = post(gui, "merge");
    await new Promise((resolve) => setTimeout(resolve, 500));
    const during = await post(gui, "preview");
    expect(during.status).toBe(409);
    expect((JSON.parse(during.body) as { error: string }).error).toContain("already in progress");
    expect((await merging).status).toBe(200);
    expect(git(project, "status", "--porcelain", "--untracked-files=no")).toBe("");
    const after = JSON.parse((await post(gui, "preview")).body) as { preview: { status: string } };
    expect(after.preview.status).toBe("started");
  });

  it("QA: TC-GUI-170 a valid environment made by Set up preview replaces the project's invalid one", async () => {
    const { project } = repository();
    runBranch(project);
    writeRun(project);
    mkdirSync(path.join(project, ".luseen/environment"), { recursive: true });
    writeFileSync(path.join(project, ".luseen/environment/environment.json"), "{ not json");
    const review = `.luseen/auto/${RUN}/worktrees/review`;
    // Set up preview's job, as the DevOps agent leaves it: a valid environment in the review worktree.
    const gui = await startTestGui(
      project,
      {},
      {
        startJob: () => ({
          onOutput: () => undefined,
          onExit: (listener) => {
            void Promise.resolve().then(() => {
              writeEnvironment(path.join(project, review));
              listener(0);
            });
          },
          signal: () => undefined,
        }),
      },
    );
    running.push(gui);
    const { job } = JSON.parse((await post(gui, "preview-setup")).body) as { job: { id: string } };
    await vi.waitFor(async () => {
      const current = JSON.parse((await sendTo(gui, "GET", `/api/jobs/${job.id}`)).body) as {
        job: { isRunning: boolean };
      };
      expect(current.job.isRunning).toBe(false);
    });
    const { preview } = JSON.parse((await post(gui, "preview")).body) as { preview: { status: string } };
    expect(preview.status).toBe("started");
    expect(readFileSync(path.join(project, ".luseen/environment/environment.json"), "utf8")).toContain('"web"');
  });
});

describe("QA run 3: the review cache, and the page end to end", () => {
  it("QA: the review follows HEAD moving, the run branch moving, a branch switch and a deleted branch", async () => {
    const { project } = repository();
    runBranch(project);
    writeRun(project);
    const gui = await start(project);
    const review = async () => (await canvasOf(gui)).canvas.roadmaps[0]?.review;
    expect(await review()).toMatchObject({ commits: 1, fileCount: 1, currentBranch: "main", isMerged: false });
    // The run branch moves on.
    git(project, "checkout", "-q", RUN_BRANCH);
    writeFileSync(path.join(project, "src/c.ts"), "export const c = 1;\n");
    git(project, "add", "src/c.ts");
    git(project, "commit", "-q", "-m", "More");
    git(project, "checkout", "-q", "main");
    expect(await review()).toMatchObject({ commits: 2, fileCount: 2, files: ["src/b.ts", "src/c.ts"] });
    // HEAD moves: main merges the run's first commit, so one commit and one file are left to bring.
    git(project, "merge", "-q", "--no-ff", "-m", "part", `${RUN_BRANCH}~1`);
    expect(await review()).toMatchObject({ commits: 1, fileCount: 1, files: ["src/c.ts"] });
    // Another branch is checked out at the same commit: the same counts, the new branch's name.
    git(project, "checkout", "-q", "-b", "release");
    expect(await review()).toMatchObject({ currentBranch: "release", commits: 1 });
    git(project, "checkout", "-q", "--detach");
    expect(await review()).toMatchObject({ currentBranch: null });
    git(project, "checkout", "-q", "main");
    // The branch is deleted by hand.
    git(project, "branch", "-D", RUN_BRANCH);
    expect(await review()).toBeNull();
  });

  it("QA: Merge from the page sends the confirmed branch, merges, and then says merged", async () => {
    const { project } = repository();
    const tip = runBranch(project);
    writeRun(project);
    const gui = await start(project);
    const page = await (await browser.newContext()).newPage();
    await page.goto(`http://127.0.0.1:${gui.port}/?token=${gui.token}`);
    await page.getByRole("button", { name: "Ready to review: the run of Launch" }).click();
    const section = page.locator("#review");
    const sent: string[] = [];
    page.on("request", (request) => {
      if (request.url().endsWith(`/api/runs/${RUN}/merge`)) sent.push(request.postData() ?? "");
    });
    await section.getByRole("button", { name: "Merge into main" }).click();
    await page.locator('#confirm button[value="confirm"], #confirm button:not([value="cancel"])').first().click();
    await expect.poll(() => section.textContent(), { timeout: 5_000 }).toContain("Merged into main.");
    expect(sent.map((body) => JSON.parse(body) as unknown)).toEqual([{ into: "main" }]);
    expect(git(project, "log", "-1", "--format=%P").split(" ")[1]).toBe(tip);
    expect(await section.getByRole("button", { name: "Merge into main" }).count()).toBe(0);
    expect(await page.getByRole("button", { name: "Ready to review: the run of Launch" }).count()).toBe(0);
  });

  it("QA: Set up preview from the page, then the preview starts with the environment it made", async () => {
    const { project } = repository();
    runBranch(project);
    writeRun(project);
    const review = `.luseen/auto/${RUN}/worktrees/review`;
    const started: string[][] = [];
    const gui = await startTestGui(
      project,
      {},
      {
        startJob: (args) => {
          started.push([...args]);
          return {
            onOutput: () => undefined,
            onExit: (listener) => {
              setTimeout(() => {
                writeEnvironment(path.join(project, review));
                listener(0);
              }, 300);
            },
            signal: () => undefined,
          };
        },
      },
    );
    running.push(gui);
    const page = await (await browser.newContext()).newPage();
    await page.goto(`http://127.0.0.1:${gui.port}/?token=${gui.token}`);
    await page.getByRole("button", { name: "Ready to review: the run of Launch" }).click();
    const section = page.locator("#review");
    await section.getByRole("button", { name: "Preview", exact: true }).click();
    await section.getByRole("button", { name: "Set up preview" }).click();
    await expect
      .poll(() => section.locator(".review-result").textContent(), { timeout: 10_000 })
      .toContain("http://app.localhost:3000");
    expect(started).toEqual([["environment", review, "--yes", "--json"]]);
    expect(readFileSync(path.join(project, ".luseen/environment/environment.json"), "utf8")).toContain('"web"');
  });
});
