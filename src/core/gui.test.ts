import { describe, expect, it } from "vitest";
import { unknownModelMessage } from "./option-rules.js";
import { GUI_CONTENT_SECURITY_POLICY, HTTP_STATUS } from "./constants/gui.js";
import {
  appendOutput,
  blockingJob,
  checkAccess,
  describeJob,
  exitMeaning,
  jobArgs,
  jobRequestSchema,
  matchRoute,
  NO_OUTPUT,
  readCookie,
  runEnd,
  SECURITY_HEADERS,
  splitLines,
  type GuiRequest,
  type JobKind,
} from "./gui.js";

const PORT = 4417;
const TOKEN = "t".repeat(43);
const request = (change: Partial<GuiRequest> & { headers?: Record<string, string> }): GuiRequest => ({
  method: "GET",
  path: "/api/jobs",
  query: {},
  readBody: () => Promise.resolve(undefined),
  ...change,
  headers: { host: `127.0.0.1:${PORT}`, "x-luseen-token": TOKEN, ...change.headers },
});
const access = (change: Parameters<typeof request>[0]) => checkAccess(request(change), { port: PORT, token: TOKEN });

describe("access", () => {
  it("TC-GUI-014: only this machine's own host names are served, and changes only come from the GUI's origin", () => {
    expect(access({ headers: { host: `evil.example:${PORT}` } })).toEqual({ kind: "denied", status: 403 });
    expect(access({ headers: { host: `127.0.0.1:${PORT}` } }).kind).toBe("allowed");
    expect(access({ headers: { host: `localhost:${PORT}` } }).kind).toBe("allowed");
    expect(access({ headers: { host: `127.0.0.1:${PORT + 1}` } }).kind).toBe("denied");
    expect(access({ method: "POST", headers: { origin: "http://evil.example" } })).toEqual({
      kind: "denied",
      status: HTTP_STATUS.forbidden,
    });
    expect(access({ method: "POST", headers: { origin: `http://localhost:${PORT}` } }).kind).toBe("allowed");
    expect(access({ method: "POST" }).kind).toBe("allowed");
    expect(access({ headers: { host: "127.0.0.1" } }).kind).toBe("denied");
  });

  it("TC-GUI-014: on port 80, browsers leave the port out of the host and origin, and that's allowed", () => {
    const onPort80 = (headers: Record<string, string>, method = "GET") =>
      checkAccess(request({ method, headers: { ...headers } }), { port: 80, token: TOKEN }).kind;
    expect(onPort80({ host: "127.0.0.1" })).toBe("allowed");
    expect(onPort80({ host: "localhost:80" })).toBe("allowed");
    expect(onPort80({ host: "127.0.0.1", origin: "http://127.0.0.1" }, "POST")).toBe("allowed");
    expect(onPort80({ host: "evil.example" })).toBe("denied");
  });

  it("TC-GUI-012: a missing or wrong token is refused; the header or the cookie lets a request in", () => {
    const noToken = { "x-luseen-token": "" };
    expect(access({ headers: noToken })).toEqual({ kind: "denied", status: HTTP_STATUS.unauthorized });
    expect(access({ headers: { "x-luseen-token": `${TOKEN.slice(1)}x` } }).kind).toBe("denied");
    expect(access({ headers: { ...noToken, cookie: `a=1; luseen_token_${PORT}=${TOKEN}` } })).toEqual({
      kind: "allowed",
      isFirstLoad: false,
    });
    expect(access({ headers: { ...noToken, cookie: `luseen_token_${PORT + 1}=${TOKEN}` } }).kind).toBe("denied");
  });

  it("TC-GUI-013: only the first page load may carry the token in its query", () => {
    const noToken = { "x-luseen-token": "" };
    expect(access({ path: "/", query: { token: TOKEN }, headers: noToken })).toEqual({
      kind: "allowed",
      isFirstLoad: true,
    });
    expect(access({ path: "/api/jobs", query: { token: TOKEN }, headers: noToken }).kind).toBe("denied");
    expect(access({ method: "POST", path: "/", query: { token: TOKEN }, headers: noToken }).kind).toBe("denied");
    expect(readCookie("a=1; b=two=2", "b")).toBe("two=2");
  });

  it("TC-GUI-017: every response carries a content security policy of the GUI's own files only", () => {
    expect(SECURITY_HEADERS["content-security-policy"]).toBe(GUI_CONTENT_SECURITY_POLICY);
    const sources = GUI_CONTENT_SECURITY_POLICY.split(";").flatMap((part) => part.trim().split(" ").slice(1));
    expect(sources.every((source) => source === "'self'" || source === "'none'")).toBe(true);
  });
});

describe("routes", () => {
  it("TC-GUI-015: only listed paths and well-formed IDs are routes", () => {
    expect(matchRoute("GET", "/")).toEqual({ name: "page" });
    expect(matchRoute("GET", "/assets/app.js")).toEqual({ name: "asset", file: "app.js" });
    expect(matchRoute("GET", "/api/jobs/job-12/events")).toEqual({ name: "job-events", id: "job-12" });
    expect(matchRoute("POST", "/api/jobs/job-3/cancel")).toEqual({ name: "cancel-job", id: "job-3" });
    for (const path of [
      "/assets/index.ts",
      "/assets/../package.json",
      "/.env",
      "/api/jobs/1;rm",
      "/api/jobs/job-0",
      "/api/jobs/../x",
      "/api/jobs/job-1/../../x",
      "/api/project/x",
    ])
      expect(matchRoute("GET", path)).toBeUndefined();
    expect(matchRoute("DELETE", "/api/jobs")).toBeUndefined();
  });
});

describe("jobs", () => {
  const generate = (options: Record<string, unknown>) =>
    jobArgs(jobRequestSchema.parse({ command: "generate", confirmed: true, options }));

  it("TC-GUI-019: text from the browser is only ever an option's value", () => {
    const args = generate({ include: ["; rm -rf ~"], exclude: ["--force"], model: "sonnet" });
    expect(args).toContain("--include=; rm -rf ~");
    expect(args).toContain("--exclude=--force");
    expect(args).toContain("--model=sonnet");
    expect(args).not.toContain("--force");
    expect(jobRequestSchema.safeParse({ command: "rm" }).success).toBe(false);
    expect(
      jobRequestSchema.safeParse({ command: "generate", confirmed: true, options: { model: "--x" } }).success,
    ).toBe(false);
    expect(jobRequestSchema.safeParse({ command: "doctor", extra: "--force" }).success).toBe(false);
  });

  it("TC-GUI-022: generate's values are checked with the CLI's limits before a job starts", () => {
    const parse = (options: Record<string, unknown>) =>
      jobRequestSchema.safeParse({ command: "generate", confirmed: true, options }).success;
    expect(parse({ maxFiles: 0 })).toBe(false);
    expect(parse({ provider: "other" })).toBe(false);
    expect(parse({ concurrency: 4, maxBudgetUsd: 2.5 })).toBe(true);
    // FR-GUI-016: unanswered, generate is a request for its questions, never a run.
    expect(jobRequestSchema.parse({ command: "generate", options: {} })).toMatchObject({ confirmed: false });
  });

  it("TC-GUI-022: a refused value gets the CLI's own message", () => {
    const message = (options: Record<string, unknown>) => {
      const result = jobRequestSchema.safeParse({ command: "generate", confirmed: true, options });
      return result.success ? undefined : result.error.issues[0]?.message;
    };
    expect(message({ maxFiles: 0 })).toBe(
      "option '--max-files <n>' argument '0' is invalid. It must be a whole number from 1 or more.",
    );
    expect(message({ provider: "nope" })).toBe(
      "option '--provider <name>' argument 'nope' is invalid. It must be one of: auto, claude-cli, anthropic-api.",
    );
    expect(message({ concurrency: 20 })).toBe(
      "option '--concurrency <n>' argument '20' is invalid. It must be a whole number from 1 to 16.",
    );
    expect(message({ maxBudgetUsd: 0 })).toBe(
      "option '--max-budget-usd <n>' argument '0' is invalid. It must be a number above 0.",
    );
    expect(message({ model: "gpt" })).toBe(unknownModelMessage("gpt", "--model"));
    expect(message({ model: "gpt" })).toMatch(/^"gpt" from --model isn't a known model\.\n\nModels \(--model\):/);
  });

  it("TC-GUI-045: each command runs with --json where the CLI has it, and is shown as typed", () => {
    expect(jobArgs({ command: "doctor" })).toEqual(["doctor", "--json"]);
    expect(jobArgs({ command: "skills", force: true })).toEqual(["skills", "--force", "--json"]);
    expect(jobArgs({ command: "clean" })).toEqual(["clean", "--yes"]);
    expect(jobArgs({ command: "model-list" })).toEqual(["model", "--list", "--json"]);
    expect(jobArgs({ command: "model-reset" })).toEqual(["model", "--reset", "--json"]);
    expect(jobArgs({ command: "model-set", model: "opus", effort: "high" })).toEqual([
      "model",
      "--model=opus",
      "--effort=high",
      "--json",
    ]);
    expect(
      jobArgs(
        jobRequestSchema.parse({
          command: "environment",
          confirmed: true,
          options: { model: "haiku", maxBudgetUsd: 1 },
        }),
      ),
    ).toEqual(["environment", "--yes", "--model=haiku", "--max-budget-usd=1", "--json"]);
    expect(jobArgs(jobRequestSchema.parse({ command: "generate-preview", options: { noGit: true } }))).toEqual([
      "--dry-run",
      "--json",
      "--no-git",
    ]);
    expect(describeJob(["--include=a b", "doctor"])).toBe('luseen "--include=a b" doctor');
    expect(exitMeaning(0)).toBe("Finished");
    expect(exitMeaning(130)).toBe("Stopped");
    expect(exitMeaning(9)).toBe("Exited with code 9");
  });

  it("TC-GUI-049: commands that change the same files never run together", () => {
    const running = (kind: JobKind) => [{ kind, id: "job-1" }];
    expect(blockingJob("clean", running("generate"))?.id).toBe("job-1");
    expect(blockingJob("skills", running("generate"))?.id).toBe("job-1");
    expect(blockingJob("generate", running("generate"))?.id).toBe("job-1");
    expect(blockingJob("doctor", running("generate"))).toBeUndefined();
    expect(blockingJob("doctor", running("doctor"))).toBeUndefined();
    const none: { readonly kind: JobKind }[] = [];
    expect(blockingJob("generate", none)).toBeUndefined();
  });

  it("TC-GUI-048: only the newest lines are kept, and the number dropped is counted", () => {
    const line = (text: string) => ({ stream: "stdout" as const, text });
    const first = appendOutput(NO_OUTPUT, ["a", "b", "c"].map(line), 4);
    const second = appendOutput(first, ["d", "e", "f"].map(line), 4);
    expect(second.lines.map((item) => item.text)).toEqual(["c", "d", "e", "f"]);
    expect(second.dropped).toBe(2);
    expect(splitLines("pa", "rt\r\nnext\nhal")).toEqual({ lines: ["part", "next"], carry: "hal" });
  });

  it("TC-GUI-149: an ended auto job's meaning comes from its result, and only a failed run says Failed", () => {
    const out = (value: unknown) => [{ stream: "stdout" as const, text: JSON.stringify(value) }];
    const done = (taskId: number) => ({ taskId, title: `Task ${taskId}`, status: "done", question: null });
    const asking = { taskId: 1, title: "Task 1", status: "needs-you", question: "Which Stripe key?" };
    expect(runEnd(0, out({ status: "success", outcome: "completed", tasks: [done(1), done(2)] }))).toMatchObject({
      exitMeaning: "Finished: all 2 done",
      runResult: { outcome: "completed", done: 2, needYou: 0, questions: [] },
    });
    const needsYou = runEnd(
      1,
      out({ status: "success", outcome: "needs-you", tasks: [...[2, 3, 4, 5, 6, 7].map(done), asking] }),
    );
    expect(needsYou.exitMeaning).toBe("Finished: 6 done, 1 need you");
    expect(needsYou.runResult?.questions).toEqual([{ taskId: 1, title: "Task 1", question: "Which Stripe key?" }]);
    expect(
      runEnd(1, out({ status: "success", outcome: "partial", tasks: [done(1), { ...done(2), status: "blocked" }] }))
        .exitMeaning,
    ).toBe("Finished: 1 done, 1 need you");
    expect(
      runEnd(
        1,
        out({ status: "success", outcome: "limit-reached", limitResetsAt: "2026-11-21T18:00:00.000Z", tasks: [] }),
      ).exitMeaning,
    ).toBe("Paused: plan limit reached, resets 2026-11-21T18:00:00.000Z");
    expect(runEnd(2, out({ status: "error", exitCode: 2, message: "There are no roadmaps to run" })).exitMeaning).toBe(
      "Failed: There are no roadmaps to run",
    );
    // A crash with no JSON result says what it printed last; a stopped run is Stopped.
    expect(runEnd(1, [{ stream: "stderr", text: "TypeError: boom" }]).exitMeaning).toBe("Failed: TypeError: boom");
    expect(runEnd(130, out({ status: "error", message: "The automated run was stopped." }))).toEqual({
      exitMeaning: "Stopped",
      runResult: null,
    });
  });

  it("FR-GUI-092: an answer to a run's question has its own route, by run and task", () => {
    expect(matchRoute("POST", "/api/runs/20261121-120000/tasks/7/answer")).toEqual({
      name: "run-answer",
      runId: "20261121-120000",
      taskId: 7,
    });
    expect(matchRoute("POST", "/api/runs/20261121-120000/tasks/0/answer")).toBeUndefined();
    expect(matchRoute("POST", "/api/runs/../tasks/1/answer")).toBeUndefined();
  });
});

describe("TC-GUI-173: the review-environment job's folder", () => {
  const review = ".luseen/auto/20261125-100000/worktrees/review";
  it.each([
    [`${review}/app`, true],
    [`${review}/../x`, false],
    [`${review}/.`, false],
    [`x/${review}`, false],
    [".luseen/auto/not-a-run/worktrees/review", false],
    ["xluseen/auto/20261125-100000/worktrees/review", false],
  ])("%s accepted: %s", (folder, isAccepted) => {
    const parsed = jobRequestSchema.safeParse({ command: "review-environment", folder });
    expect(parsed.success).toBe(isAccepted);
    if (parsed.success) expect(jobArgs(parsed.data)).toEqual(["environment", folder, "--yes", "--json"]);
  });
});
