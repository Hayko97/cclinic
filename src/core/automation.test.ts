import { describe, expect, it } from "vitest";
import { devopsInstructions } from "./agent-skills.js";
import {
  boundedText,
  canAddTaskFor,
  decideAfterAttempt,
  integrationBranchName,
  taskIdOfMerge,
  taskMergeMessage,
  decideOutcome,
  buildDeveloperPrompt,
  buildDiagnosisPrompt,
  buildMissingWorkPrompt,
  buildImplementationReviewPrompt,
  buildQaPrompt,
  buildSpecReviewPrompt,
  commitMessage,
  createRunId,
  findRunCycle,
  markWaitingFor,
  notificationText,
  parseMissingWork,
  planRun,
  readyTasks,
  renderPlan,
  renderReport,
  runOrder,
  selectRoadmapTasks,
  pickEarlierRuns,
  broughtInRunOf,
  bringInMessage,
  answersInForce,
  type AttemptRecord,
  type Diagnosis,
  type FailedStep,
  type RunState,
  type TaskContext,
  type TaskRun,
} from "./automation.js";
import { buildRoadmap, type Roadmap, type Task, type TaskStatus } from "./tasks.js";

const TIME = "2026-11-09T08:05:03.000Z";
const task = (
  id: number,
  dependsOn: number[] = [],
  status: TaskStatus = "open",
  milestoneId: number | null = 1,
): Task => ({
  id,
  title: `T${id}`,
  description: null,
  status,
  milestoneId,
  spec: null,
  dependsOn,
  createdAt: TIME,
  updatedAt: TIME,
  addedBy: "user",
  addedInRun: null,
  addedForTask: null,
  role: "developer",
  workflow: "on",
  qa: "ask",
});

const run = (taskId: number, dependsOn: number[] = [], status: TaskRun["status"] = "waiting"): TaskRun => ({
  taskId,
  title: `T${taskId}`,
  dependsOn,
  status,
  branch: null,
  rounds: { specReviews: 0, qaRuns: 0, implementationReviews: 0 },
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
});

const context: TaskContext = {
  task: { ...task(7), title: "Lock accounts", description: "After 5 failures", spec: "auth" },
  roadmapTitle: "Launch",
  roadmapGoal: "First release",
  milestoneTitle: "Security",
  milestoneGoal: "Stop guessing",
  docsPath: ".luseen/sdd",
  attempts: [],
  answers: [],
};

describe("run IDs and branches", () => {
  it("TC-AUTO-015: the run ID is the UTC time, with a suffix when it's taken", () => {
    const now = new Date(TIME);
    expect(createRunId(now, () => false)).toBe("20261109-080503");
    const taken = new Set(["20261109-080503"]);
    expect(createRunId(now, (id) => taken.has(id))).toBe("20261109-080503-2");
    taken.add("20261109-080503-2");
    expect(createRunId(now, (id) => taken.has(id))).toBe("20261109-080503-3");
  });
});

describe("choosing and ordering tasks", () => {
  const roadmap = (tasks: Task[]): Roadmap => ({
    id: 1,
    title: "R",
    goal: null,
    createdAt: TIME,
    status: "planned",
    milestones: [{ id: 1, roadmapId: 1, title: "M", goal: null, position: 1, createdAt: TIME, tasks }],
  });

  it("TC-AUTO-001: open and blocked tasks run; done ones don't; in-progress ones are left alone", () => {
    const { selected, inProgress } = selectRoadmapTasks(
      roadmap([task(1), task(2, [], "blocked"), task(3, [], "done"), task(4, [], "in-progress")]),
      (id) => id === 4,
    );
    expect(selected.map((item) => item.id)).toEqual([1, 2]);
    expect(inProgress.map((item) => item.id)).toEqual([4]);
  });

  it("TC-AUTO-012: tasks follow milestone position, not task ID", () => {
    const record = { id: 1, title: "R", goal: null, createdAt: TIME };
    const milestones = [
      { id: 1, roadmapId: 1, title: "Later", goal: null, position: 2, createdAt: TIME },
      { id: 2, roadmapId: 1, title: "First", goal: null, position: 1, createdAt: TIME },
    ];
    const { selected } = selectRoadmapTasks(
      buildRoadmap(record, milestones, [task(1, [], "open", 1), task(5, [], "open", 2)]),
      () => false,
    );
    expect(selected.map((item) => item.id)).toEqual([5, 1]);
    expect(
      readyTasks(
        selected.map((item) => run(item.id)),
        new Set(),
        1,
      ).map((item) => item.taskId),
    ).toEqual([5]);
  });

  it("TC-AUTO-005: a cycle through the selected tasks is found", () => {
    const tasks = [task(1, [2]), task(2, [3]), task(3, [1])];
    expect(findRunCycle([tasks[0] as Task], tasks)).toEqual([1, 2, 3]);
    expect(findRunCycle([task(1, [2])], [task(1, [2]), task(2)])).toBeUndefined();
  });

  it("TC-AUTO-006: a dependency outside the run blocks the task and its dependants", () => {
    const all = [task(1), task(2, [1]), task(3, [2]), task(4), task(5, [6]), task(6, [], "done")];
    const plan = planRun([all[1], all[2], all[3], all[4]] as Task[], all);
    expect([...plan.blockedBefore.keys()]).toEqual([2, 3]);
    expect(plan.blockedBefore.get(2)).toContain("task #1, which is open");
    expect(plan.blockedBefore.get(3)).toContain("task #2");
    expect(plan.runnable.map((item) => item.id)).toEqual([4, 5]);
  });

  it("TC-AUTO-008: run order puts dependencies first, and otherwise keeps roadmap order", () => {
    expect(runOrder([task(1, [3]), task(2), task(3)]).map((item) => item.id)).toEqual([2, 3, 1]);
  });

  it("TC-AUTO-009, TC-AUTO-011: only tasks whose dependencies are done start, up to the free slots", () => {
    const runs = [run(1), run(2, [1]), run(3), run(4), run(5, [9])];
    expect(readyTasks(runs, new Set(), 2).map((item) => item.taskId)).toEqual([1, 3]);
    expect(readyTasks(runs, new Set([1, 9]), 10).map((item) => item.taskId)).toEqual([1, 2, 3, 4, 5]);
    expect(readyTasks(runs, new Set(), 0)).toEqual([]);
  });
});

describe("agent prompts", () => {
  it("TC-AUTO-023: the developer prompt names the task and spec, and the automated-mode rules", () => {
    const prompt = buildDeveloperPrompt(context, { kind: "spec", feedback: null });
    for (const part of [
      "Task #7: Lock accounts",
      "Spec: auth",
      "After 5 failures",
      "automated mode",
      "AGENTS.md",
      "skills",
      "The PM agent gives every approval",
      "never wait for a human",
      "Don't commit, push, merge, or change Git's branches or settings",
      ".luseen/tasks.db",
      "refine-spec",
    ]) {
      expect(prompt, part).toContain(part);
    }
    expect(
      buildDeveloperPrompt({ ...context, task: { ...context.task, spec: null } }, { kind: "spec", feedback: null }),
    ).toContain("create-spec");
  });

  it("TC-AUTO-024: feedback and failures reach the developer", () => {
    expect(buildDeveloperPrompt(context, { kind: "spec", feedback: "add an error case" })).toContain(
      "add an error case",
    );
    const fix = buildDeveloperPrompt(context, {
      kind: "fix-qa",
      qa: { result: "fail", failures: [{ testCase: "TC-AUTH-002", output: "expected 401" }], summary: "1 failed" },
    });
    expect(fix).toContain("TC-AUTH-002: expected 401");
    expect(buildDeveloperPrompt(context, { kind: "implement" })).toContain("implement-spec");
    expect(buildDeveloperPrompt(context, { kind: "fix-review", feedback: "rename it" })).toContain("rename it");
  });

  it("TC-AUTO-019, TC-AUTO-021, TC-AUTO-022: PM and QA prompts carry what they review", () => {
    const specReview = buildSpecReviewPrompt(context, "+ FR-AUTH-009");
    for (const part of [
      "Lock accounts",
      "After 5 failures",
      "Stop guessing",
      "First release",
      "+ FR-AUTH-009",
      '"approve" or "refine"',
    ]) {
      expect(specReview, part).toContain(part);
    }
    expect(buildSpecReviewPrompt(context, " ")).toContain("(no change to the spec)");
    const qa = buildQaPrompt(context);
    for (const part of ["test-spec", "end-to-end", "`auth` spec", "didn't write this change"])
      expect(qa, part).toContain(part);
    const review = buildImplementationReviewPrompt(context, "+code", {
      result: "pass",
      failures: [],
      summary: "all good",
    });
    for (const part of ["+code", "all good", '"approve" or "changes"', "requirementIds"])
      expect(review, part).toContain(part);
    expect(
      buildImplementationReviewPrompt(context, "x".repeat(200_001), { result: "pass", failures: [], summary: "" }),
    ).toContain("The diff was cut");
  });
});

describe("commits, report and notification", () => {
  it("TC-AUTO-018: an approved commit starts with the task and lists requirements; unfinished work is WIP", () => {
    expect(commitMessage({ id: 1, title: "Lock" }, ["FR-AUTH-001"], false)).toBe(
      "#1 Lock\n\nRequirements: FR-AUTH-001",
    );
    expect(commitMessage({ id: 1, title: "Lock" }, [], true)).toMatch(/^#1 Lock \(WIP\)/);
  });

  const state: RunState = {
    runId: "20261109-080503",
    roadmapId: 1,
    roadmapTitle: "Launch",
    runBranch: "luseen/auto/20261109-080503/run",
    startedAt: TIME,
    finishedAt: TIME,
    outcome: "partial",
    model: "haiku",
    effort: "low",
    timeoutMinutes: 30,
    limitResetsAt: null,
    spentUsd: 1.5,
    developers: 2,
    tasks: [
      { ...run(1, [], "done"), branch: "luseen/auto/20261109-080503/task-1", costUsd: 1 },
      { ...run(2, [], "blocked"), reason: "Stopped after 3 QA runs. Last: TC-X-001", costUsd: 0.5 },
      { ...run(3, [2], "skipped"), reason: "Blocked by task #2" },
    ],
    skippedInProgress: [{ taskId: 4, title: "T4" }],
  };

  it("TC-AUTO-033: the report has the roadmap, branch, outcome, tasks, reasons and how to merge, and no dollars", () => {
    const report = renderReport(state);
    for (const part of [
      "Roadmap: #1 Launch",
      "`luseen/auto/20261109-080503/run`",
      "Outcome: partial",
      "| #1 T1 | done | 1 | `luseen/auto/20261109-080503/task-1` |",
      "Stopped after 3 QA runs. Last: TC-X-001",
      "git merge luseen/auto/20261109-080503/run",
      "#4 T4",
    ]) {
      expect(report, part).toContain(part);
    }
    expect(report).not.toContain("$");
  });

  it("TC-AUTO-034: the notification names the roadmap, the outcome and the counts", () => {
    expect(notificationText(state)).toEqual({ title: "luseen: Launch", message: "Run partial: 1 done, 2 blocked." });
  });

  it("TC-AUTO-008: the plan lists the roadmap, run order, dependencies, branch and developers, and no budget", () => {
    const plan = renderPlan({
      roadmap: { id: 1, title: "Launch" },
      runnable: [task(1), task(2, [1])],
      blockedBefore: new Map([[3, "Blocked by task #9"]]),
      inProgress: [task(4)],
      runBranch: "luseen/auto/x",
      developers: 2,
    });
    expect(plan).not.toContain("$");
    for (const part of [
      "Roadmap #1: Launch",
      "Run branch: luseen/auto/x",
      "Developers: 2",
      "#2 T2 (after #1)",
      "#3: Blocked by task #9",
      "#4 T4",
    ]) {
      expect(plan, part).toContain(part);
    }
    expect(plan.indexOf("#1 T1")).toBeLessThan(plan.indexOf("#2 T2"));
  });
});

describe("run outcome", () => {
  it("FR-AUTO-025: a limit reached with tasks left ends limit-reached; with every task done, the run is completed", () => {
    expect(decideOutcome([run(1, [], "done"), run(2, [], "open")], false, true)).toBe("limit-reached");
    expect(decideOutcome([run(1, [], "done"), run(2, [], "done")], false, true)).toBe("completed");
    expect(decideOutcome([run(1, [], "done"), run(2, [], "blocked")], false, false)).toBe("partial");
    expect(decideOutcome([run(1, [], "done")], true, true)).toBe("interrupted");
  });
});

describe("failed attempts", () => {
  const diagnosis = (cause: Diagnosis["cause"], extra: Partial<Diagnosis> = {}): Diagnosis => ({
    cause,
    evidence: "TC-1 fails",
    fix: "fix it",
    question: "",
    isCausedByLuseen: false,
    ...extra,
  });
  const attempt = (number: number, cause: Diagnosis["cause"] | null, failedStep: FailedStep = "qa"): AttemptRecord => ({
    number,
    branch: `b${number}`,
    failedStep,
    reason: "Stopped after 3 QA runs.",
    rounds: { specReviews: 1, qaRuns: 3, implementationReviews: 0 },
    permissionDenials: [],
    diagnosis: cause === null ? null : diagnosis(cause),
  });
  const tried = (...attempts: AttemptRecord[]): TaskRun => ({ ...run(1), attempts, attempt: attempts.length });

  it("TC-AUTO-078, TC-AUTO-096: the same cause again is retried; the task needs the user only at the attempt limit", () => {
    const same = (count: number) => tried(...Array.from({ length: count }, (_, index) => attempt(index + 1, "tests")));
    expect(decideAfterAttempt(same(3)).kind).toBe("retry");
    expect(decideAfterAttempt(same(7)).kind).toBe("retry");
    const decision = decideAfterAttempt(same(8));
    expect(decision.kind).toBe("needs-user");
    expect(decision.kind === "needs-user" ? decision.question : "").toContain("TC-1 fails");
    expect(decideAfterAttempt(same(3), 3).kind).toBe("needs-user");
    // An answer starts the count again.
    expect(decideAfterAttempt({ ...same(8), answers: [{ question: "q", answer: "a", afterAttempt: 2 }] }).kind).toBe(
      "retry",
    );
  });

  it("TC-AUTO-080, TC-AUTO-095: no valid diagnosis, or a needs-user one, is retried until the limit; environment and dependency go to the PM", () => {
    expect(decideAfterAttempt(tried(attempt(1, null))).kind).toBe("retry");
    expect(decideAfterAttempt(tried(attempt(1, null)), 1)).toMatchObject({ kind: "needs-user" });
    const asked = tried({
      ...attempt(1, "needs-user"),
      diagnosis: diagnosis("needs-user", { question: "Which key?" }),
    });
    expect(decideAfterAttempt(asked).kind).toBe("retry");
    expect(decideAfterAttempt(asked, 1)).toEqual({ kind: "needs-user", question: "Which key?" });
    expect(decideAfterAttempt(tried(attempt(1, "environment")))).toMatchObject({ kind: "missing-work" });
    expect(decideAfterAttempt(tried(attempt(1, "dependency")))).toMatchObject({ kind: "missing-work" });
  });

  it("Code review: a luseen-caused failure at an attempt limit below 3 is a luseen problem, never a question", () => {
    const luseen: AttemptRecord = {
      ...attempt(1, "needs-user"),
      diagnosis: diagnosis("needs-user", { question: "Allow git merge?", isCausedByLuseen: true }),
    };
    expect(decideAfterAttempt(tried(luseen), 1).kind).toBe("luseen-problem");
  });

  it("Code review: branch names and task merge messages come from one place", () => {
    expect(integrationBranchName("r1", "r0")).toBe("luseen/auto/r1/integrate-r0");
    expect(integrationBranchName("r1", "r0", 2)).toBe("luseen/auto/r1/integrate-r0-attempt-2");
    expect(taskIdOfMerge(taskMergeMessage({ id: 12, title: "Add search" }))).toBe(12);
    expect(taskIdOfMerge("Bring in run r0: tasks #1")).toBeUndefined();
  });

  it("TC-AUTO-093: luseen's own limits 3 times in a row at the same step block the task, asking nothing", () => {
    const luseen = (number: number): AttemptRecord => ({
      ...attempt(number, "permissions"),
      diagnosis: diagnosis("permissions", { isCausedByLuseen: true }),
    });
    expect(decideAfterAttempt(tried(luseen(1), luseen(2))).kind).toBe("retry");
    expect(decideAfterAttempt(tried(luseen(1), luseen(2), luseen(3))).kind).toBe("luseen-problem");
  });

  describe("QA run 3: luseen's own limits and the attempt limit", () => {
    const luseen = (number: number, failedStep: FailedStep = "qa"): AttemptRecord => ({
      ...attempt(number, "permissions", failedStep),
      diagnosis: diagnosis("permissions", { isCausedByLuseen: true }),
    });

    it("TC-AUTO-093: the 3 in a row must be at the same step, with no other cause between them", () => {
      expect(decideAfterAttempt(tried(luseen(1, "qa"), luseen(2, "review"), luseen(3, "qa"))).kind).toBe("retry");
      expect(decideAfterAttempt(tried(luseen(1), attempt(2, "tests"), luseen(3), luseen(4))).kind).toBe("retry");
      expect(decideAfterAttempt(tried(attempt(1, "tests"), luseen(2), luseen(3), luseen(4))).kind).toBe(
        "luseen-problem",
      );
    });

    it("FR-AUTO-055: at the default limit, 3 luseen causes in a row are a luseen problem, not a question", () => {
      const runs = [1, 2, 3, 4, 5].map((number) => attempt(number, "tests"));
      expect(decideAfterAttempt(tried(...runs, luseen(6), luseen(7), luseen(8))).kind).toBe("luseen-problem");
    });

    it("FR-AUTO-050: an answer starts the luseen streak again", () => {
      const answered = {
        ...tried(luseen(1), luseen(2), luseen(3)),
        answers: [{ question: "q", answer: "a", afterAttempt: 2 }],
      };
      expect(decideAfterAttempt(answered).kind).toBe("retry");
    });

    it("FR-AUTO-047, FR-AUTO-055: at a limit below 3, a cause the user can't fix isn't asked as a question", () => {
      const question = "Merge branch luseen/auto/20261101-100000/run into main, or allow git merge, then continue.";
      const asking = (number: number): AttemptRecord => ({
        ...attempt(number, "needs-user"),
        diagnosis: diagnosis("needs-user", { question, isCausedByLuseen: true }),
      });
      expect(decideAfterAttempt(tried(asking(1)), 1).kind).not.toBe("needs-user");
      expect(decideAfterAttempt(tried(luseen(1), luseen(2)), 2).kind).not.toBe("needs-user");
    });
  });

  it("TC-AUTO-080: saved text is redacted and cut to 2,000 characters, with the cut marked", () => {
    const key = "sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789";
    const saved = boundedText(`${key} ${"x".repeat(3_000)}`);
    expect(saved).toHaveLength(2_000);
    expect(saved).toMatch(/\[cut: it was longer than 2,000 characters\]$/);
    expect(saved).not.toContain(key);
    expect(boundedText("short")).toBe("short");
  });

  it("TC-AUTO-086: the PM adds at most 3 tasks for a roadmap task, 1 for a task it added, and none below that", () => {
    const runs = [
      run(1),
      { ...run(2), addedForTask: 1 },
      { ...run(3), addedForTask: 1 },
      { ...run(4), addedForTask: 2 },
      { ...run(5), addedForTask: 4 },
    ];
    expect(canAddTaskFor(1, runs)).toBe(true);
    expect(canAddTaskFor(1, [...runs, { ...run(6), addedForTask: 1 }])).toBe(false);
    expect(canAddTaskFor(3, runs)).toBe(true);
    expect(canAddTaskFor(2, runs)).toBe(false);
    expect(canAddTaskFor(4, runs)).toBe(false);
  });

  it("TC-AUTO-087: a PM reply is a task only when it can be saved as one", () => {
    const reply = {
      existingTaskId: null,
      title: "Run Postgres",
      description: "Accepted when tests connect.",
      spec: "",
      role: "devops" as const,
    };
    expect(parseMissingWork(reply)).toEqual({
      kind: "new",
      title: "Run Postgres",
      description: "Accepted when tests connect.",
      spec: null,
      role: "devops",
    });
    expect(parseMissingWork({ ...reply, existingTaskId: 4 })).toEqual({ kind: "existing", taskId: 4 });
    expect(parseMissingWork({ ...reply, title: " " })).toBeUndefined();
    expect(parseMissingWork({ ...reply, description: "" })).toBeUndefined();
    expect(parseMissingWork({ ...reply, spec: "Not A Spec" })).toBeUndefined();
    expect(parseMissingWork({ ...reply, existingTaskId: 0 })).toBeUndefined();
  });

  it("TC-AUTO-082: waiting tasks name the task needing the user they wait for, directly or not", () => {
    const marked = markWaitingFor([run(1, [], "needs-you"), run(2, [1]), run(3, [2]), run(4), run(5, [4])]);
    expect(marked.map((item) => item.waitingFor)).toEqual([null, 1, 1, null, null]);
  });

  it("TC-AUTO-082: the run needs you when a task waits for an answer, unless it was stopped", () => {
    expect(decideOutcome([run(1, [], "done"), run(2, [], "needs-you")], false, false)).toBe("needs-you");
    expect(decideOutcome([run(1, [], "open"), run(2, [], "needs-you")], false, true)).toBe("limit-reached");
    expect(decideOutcome([run(1, [], "needs-you")], true, false)).toBe("interrupted");
  });

  it("TC-AUTO-084, TC-AUTO-088: a DevOps task gets the devops agent's instructions, and QA runs its set-up", () => {
    const devops = { ...context, task: { ...context.task, role: "devops" as const } };
    const prompt = buildDeveloperPrompt(devops, { kind: "implement" });
    expect(prompt.startsWith("You are the DevOps agent.")).toBe(true);
    for (const part of ["Docker Compose", ".env.example", "local environment"]) {
      expect(prompt, part).toContain(part);
    }
    expect(prompt).toContain(devopsInstructions(context.docsPath));
    expect(buildQaPrompt(devops)).toContain("This is a DevOps task");
    expect(buildQaPrompt(context)).not.toContain("This is a DevOps task");
  });

  it("TC-AUTO-077, TC-AUTO-083: the developer gets every earlier diagnosis and answer, and the latest fix first", () => {
    const history = {
      ...context,
      attempts: [attempt(1, "tests"), { ...attempt(2, "spec"), diagnosis: diagnosis("spec", { fix: "split it" }) }],
      answers: [{ question: "Which key?", answer: "the test key", afterAttempt: 1 }],
    };
    const prompt = buildDeveloperPrompt(history, { kind: "spec", feedback: null });
    for (const part of ["Attempt 1 failed at the qa step", "Diagnosis (spec)", "Which key?", "the test key"]) {
      expect(prompt, part).toContain(part);
    }
    expect(prompt.indexOf("do this fix from the latest diagnosis: split it")).toBeLessThan(
      prompt.indexOf("## Stage: spec"),
    );
    expect(buildDeveloperPrompt(context, { kind: "spec", feedback: null })).not.toContain("## First step");
  });

  it("TC-AUTO-077: the diagnosis prompt names the failure, denials, logs, transcripts, spec and causes", () => {
    const prompt = buildDiagnosisPrompt(context, {
      number: 2,
      branch: "luseen/auto/r/task-7-attempt-2",
      failedStep: "qa",
      reason: "Stopped after 3 QA runs.",
      permissionDenials: ["Bash: git diff"],
      logs: [{ name: "task-7-attempt-2-qa-1", text: "connection refused" }],
      transcriptPaths: ["/home/me/.claude/projects/x/s.jsonl"],
      diff: "+db",
    });
    for (const part of [
      "Attempt 2",
      "Bash: git diff",
      "connection refused",
      "/home/me/.claude/projects/x/s.jsonl",
      ".luseen/sdd/specs/auth/",
      "+db",
      "needs-user",
      "isCausedByLuseen",
    ]) {
      expect(prompt, part).toContain(part);
    }
  });

  it("TC-AUTO-094: the diagnosis and PM prompts say bringing in other work is luseen's job, never the user's", () => {
    const diagnosisPrompt = buildDiagnosisPrompt(context, {
      number: 1,
      branch: "b",
      failedStep: "qa",
      reason: "r",
      permissionDenials: [],
      logs: [],
      transcriptPaths: [],
      diff: "",
    });
    expect(diagnosisPrompt).toContain(
      "Bringing other tasks' or earlier runs' work onto the run branch is luseen's job",
    );
    expect(diagnosisPrompt).toContain("Never ask the user to change luseen, its agents' permissions or Git branches");
    const missingWork = buildMissingWorkPrompt(context, diagnosis("dependency"), []);
    expect(missingWork).toContain("Never add a task to merge or bring in other tasks' or runs' work");
    expect(buildDeveloperPrompt(context, { kind: "implement" })).toContain("git branch -a");
  });

  it("TC-AUTO-077: the report lists failed attempts with their diagnoses, and luseen's own tool problems", () => {
    const failed = {
      ...attempt(1, "permissions"),
      permissionDenials: ["Bash: git diff"],
      diagnosis: diagnosis("permissions", { isCausedByLuseen: true, evidence: "git diff was denied" }),
    };
    const report = renderReport({
      runId: "r",
      roadmapId: 1,
      roadmapTitle: "Launch",
      runBranch: "luseen/auto/r/run",
      startedAt: TIME,
      finishedAt: TIME,
      outcome: "completed",
      spentUsd: 0,
      developers: 1,
      model: "haiku",
      effort: "low",
      timeoutMinutes: 30,
      limitResetsAt: null,
      tasks: [{ ...run(1, [], "done"), attempts: [failed], attempt: 2 }],
      skippedInProgress: [],
    });
    expect(report).toContain("## Failed attempts");
    expect(report).toContain("Cause: permissions");
    expect(report).toContain("## luseen problems");
    expect(report).toContain("git diff was denied");
    expect(report).not.toContain("## Needs you");
  });
});

describe("earlier runs brought in once (FR-AUTO-058)", () => {
  const candidate = (runId: string, ownTaskIds: number[], broughtIn: { runId: string; taskIds: number[] }[] = []) => ({
    runId,
    branch: `luseen/auto/${runId}/run`,
    ownTaskIds,
    broughtIn,
  });

  it("FR-AUTO-058: a run that brought in another is listed with its tasks, and the other comes in through it", () => {
    const picked = pickEarlierRuns([
      candidate("20261101-100000", [1]),
      candidate("20261102-100000", [2], [{ runId: "20261101-100000", taskIds: [1] }]),
    ]);
    expect(picked).toEqual([
      {
        runId: "20261102-100000",
        branch: "luseen/auto/20261102-100000/run",
        taskIds: [1, 2],
        carries: ["20261101-100000"],
      },
    ]);
  });

  it("TC-AUTO-104: of two runs that only brought in the same runs, the newest is kept; unrelated runs stay", () => {
    const brought = [
      { runId: "20261101-100000", taskIds: [1] },
      { runId: "20261102-100000", taskIds: [2] },
    ];
    const picked = pickEarlierRuns([
      candidate("20261101-100000", [1]),
      candidate("20261102-100000", [2]),
      candidate("20261103-100000", [], brought),
      candidate("20261104-100000", [], brought),
      candidate("20261105-100000", [], [{ runId: "20261101-100000", taskIds: [1] }]),
      candidate("20261106-100000", [9]),
      candidate("20261107-100000", []),
    ]);
    expect(picked.map((run) => [run.runId, run.taskIds, run.carries ?? []])).toEqual([
      ["20261104-100000", [1, 2], ["20261101-100000", "20261102-100000", "20261103-100000", "20261105-100000"]],
      ["20261106-100000", [9], []],
    ]);
  });

  it("FR-AUTO-058: a bring-in message is read back as the run and its tasks", () => {
    expect(broughtInRunOf(bringInMessage({ runId: "20261101-100000", taskIds: [1, 7] }))).toEqual({
      runId: "20261101-100000",
      taskIds: [1, 7],
    });
    expect(broughtInRunOf("Merge task #3: T")).toBeUndefined();
  });

  it("FR-AUTO-059: a user's answer replaces the PM's before it; a PM answer after it stays", () => {
    const pm = (answer: string) => ({ question: "Q", answer, afterAttempt: 1, by: "pm" as const });
    const user = { question: "Q", answer: "mine", afterAttempt: 2 };
    expect(answersInForce([pm("a"), user, pm("b")]).map((item) => item.answer)).toEqual(["mine", "b"]);
  });
});
