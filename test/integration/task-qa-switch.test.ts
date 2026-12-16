/** Turning automated QA off for a task, asked when a change starts (spec: mcp-server FR-MCP-082 to FR-MCP-089). */
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { ElicitRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openTaskStore } from "../../src/adapters/storage/task-store.js";
import { openWorkflowStore } from "../../src/adapters/storage/workflow-store.js";
import { createWorkflowTools, type WorkflowPorts } from "../../src/application/workflow-tools.js";
import { createProjectServer, runSessionLink } from "../../src/cli/mcp-command.js";
import { createReporter } from "../../src/cli/reporter.js";
import type { TaskQa } from "../../src/core/tasks.js";
import { answerPending, type WorkflowState } from "../../src/core/workflow.js";
import { makeTempFolder, writeProject } from "../support/helpers.js";

const SPEC = "gui";
const SESSION = "11111111-2222-3333-4444-555555555555";
const CARD_ID = "toolu_qa_card";
const CARD_HOOK = {
  matcher: "mcp__luseen__.*|AskUserQuestion|Edit|Write|MultiEdit|NotebookEdit",
  hooks: [{ type: "command", command: "npx luseen session-link" }],
};
const QA_OFF_REASON = "Automated QA is off: the user tests this change by hand.";
const context = {
  reporter: createReporter({
    quiet: true,
    debug: false,
    color: "never",
    environment: {},
    stdout: { write: () => true },
    stderr: { write: () => true },
  }),
  environment: process.env,
  signal: new AbortController().signal,
  version: "0.1.0",
};

const git = (root: string, ...args: string[]) => execFileSync("git", args, { cwd: root, encoding: "utf8" });

/** A committed Git project with one spec, and one task for each QA switch given, in order from ID 1. */
function makeProject(qas: readonly TaskQa[] = [], extra: Record<string, string> = {}): string {
  const root = makeTempFolder();
  writeProject(root, {
    [`.luseen/sdd/specs/${SPEC}/spec.md`]: "# gui\n\n| FR-GUI-001 | x |\n",
    [`.luseen/sdd/specs/${SPEC}/validation.md`]: "# validation\n",
    [`.luseen/sdd/specs/${SPEC}/verification.md`]: "# verification\n",
    ".luseen/sdd/README.md": "# SDD\n",
    ".gitignore": ".luseen/tasks.db*\n",
    "base.ts": "export const base = 1;\n",
    ...extra,
  });
  if (qas.length > 0) {
    const store = openTaskStore(path.join(root, ".luseen"), "create");
    qas.forEach((qa, index) => store?.addTask({ title: `T${String(index + 1)}`, spec: SPEC, qa }));
    store?.close();
  }
  git(root, "init", "-q", "-b", "main");
  git(root, "add", "-A");
  git(root, "-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "-m", "start");
  return root;
}

function taskOf(root: string, id: number) {
  const store = openTaskStore(path.join(root, ".luseen"), "read");
  const task = store?.getTask(id);
  store?.close();
  return task;
}

function setTaskQa(root: string, id: number, qa: TaskQa): void {
  const store = openTaskStore(path.join(root, ".luseen"), "update");
  store?.setQa(id, qa);
  store?.close();
}

const clients: Client[] = [];
beforeEach(() => {
  vi.spyOn(process.stdout, "write").mockImplementation(() => true);
});
afterEach(async () => {
  await Promise.all(clients.splice(0).map((client) => client.close()));
  vi.restoreAllMocks();
});

/**
 * A client answering each elicitation from `answers` in order ("cancel" cancels), recording every question. With
 * `answers` null it can't be asked; named "claude-code" with the hook set up, questions come as cards.
 */
async function connect(
  root: string,
  answers: string[] | null = [],
  options: { readonly name?: string; readonly approver?: "user" | "pm-agent" } = {},
) {
  const server = await createProjectServer({ dir: root, approver: options.approver ?? "user" }, context);
  const client = new Client(
    { name: options.name ?? "test", version: "2.1.332" },
    { capabilities: answers === null ? {} : { elicitation: {} } },
  );
  const asked: { message: string; titles: unknown }[] = [];
  if (answers !== null)
    client.setRequestHandler(ElicitRequestSchema, (request) => {
      if (!("requestedSchema" in request.params)) throw new Error("Expected a form question");
      const field = request.params.requestedSchema.properties["answer"];
      asked.push({
        message: request.params.message,
        titles: field && "oneOf" in field ? field.oneOf.map((option) => option.title) : undefined,
      });
      const next = answers.shift() ?? "cancel";
      return next === "cancel" ? { action: "cancel" } : { action: "accept", content: { answer: next } };
    });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await server.connect(serverSide);
  await client.connect(clientSide);
  clients.push(client);
  const call = async (name: string, args: Record<string, unknown> = {}): Promise<Record<string, unknown>> => {
    const result = await client.callTool({ name, arguments: args });
    const text = (result.content as { text: string }[])[0]?.text ?? "";
    return { ...(JSON.parse(text) as Record<string, unknown>), isError: result.isError === true };
  };
  return { call, asked };
}

const saved = (root: string, key = "branch-main") =>
  JSON.parse(readFileSync(path.join(root, ".luseen/workflow", `${key}.json`), "utf8")) as WorkflowState;
const transcriptOf = (root: string) => path.join(root, "transcript.jsonl");

async function hook(root: string, toolName: string, extra: Record<string, unknown> = {}) {
  const input = {
    session_id: SESSION,
    transcript_path: transcriptOf(root),
    cwd: root,
    hook_event_name: "PostToolUse",
    tool_name: toolName,
    ...extra,
  };
  await runSessionLink(Readable.from([JSON.stringify(input)]), { CLAUDE_PROJECT_DIR: root });
}

type Card = { header: string; question: string; options: { label: string }[] };
const cardOf = (reply: Record<string, unknown>) => (reply["card"] as { questions: Card[] }).questions[0];

/** Picks `label` on a card the way Claude Code does: the transcript holds the pick, and the hook reports it. */
async function pickOnCard(root: string, question: string, label: string, toolUseId = CARD_ID) {
  const entry = JSON.stringify({
    type: "user",
    message: { role: "user", content: [{ type: "tool_result", tool_use_id: toolUseId, content: "answered" }] },
    toolUseResult: { questions: [], answers: { [question]: label } },
  });
  writeFileSync(transcriptOf(root), `${entry}\n`, { flag: "a" });
  await hook(root, "AskUserQuestion", {
    tool_use_id: toolUseId,
    tool_input: { questions: [] },
    tool_response: { questions: [], answers: { [question]: label } },
  });
}

/** As `luseen approve` does: records the answer on the waiting question. */
async function answerWaiting(root: string, answer: string, key = "branch-main") {
  const store = openWorkflowStore(root);
  const state = (await store.list()).find((item) => item.key === key);
  if (state === undefined) throw new Error("No state");
  const outcome = answerPending(state, answer, null, new Date().toISOString());
  if ("refusal" in outcome) throw new Error(outcome.refusal);
  await store.save(outcome.state);
}

const withCardHook = { ".claude/settings.json": JSON.stringify({ hooks: { PostToolUse: [CARD_HOOK] } }) };

/** A change for task `taskId` with automated QA as the task's switch says, approved at G1 and at `implement`. */
async function atImplement(root: string, taskId: number, answers: string[] = []) {
  const connection = await connect(root, ["approve", ...answers]);
  await connection.call("workflow_begin", { changeType: "feature", spec: SPEC, taskId });
  await connection.call("workflow_advance", { to: "implement" });
  return connection;
}

describe("the task's QA switch in the task tools (FR-MCP-082)", () => {
  it("TC-MCP-161: tasks_list, task_get, task_next and task_start return each task's qa", async () => {
    const root = makeProject(["off"]);
    const store = openTaskStore(path.join(root, ".luseen"), "update");
    store?.addTask({ title: "T2", spec: SPEC });
    store?.close();
    const { call } = await connect(root);
    const listed = (await call("tasks_list"))["tasks"] as { id: number; qa: string }[];
    expect(listed.map((task) => [task.id, task.qa])).toEqual([
      [1, "off"],
      [2, "ask"],
    ]);
    expect(await call("task_get", { id: 1 })).toMatchObject({ task: { qa: "off" } });
    expect(await call("task_next")).toMatchObject({ task: { qa: "off" } });
    expect(await call("task_start", { id: 2 })).toMatchObject({ task: { qa: "ask" } });
  });
});

describe("the QA question when a change starts (FR-MCP-083, FR-MCP-084)", () => {
  it("TC-MCP-162: workflow_begin starts the change and asks the QA card, kept as its waiting question", async () => {
    const root = makeProject([], withCardHook);
    const { call } = await connect(root, [], { name: "claude-code" });
    const reply = await call("workflow_begin", { changeType: "feature", spec: SPEC, title: "Fix login" });
    expect(reply).toMatchObject({ status: "ask-user", isError: false });
    const card = cardOf(reply);
    expect(card).toMatchObject({ header: "QA", question: "Run automated QA for Fix login?" });
    expect(card?.options.map((option) => option.label)).toEqual(["Run automated QA", "Skip it, I'll test by hand"]);
    expect(saved(root)).toMatchObject({
      step: "spec",
      status: "open",
      pending: { kind: "qa", question: "Run automated QA for Fix login?", answer: null, isCard: true },
    });
  });

  it("TC-MCP-163: called again after a no on the card, it records QA off and starts no other change", async () => {
    const root = makeProject([], withCardHook);
    const { call } = await connect(root, [], { name: "claude-code" });
    const args = { changeType: "feature", spec: SPEC, title: "Fix login" };
    const card = cardOf(await call("workflow_begin", args));
    await hook(root, "mcp__luseen__workflow_begin");
    const startedAt = saved(root).startedAt;
    await pickOnCard(root, card?.question ?? "", "Skip it, I'll test by hand");
    const reply = await call("workflow_begin", args);
    expect(reply).toMatchObject({ status: "ok", isError: false, change: { qa: "off" } });
    expect(String(reply["message"])).toContain("Automated QA is off");
    expect(saved(root)).toMatchObject({ startedAt, qa: "off", pending: null, step: "spec" });
    expect(saved(root).skips).toEqual([{ step: "qa", reason: QA_OFF_REASON, at: expect.any(String) as string }]);
  });

  it("TC-MCP-176: while the QA card waits, workflow_advance and workflow_skip return it and change nothing", async () => {
    const root = makeProject([], withCardHook);
    const { call } = await connect(root, [], { name: "claude-code" });
    await call("workflow_begin", { changeType: "no-behaviour", spec: SPEC, title: "Tidy" });
    const waiting = saved(root);
    for (const [tool, args] of [
      ["workflow_advance", { to: "qa" }],
      ["workflow_skip", { step: "review", reason: "R" }],
    ] as const) {
      const reply = await call(tool, args);
      expect(cardOf(reply)).toMatchObject({ header: "QA", question: "Run automated QA for Tidy?" });
      expect(saved(root)).not.toHaveProperty("qa");
      expect(saved(root)).toMatchObject({ step: "implement", skips: waiting.skips });
      expect(saved(root).pending).toMatchObject({ kind: "qa", answer: null });
    }
    await answerWaiting(root, "no");
    expect(await call("workflow_advance", { to: "qa" })).toMatchObject({ status: "ok", change: { qa: "off" } });
    expect(saved(root)).toMatchObject({ step: "implement", qa: "off", pending: null });
  });

  it("TC-MCP-164: with an open change of its own files, the QA card comes only after the old change ends", async () => {
    const root = makeProject([], withCardHook);
    const { call } = await connect(root, [], { name: "claude-code" });
    await call("workflow_begin", { changeType: "no-behaviour", spec: SPEC });
    await answerWaiting(root, "yes");
    await call("workflow_begin", { changeType: "no-behaviour", spec: SPEC });
    await hook(root, "mcp__luseen__workflow_status");
    writeFileSync(path.join(root, "a.ts"), "export const a = 1;\n");
    await call("workflow_status");
    const first = saved(root).startedAt;
    const endCard = cardOf(await call("workflow_begin", { changeType: "bug", spec: SPEC, title: "Next" }));
    expect(endCard?.header).toBe("Open change");
    await pickOnCard(root, endCard?.question ?? "", "End it, leave the files", "toolu_end");
    const reply = await call("workflow_begin", { changeType: "bug", spec: SPEC, title: "Next" });
    expect(cardOf(reply)).toMatchObject({ header: "QA", question: "Run automated QA for Next?" });
    expect(saved(root)).toMatchObject({ changeType: "bug", status: "open", pending: { kind: "qa" } });
    expect(saved(root).startedAt).not.toBe(first);
  });

  it("TC-MCP-165: a no saves QA off on the change and its task; no way to ask, or a cancel, keeps it on", async () => {
    const answered = makeProject(["ask"]);
    const first = await connect(answered, ["no"]);
    await first.call("workflow_begin", { changeType: "feature", spec: SPEC, taskId: 1 });
    expect(first.asked[0]).toMatchObject({
      message: "Run automated QA for T1?",
      titles: ["Run automated QA", "Skip it, I'll test by hand"],
    });
    expect(saved(answered, "task-1")).toMatchObject({ qa: "off" });
    expect(taskOf(answered, 1)?.qa).toBe("off");

    for (const answers of [null, ["cancel"]]) {
      const root = makeProject(["ask"]);
      const { call } = await connect(root, answers);
      expect(await call("workflow_begin", { changeType: "feature", spec: SPEC, taskId: 1 })).toMatchObject({
        status: "ok",
        change: { qa: "on" },
      });
      expect(saved(root, "task-1")).not.toHaveProperty("qa");
      expect(saved(root, "task-1").pending).toBeNull();
      expect(taskOf(root, 1)?.qa).toBe("ask");
    }
  });

  it("TC-MCP-166: a task whose QA switch is on or off isn't asked, and its change takes the switch", async () => {
    const root = makeProject(["on", "off"]);
    const { call, asked } = await connect(root, ["yes"]);
    expect(await call("workflow_begin", { changeType: "feature", spec: SPEC, taskId: 1 })).toMatchObject({
      change: { qa: "on" },
    });
    await call("workflow_reset", { reason: "next" });
    expect(await call("workflow_begin", { changeType: "feature", spec: SPEC, taskId: 2 })).toMatchObject({
      change: { qa: "off" },
    });
    expect(asked.map((item) => item.message).filter((message) => message.startsWith("Run automated QA"))).toEqual([]);
    expect(saved(root, "task-2")).toMatchObject({ qa: "off" });
  });

  it("TC-MCP-167: a change with no task and QA off saves its task with QA off when the spec is approved", async () => {
    const root = makeProject();
    const { call } = await connect(root, ["no", "approve"]);
    await call("workflow_begin", { changeType: "feature", spec: SPEC, title: "Fix login" });
    await call("workflow_advance", { to: "implement", summary: "S" });
    const taskId = saved(root).taskId;
    expect(taskId).not.toBeNull();
    expect(taskOf(root, taskId ?? 0)?.qa).toBe("off");
  });

  it("TC-MCP-174: with --approver pm-agent, no QA question is asked and the change's QA is on", async () => {
    const askUser = vi.fn();
    const states: WorkflowState[] = [];
    const ports: WorkflowPorts = {
      approverMode: "pm-agent",
      states: {
        list: () => Promise.resolve(states.slice(-1)),
        save: (state) => {
          states.push(state);
          return Promise.resolve();
        },
        listEnded: () => Promise.resolve([]),
        keepEnded: () => Promise.resolve(),
        removeEnded: () => Promise.resolve(),
      },
      useTasks: (_, run) =>
        run({
          listTasks: () => [],
          getTask: (id) => (id === 1 ? ({ id: 1, title: "T1", workflow: "on", qa: "off" } as never) : undefined),
          addTask: () => {
            throw new Error("Not used");
          },
          setStatus: () => {
            throw new Error("Not used");
          },
          refineTask: () => {
            throw new Error("Not used");
          },
          setQa: () => {
            throw new Error("Not used");
          },
        }),
      roadmapText: () => "",
      askUser,
      currentBranch: () => Promise.resolve("main"),
      headCommit: () => Promise.resolve(null),
      readWorkSince: () => Promise.resolve({ laterCommit: null, uncommittedFiles: [] }),
      changedFiles: () => Promise.resolve([]),
      runHoldingTask: () => Promise.resolve(undefined),
      readRun: () => Promise.resolve(undefined),
      startPreview: () => Promise.resolve({ isRunning: false, detail: "" }),
      readDocument: () => Promise.resolve(undefined),
      readDocumentAt: () => Promise.resolve(undefined),
      documentsFolder: ".luseen/sdd",
      isCardMode: () => Promise.resolve(true),
      readCardResult: () => Promise.resolve(undefined),
      readSettings: () => Promise.resolve({ workflow: "on", values: {}, problem: null }),
      switchProject: vi.fn(),
      switchTask: vi.fn(),
      now: () => "2026-12-11T09:00:00.000Z",
    };
    const begin = createWorkflowTools(ports).tools.find((tool) => tool.name === "workflow_begin");
    const reply = await begin?.run({ changeType: "feature", spec: SPEC, taskId: 1 });
    expect(JSON.parse(reply?.text ?? "{}")).toMatchObject({ status: "ok", change: { qa: "on" } });
    expect(askUser).not.toHaveBeenCalled();
    expect(states.at(-1)).toMatchObject({ qa: "on", skips: [], pending: null });
  });
});

describe("a change with QA off (FR-MCP-085 to FR-MCP-087)", () => {
  it("TC-MCP-169: qa_handoff and qa_report are refused, naming how to turn QA on, and record nothing", async () => {
    const root = makeProject(["off"]);
    const { call } = await atImplement(root, 1);
    await call("workflow_advance", { to: "qa" });
    for (const reply of [await call("qa_handoff"), await call("qa_report", { passed: true })]) {
      expect(reply).toMatchObject({ status: "refused", isError: true });
      expect(String(reply["message"])).toContain("luseen tasks qa 1 on");
      expect(String(reply["message"])).not.toContain("GUI");
    }
    expect(saved(root, "task-1").qaRuns).toEqual([]);
  });

  it("TC-MCP-170: moving to qa tells the agent not to run QA and to advance to review", async () => {
    const root = makeProject(["off"]);
    const { call } = await atImplement(root, 1);
    const reply = await call("workflow_advance", { to: "qa" });
    expect(String(reply["message"])).toContain("don't run QA");
    expect(String(reply["message"])).toContain("advance to review");
    expect(await call("workflow_advance", { to: "review" })).toMatchObject({ isError: false });
  });

  it("TC-MCP-171: the preview asks for hand-test steps for every test case, and G5 says QA was off", async () => {
    const root = makeProject(["off"]);
    const { call, asked } = await atImplement(root, 1, ["approve"]);
    await call("workflow_advance", { to: "qa" });
    await call("workflow_advance", { to: "review" });
    await call("review_report", { verdict: "approve", findings: { blocking: 0, shouldFix: 0, nit: 0 } });
    const preview = await call("workflow_advance", { to: "preview" });
    expect(String(preview["message"])).toContain("every test case in the spec's verification.md");
    expect(String(preview["message"])).toContain("not only the manual ones");
    await call("preview_start");
    await call("workflow_advance", { to: "approval" });
    await call("workflow_advance", { to: "commit", summary: "S" });
    const g5 = asked.map((item) => item.message).find((message) => message.startsWith("Approve the implementation"));
    expect(g5).toContain("QA: off, tested by hand");
    expect(g5).toContain("Skipped: qa");
  });
});

describe("changing a task's QA switch mid-change (FR-MCP-088)", () => {
  it("TC-MCP-172: turned off after a failed run, the next call skips QA, keeping the run", async () => {
    const root = makeProject(["on"]);
    const { call } = await atImplement(root, 1);
    await call("workflow_advance", { to: "qa" });
    await call("qa_report", { passed: false, failures: ["TC-GUI-001 fails"] });
    setTaskQa(root, 1, "off");
    const status = await call("workflow_status");
    expect(String(status["message"])).toContain("Automated QA was turned off for change task-1");
    await call("workflow_advance", { to: "qa" });
    expect(await call("workflow_advance", { to: "review" })).toMatchObject({ isError: false });
    expect(saved(root, "task-1")).toMatchObject({ qa: "off", step: "review" });
    expect(saved(root, "task-1").qaRuns).toHaveLength(1);
  });

  it("TC-MCP-173: turned on at implement, QA must pass again; past qa, the change stays as it is", async () => {
    const early = makeProject(["off"]);
    const first = await atImplement(early, 1);
    setTaskQa(early, 1, "on");
    expect(await first.call("workflow_advance", { to: "qa" })).toMatchObject({ isError: false });
    expect(saved(early, "task-1")).not.toHaveProperty("qa");
    expect(saved(early, "task-1").skips).toEqual([]);
    expect(await first.call("workflow_advance", { to: "review" })).toMatchObject({ isError: true });

    const late = makeProject(["off"]);
    const second = await atImplement(late, 1);
    await second.call("workflow_advance", { to: "qa" });
    await second.call("workflow_advance", { to: "review" });
    await second.call("review_report", { verdict: "approve", findings: { blocking: 0, shouldFix: 0, nit: 0 } });
    await second.call("workflow_advance", { to: "preview" });
    const before = saved(late, "task-1");
    setTaskQa(late, 1, "on");
    const status = await second.call("workflow_status");
    expect(String(status["message"])).not.toContain("Automated QA was turned");
    expect(saved(late, "task-1")).toMatchObject({ qa: "off", skips: before.skips });
  });

  it("FR-MCP-088: ask changes nothing on an open change", async () => {
    const root = makeProject(["off"]);
    const { call } = await atImplement(root, 1);
    setTaskQa(root, 1, "ask");
    await call("workflow_status");
    expect(saved(root, "task-1")).toMatchObject({ qa: "off" });
  });
});
