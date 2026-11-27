/// <reference lib="dom" />
/** An auto run's attempts, diagnoses, questions and ended jobs in the GUI (spec: gui FR-GUI-092). */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { chromium, type Browser, type Page } from "@playwright/test";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { saveRunAnswer, takeRunAnswer } from "../../src/adapters/storage/run-store.js";
import { openTaskStore } from "../../src/adapters/storage/task-store.js";
import type { JobProcess } from "../../src/application/gui-jobs.js";
import type { AgentSession, RunState, TaskRun } from "../../src/core/automation.js";
import { UsageError } from "../../src/core/errors.js";
import { makeTempFolder } from "../support/helpers.js";
import { sendTo, startTestGui, type TestGui } from "../support/gui.js";

const RUN_ID = "20261121-120000";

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

const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

/** Roadmap 1 "Payments" with tasks 1 to 3. */
function project(): string {
  const root = makeTempFolder();
  mkdirSync(path.join(root, ".luseen/sdd"), { recursive: true });
  const store = openTaskStore(path.join(root, ".luseen"), "create");
  if (store === undefined) throw new Error("No store");
  store.savePlan({
    roadmap: { title: "Payments", goal: "Card checkout" },
    milestones: [
      {
        title: "Cards",
        goal: "Pay by card",
        tasks: ["a", "b", "c"].map((key) => ({
          key,
          title: `Task ${key}`,
          description: "",
          spec: null,
          dependsOn: [],
        })),
      },
    ],
  });
  store.close();
  return root;
}

function taskRun(taskId: number, change: Partial<TaskRun>): TaskRun {
  return {
    taskId,
    title: `Task ${taskId}`,
    dependsOn: [],
    status: "running",
    branch: null,
    rounds: { specReviews: 1, qaRuns: 0, implementationReviews: 0 },
    costUsd: 0,
    reason: null,
    requirementIds: [],
    role: "developer",
    attempt: 1,
    attempts: [],
    question: null,
    answers: [],
    waitingFor: null,
    addedForTask: null,
    ...change,
  };
}

function session(id: string, taskId: number, step: string, attempt: number, started: number, ended: number | null) {
  return {
    sessionId: id,
    taskId,
    role: (step.startsWith("qa")
      ? "qa"
      : step.startsWith("diagnosis")
        ? "diagnosis"
        : "developer") as AgentSession["role"],
    step,
    attempt,
    cwd: "/w",
    transcriptPath: `/nowhere/${id}.jsonl`,
    startedAt: minutesAgo(started),
    endedAt: ended === null ? null : minutesAgo(ended),
    exitCode: ended === null ? null : 0,
    costUsd: null,
  } satisfies AgentSession;
}

/** A live run of roadmap 1, held by this test's own process. */
function writeLiveRun(root: string, tasks: readonly TaskRun[], sessions: readonly AgentSession[] = []): string {
  const state: RunState = {
    runId: RUN_ID,
    roadmapId: 1,
    roadmapTitle: "Payments",
    runBranch: `luseen/auto/${RUN_ID}/run`,
    startedAt: minutesAgo(60),
    finishedAt: null,
    outcome: null,
    model: "haiku",
    effort: "low",
    timeoutMinutes: 30,
    limitResetsAt: null,
    spentUsd: 0,
    developers: 2,
    tasks,
    skippedInProgress: [],
  };
  const folder = path.join(root, ".luseen/auto", RUN_ID);
  mkdirSync(path.join(folder, "sessions"), { recursive: true });
  writeFileSync(path.join(folder, "run.json"), JSON.stringify(state));
  for (const item of sessions)
    writeFileSync(path.join(folder, "sessions", `${item.sessionId}.json`), JSON.stringify(item));
  writeFileSync(path.join(root, ".luseen/auto/.lock"), JSON.stringify({ pid: process.pid, runId: RUN_ID }));
  return folder;
}

/** Auto jobs that run until the test ends them with a result line and an exit code. */
function heldRuns() {
  interface HeldRun {
    print: (stream: "stdout" | "stderr", chunk: string) => void;
    exit: (code: number) => void;
  }
  const runs: HeldRun[] = [];
  const startJob = (args: readonly string[]): JobProcess => {
    const run: HeldRun = { print: () => undefined, exit: () => undefined };
    if (args[0] === "auto") runs.push(run);
    return {
      onOutput: (listener) => {
        run.print = listener;
      },
      onExit: (listener) => {
        run.exit = listener;
      },
      signal: () => {
        run.exit(130);
      },
    };
  };
  const end = (result: unknown, code: number) => {
    const run = runs.shift();
    run?.print("stdout", `${JSON.stringify(result)}\n`);
    run?.exit(code);
  };
  return { startJob, end };
}

async function open(
  root: string,
  startJob?: (args: readonly string[]) => JobProcess,
): Promise<{ gui: TestGui; page: Page }> {
  const gui = await startTestGui(
    root,
    {},
    { every: () => () => undefined, ...(startJob === undefined ? {} : { startJob }) },
  );
  running.push(gui);
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  await page.goto(`http://127.0.0.1:${gui.port}/?token=${gui.token}`);
  await page.locator('[data-key="task-1"]').waitFor();
  return { gui, page };
}

describe("auto run attempts and questions in the GUI", () => {
  it("TC-GUI-147: a task's panel shows attempt 2 running, and attempt 1 with its diagnosis's cause, evidence and fix", async () => {
    const root = project();
    writeLiveRun(
      root,
      [
        taskRun(2, {
          attempt: 2,
          branch: `luseen/auto/${RUN_ID}/task-2-attempt-2`,
          attempts: [
            {
              number: 1,
              branch: `luseen/auto/${RUN_ID}/task-2`,
              failedStep: "qa",
              reason: "QA failed 3 times: the tests can't reach the database.",
              rounds: { specReviews: 1, qaRuns: 3, implementationReviews: 0 },
              permissionDenials: [],
              diagnosis: {
                cause: "environment",
                evidence: "connection refused on 5432",
                fix: "start Postgres",
                question: "",
                isCausedByLuseen: false,
              },
            },
          ],
        }),
      ],
      [
        session("9b000000-0000-4000-8000-000000000001", 2, "spec-1", 1, 50, 45),
        session("9b000000-0000-4000-8000-000000000002", 2, "qa-3", 1, 40, 30),
        session("9b000000-0000-4000-8000-000000000003", 2, "diagnosis-1", 1, 30, 25),
        session("9b000000-0000-4000-8000-000000000004", 2, "spec-1", 2, 20, null),
      ],
    );
    const { page } = await open(root);
    await page.locator('[data-key="task-2"]').click();

    const attempts = page.locator(".attempts > li");
    await expect.poll(() => attempts.count()).toBe(2);
    expect(await attempts.nth(0).locator(".step-name").textContent()).toBe("Attempt 2");
    expect(await attempts.nth(0).locator(".step-status").textContent()).toBe("Running");
    const first = attempts.nth(1);
    expect(await first.locator(".step-name").textContent()).toBe("Attempt 1");
    expect(await first.textContent()).toContain("at QA");
    expect(await first.locator(".diagnosis").textContent()).toBe(
      "CauseEnvironmentEvidenceconnection refused on 5432Fixstart Postgres",
    );
    // The diagnosis is one of the attempt's steps, and each attempt's steps are headed by its number.
    const steps = page.locator(".steps > li");
    expect(await steps.allTextContents()).toEqual(expect.arrayContaining(["Attempt 1", "Attempt 2"]));
    expect(await page.locator('.steps [data-step="diagnosis-1"] .step-name').textContent()).toBe("Diagnosis 1");
  });

  it("TC-GUI-148: a task that needs the user shows its question on its card and panel, and the answer reaches the run", async () => {
    const root = project();
    const folder = writeLiveRun(root, [
      taskRun(1, {
        status: "needs-you",
        question: "Which Stripe key?",
        reason: "Needs your answer: Which Stripe key?",
        attempts: [
          {
            number: 1,
            branch: `luseen/auto/${RUN_ID}/task-1`,
            failedStep: "qa",
            reason: "Payments need a Stripe key.",
            rounds: { specReviews: 1, qaRuns: 1, implementationReviews: 0 },
            permissionDenials: [],
            diagnosis: {
              cause: "needs-user",
              evidence: "STRIPE_SECRET_KEY is not set",
              fix: "Ask for the key.",
              question: "Which Stripe key?",
              isCausedByLuseen: false,
            },
          },
        ],
      }),
      taskRun(3, { status: "waiting", attempt: 0, dependsOn: [1], waitingFor: 1 }),
    ]);
    const { page } = await open(root);
    const card = page.locator('[data-key="task-1"]');
    await expect.poll(() => card.locator(".card-question").textContent()).toBe("Which Stripe key?");
    expect(await card.locator(".needs-you").count()).toBe(1);
    expect(await page.locator('[data-key="task-3"] .waiting').textContent()).toBe("Waiting for #1");

    await card.click();
    const question = page.locator(".run-question");
    expect(await question.locator(".question").textContent()).toBe("Which Stripe key?");
    // An empty answer is refused in place, and nothing is saved.
    await question.locator("textarea").fill("   ");
    await question.locator('button[type="submit"]').click();
    await expect.poll(() => question.locator(".error").textContent()).toBe("Type an answer first.");

    await question.locator("textarea").fill("Use the test key from 1Password");
    await question.locator('button[type="submit"]').click();
    await expect.poll(() => question.locator('[role="status"]').textContent()).toContain("Answer sent");
    expect(await question.locator("textarea").count()).toBe(0);
    // The live run takes the answer from here, and starts a new attempt with it (automated-mode TC-AUTO-083).
    expect(JSON.parse(readFileSync(path.join(folder, "answers/task-1.json"), "utf8"))).toEqual({
      answer: "Use the test key from 1Password",
    });
    expect(await takeRunAnswer(folder, 1)).toBe("Use the test key from 1Password");
  });

  it("TC-GUI-148: answering a task that isn't waiting for the user is refused with the reason", async () => {
    const root = project();
    writeLiveRun(root, [taskRun(1, {})]);
    const gui = await startTestGui(root, {}, { every: () => () => undefined });
    running.push(gui);
    const reply = await sendTo(gui, "POST", `/api/runs/${RUN_ID}/tasks/1/answer`, { answer: "Yes" });
    expect(reply.status).toBe(409);
    expect(JSON.parse(reply.body)).toEqual({ error: `Task 1 isn't waiting for your answer in run ${RUN_ID}.` });
  });

  it("TC-GUI-149: ended auto jobs say Finished, Paused or Failed from their result, and a needs-you notice opens its task", async () => {
    const root = project();
    const runs = heldRuns();
    const { gui, page } = await open(root, runs.startJob);
    const options = { roadmap: 1, developers: 1 };
    const done = (taskId: number) => ({ taskId, title: `Task ${taskId}`, status: "done", question: null });
    const resetsAt = new Date(Date.now() + 2 * 3_600_000).toISOString();
    const results = [
      { result: { status: "success", outcome: "completed", tasks: [done(1), done(2)] }, code: 0 },
      {
        result: {
          status: "success",
          outcome: "needs-you",
          tasks: [
            ...[2, 3, 4, 5, 6, 7].map(done),
            { taskId: 1, title: "Task a", status: "needs-you", question: "Which Stripe key?" },
          ],
        },
        code: 1,
      },
      {
        result: {
          status: "success",
          outcome: "limit-reached",
          limitResetsAt: resetsAt,
          tasks: [done(1), { taskId: 2, title: "Task b", status: "open", question: null }],
        },
        code: 1,
      },
      {
        result: { status: "error", exitCode: 2, errorType: "UsageError", message: "There are no roadmaps to run" },
        code: 2,
      },
    ];
    const notice = page.locator("#notice");
    for (const { result, code } of results) {
      expect((await sendTo(gui, "POST", "/api/jobs", { command: "auto", confirmed: true, options })).status).toBe(201);
      // The page sees the run going, so it announces its end.
      await page.locator('[data-view="jobs"]').click();
      await expect.poll(() => page.locator("#job-count").textContent()).toBe("1 running");
      runs.end(result, code);
      await expect.poll(() => page.locator("#job-count").textContent(), { timeout: 5_000 }).toBe("No jobs running");
      if (result.outcome === "needs-you") {
        await expect.poll(() => notice.textContent(), { timeout: 5_000 }).toContain("#1 Task a: Which Stripe key?");
      }
    }

    const titles = await page.locator("#job-list button").allTextContents();
    expect(titles[0]).toContain("Finished: all 2 done");
    expect(titles[1]).toContain("Finished: 6 done, 1 need you");
    expect(titles[2]).toMatch(/Paused: plan limit reached, resets \d/);
    expect(titles[2]).not.toContain(resetsAt);
    expect(titles[3]).toContain("Failed: There are no roadmaps to run");
    expect(titles.slice(0, 3).join(" ")).not.toContain("Failed");

    await notice.locator("button", { hasText: "Open #1" }).click();
    expect(await page.locator("#view-canvas").isVisible()).toBe(true);
    expect(await page.locator("#panel-title").textContent()).toBe("Task #1");
  });
});

describe("QA: a run that keeps going, and the PM's answers, in the GUI", () => {
  /** Rewrites the live run's run.json with a change, keeping the lock. */
  function patchRun(folder: string, change: (state: Record<string, unknown>) => Record<string, unknown>): void {
    const file = path.join(folder, "run.json");
    writeFileSync(file, JSON.stringify(change(JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>)));
  }

  it("TC-GUI-152: the board says the run waits for the usage limit until 18:00, and a task in progress but not running in it isn't shown as worked on", async () => {
    const root = project();
    const store = openTaskStore(path.join(root, ".luseen"), "create");
    store?.setStatus(2, "in-progress");
    store?.close();
    const until = new Date();
    until.setHours(18, 0, 0, 0);
    const folder = writeLiveRun(root, [taskRun(1, { status: "open", attempt: 0 }), taskRun(2, { status: "open" })]);
    patchRun(folder, (state) => ({
      ...state,
      keepGoing: true,
      waiting: {
        reason: "Claude's usage limit is reached. The run goes on when it resets.",
        until: until.toISOString(),
      },
    }));
    const { page } = await open(root);
    const frame = page.locator('[data-frame="roadmap-1"]');
    await expect.poll(() => frame.locator(".run-waiting").textContent()).toContain("usage limit is reached");
    const text = (await frame.locator(".run-waiting").textContent()) ?? "";
    const shownTime = await page.evaluate((iso) => new Date(iso).toLocaleTimeString(), until.toISOString());
    expect(text).toContain(`Until ${shownTime}`);
    expect(shownTime).toMatch(/18|6:00/);
    expect(await page.locator('[data-key="task-2"] .mode-ai').count()).toBe(0);
    expect(await page.locator('[data-key="task-2"] .card-step').count()).toBe(0);
    // The roadmap's panel says so too.
    await frame.locator('[data-action="open-roadmap"]').click();
    await expect.poll(() => page.locator("#panel-body .run-waiting").first().textContent()).toContain("usage limit");
  });

  it("QA FR-AUTO-059: a task the PM answered in a live run shows the PM's decision, and the user's answer reaches the run", async () => {
    const root = project();
    const folder = writeLiveRun(root, [
      taskRun(1, {
        status: "running",
        attempt: 2,
        answers: [{ question: "Which Stripe key?", answer: "Use a mock Stripe client", afterAttempt: 1, by: "pm" }],
      }),
    ]);
    const { page } = await open(root);
    await page.locator('[data-key="task-1"]').click();
    const section = page.locator(".run-question");
    await expect.poll(() => section.locator("h3").textContent()).toBe("Answered by the PM");
    expect(await section.textContent()).toContain("The PM decided: Use a mock Stripe client");
    await section.locator("textarea").fill("Use the team's test key");
    await section.locator('button[type="submit"]').click();
    await expect.poll(() => section.locator('[role="status"]').textContent()).toContain("Answer sent");
    expect(await takeRunAnswer(folder, 1)).toBe("Use the team's test key");
  });

  it("QA FR-AUTO-059: answering a PM-answered task is refused once its run has ended", async () => {
    const root = project();
    const folder = writeLiveRun(root, [
      taskRun(1, {
        status: "waiting",
        answers: [{ question: "Which Stripe key?", answer: "Use a mock", afterAttempt: 1, by: "pm" }],
      }),
      taskRun(2, {
        status: "done",
        answers: [{ question: "Which account?", answer: "Use a mock", afterAttempt: 1, by: "pm" }],
      }),
    ]);
    // A task already done takes no more answers, since nothing would read them.
    await expect(saveRunAnswer(root, RUN_ID, 2, "Mine")).rejects.toThrow(`Task 2 isn't waiting for your answer`);
    await saveRunAnswer(root, RUN_ID, 1, "Mine");
    expect(await takeRunAnswer(folder, 1)).toBe("Mine");
    patchRun(folder, (state) => ({ ...state, finishedAt: new Date().toISOString(), outcome: "completed" }));
    await expect(saveRunAnswer(root, RUN_ID, 1, "Mine")).rejects.toThrow(`Task 1 isn't waiting for your answer`);
    // A user's answer replaces the PM's, so the task no longer takes another without being asked.
    patchRun(folder, (state) => ({ ...state, finishedAt: null, outcome: null }));
    const withUser = JSON.parse(readFileSync(path.join(folder, "run.json"), "utf8")) as RunState;
    patchRun(folder, (state) => ({
      ...state,
      tasks: withUser.tasks.map((item) => ({
        ...item,
        answers: [...item.answers, { question: "Which Stripe key?", answer: "Mine", afterAttempt: 2 }],
      })),
    }));
    await expect(saveRunAnswer(root, RUN_ID, 1, "Again")).rejects.toThrow(UsageError);
  });

  it("QA FR-GUI-093: a run.json saved before answers, waiting and taken-back tasks existed still shows on the board", async () => {
    const root = project();
    const folder = writeLiveRun(root, [taskRun(1, {}), taskRun(2, { status: "needs-you", question: "Which key?" })]);
    patchRun(folder, (state) => {
      const older = { ...state, tasks: (state.tasks as Record<string, unknown>[]).map((task) => ({ ...task })) };
      for (const key of ["keepGoing", "waiting", "takenBack"]) Reflect.deleteProperty(older, key);
      for (const task of older.tasks) Reflect.deleteProperty(task, "answers");
      return older;
    });
    const { page } = await open(root);
    await expect.poll(() => page.locator('[data-key="task-2"] .card-question').textContent()).toBe("Which key?");
    expect(await page.locator('[data-frame="roadmap-1"] .run-waiting').count()).toBe(0);
    await page.locator('[data-key="task-1"]').click();
    expect(await page.locator("#panel-title").textContent()).toBe("Task #1");
    expect(await page.locator(".run-question").count()).toBe(0);
    await page.locator('[data-key="task-2"]').click();
    await expect.poll(() => page.locator(".run-question h3").textContent()).toBe("Waiting for you");
  });
});
