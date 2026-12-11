/** QA edge cases for the per-task automated QA switch (spec: mcp-server FR-MCP-082 to FR-MCP-089, task-tracking FR-TASK-034). */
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

const NO_FINDINGS = { blocking: 0, shouldFix: 0, nit: 0 };

describe("QA edge cases: the QA question when a change starts", () => {
  it("FR-MCP-083: workflow_begin again before the card is answered asks the same card and starts no other change", async () => {
    const root = makeProject([], withCardHook);
    const { call } = await connect(root, [], { name: "claude-code" });
    const args = { changeType: "feature", spec: SPEC, title: "Fix login" };
    await call("workflow_begin", args);
    const startedAt = saved(root).startedAt;
    const again = await call("workflow_begin", { ...args, title: "Other" });
    expect(again).toMatchObject({ status: "ask-user", isError: false });
    expect(cardOf(again)).toMatchObject({ header: "QA", question: "Run automated QA for Fix login?" });
    expect(saved(root)).toMatchObject({ startedAt, title: "Fix login", pending: { kind: "qa", answer: null } });
  });

  it("FR-MCP-084: a QA card answered no with luseen approve turns the change's QA off", async () => {
    const root = makeProject([], withCardHook);
    const { call } = await connect(root, [], { name: "claude-code" });
    const args = { changeType: "feature", spec: SPEC, title: "Fix login" };
    await call("workflow_begin", args);
    await answerWaiting(root, "no");
    expect(await call("workflow_begin", args)).toMatchObject({ status: "ok", change: { qa: "off" } });
    expect(saved(root)).toMatchObject({ qa: "off", pending: null });
  });

  it("FR-MCP-084: typed text on the QA card records no answer, and the card is asked again", async () => {
    const root = makeProject([], withCardHook);
    const { call } = await connect(root, [], { name: "claude-code" });
    const args = { changeType: "feature", spec: SPEC, title: "Fix login" };
    const card = cardOf(await call("workflow_begin", args));
    await hook(root, "mcp__luseen__workflow_begin");
    await pickOnCard(root, card?.question ?? "", "only the slow tests please");
    const again = await call("workflow_begin", args);
    expect(again).toMatchObject({ status: "ask-user" });
    expect(saved(root)).toMatchObject({ pending: { kind: "qa", answer: null } });
    expect(saved(root)).not.toHaveProperty("qa");
  });

  it("FR-MCP-083: other tools wait for the QA answer, and changing the task's switch meanwhile changes nothing", async () => {
    const root = makeProject(["ask"], withCardHook);
    const { call } = await connect(root, [], { name: "claude-code" });
    await call("workflow_begin", { changeType: "feature", spec: SPEC, taskId: 1 });
    setTaskQa(root, 1, "off");
    const status = await call("workflow_status");
    expect(JSON.stringify(status)).not.toContain("Automated QA was turned");
    expect(saved(root, "task-1")).toMatchObject({ pending: { kind: "qa" }, skips: [] });
    expect(saved(root, "task-1")).not.toHaveProperty("qa");
  });
});

describe("QA edge cases: a change with QA off", () => {
  it("FR-MCP-022, FR-MCP-085: after a changes review, the change goes back to implement and on to review with no QA run", async () => {
    const root = makeProject(["off"]);
    const { call } = await atImplement(root, 1);
    await call("workflow_advance", { to: "qa" });
    await call("workflow_advance", { to: "review" });
    await call("review_report", { verdict: "changes", findings: { blocking: 1, shouldFix: 0, nit: 0 } });
    expect(saved(root, "task-1").step).toBe("implement");
    const toQa = await call("workflow_advance", { to: "qa" });
    expect(String(toQa["message"])).toContain("don't run QA");
    expect(await call("workflow_advance", { to: "review" })).toMatchObject({ isError: false });
    expect(saved(root, "task-1")).toMatchObject({ step: "review", qaRuns: [] });
  });

  it("FR-MCP-027: workflow_reset keeps QA off, and the change reaches review again with no QA run", async () => {
    const root = makeProject(["off"]);
    const { call } = await atImplement(root, 1, ["approve"]);
    await call("workflow_reset", { reason: "Spec wrong" });
    expect(saved(root, "task-1")).toMatchObject({ step: "spec", qa: "off" });
    await call("workflow_advance", { to: "implement", summary: "S" });
    await call("workflow_advance", { to: "qa" });
    expect(await call("workflow_advance", { to: "review" })).toMatchObject({ isError: false });
  });

  it("FR-MCP-087: G5 request changes with QA off goes back and reaches review again with no QA run", async () => {
    const root = makeProject(["off"]);
    const { call } = await atImplement(root, 1, ["request changes"]);
    await call("workflow_advance", { to: "qa" });
    await call("workflow_advance", { to: "review" });
    await call("review_report", { verdict: "approve", findings: NO_FINDINGS });
    await call("workflow_advance", { to: "preview" });
    await call("preview_start");
    await call("workflow_advance", { to: "approval" });
    await call("workflow_advance", { to: "commit", summary: "S" });
    const back = saved(root, "task-1");
    expect(back.step).toBe("implement");
    expect(back.qa).toBe("off");
    await call("workflow_advance", { to: "qa" });
    expect(await call("workflow_advance", { to: "review" })).toMatchObject({ isError: false });
  });

  it("FR-MCP-085: workflow_status reports qa, and the state file has no qa key while it's on", async () => {
    const root = makeProject(["on"]);
    const { call } = await connect(root);
    await call("workflow_begin", { changeType: "feature", spec: SPEC, taskId: 1 });
    expect(await call("workflow_status")).toMatchObject({ change: { qa: "on" } });
    expect(readFileSync(path.join(root, ".luseen/workflow/task-1.json"), "utf8")).not.toContain('"qa"');
  });
});

describe("QA edge cases: answers and switches saved on the task", () => {
  it("FR-MCP-084: a yes saves QA on for the task, so its next change isn't asked", async () => {
    const root = makeProject(["ask"]);
    const { call, asked } = await connect(root, ["yes"]);
    expect(await call("workflow_begin", { changeType: "feature", spec: SPEC, taskId: 1 })).toMatchObject({
      change: { qa: "on" },
    });
    expect(taskOf(root, 1)?.qa).toBe("on");
    await call("workflow_reset", { reason: "next" });
    await call("workflow_begin", { changeType: "feature", spec: SPEC, taskId: 1 });
    expect(asked.filter((item) => item.message.startsWith("Run automated QA"))).toHaveLength(1);
  });

  it("FR-MCP-088: turning a task's QA on mid-change says so in the next reply", async () => {
    const root = makeProject(["off"]);
    const { call } = await atImplement(root, 1);
    setTaskQa(root, 1, "on");
    const status = await call("workflow_status");
    expect(String(status["message"])).toContain("Automated QA was turned on for change task-1");
  });
});

describe("QA run 2: tools wait for the QA card (FR-MCP-083, TC-MCP-176)", () => {
  const unchanged = (state: WorkflowState) => ({
    step: state.step,
    status: state.status,
    skips: state.skips,
    resets: state.resets,
    qaRuns: state.qaRuns,
    reviews: state.reviews,
    preview: state.preview,
    startedAt: state.startedAt,
  });

  it("FR-MCP-083: reset, resume, QA, review and preview tools return the QA card and change nothing", async () => {
    const root = makeProject([], withCardHook);
    const { call } = await connect(root, [], { name: "claude-code" });
    await call("workflow_begin", { changeType: "feature", spec: SPEC, title: "Fix login" });
    const before = unchanged(saved(root));
    for (const [tool, args] of [
      ["workflow_reset", { reason: "R" }],
      ["workflow_resume", {}],
      ["qa_handoff", {}],
      ["qa_report", { passed: true }],
      ["review_report", { verdict: "approve", findings: NO_FINDINGS }],
      ["preview_start", {}],
      ["workflow_skip", { step: "spec", reason: "R" }],
      ["workflow_advance", { to: "implement", summary: "S" }],
    ] as const) {
      const reply = await call(tool, args);
      expect(reply, tool).toMatchObject({ status: "ask-user", isError: false });
      expect(cardOf(reply), tool).toMatchObject({ header: "QA", question: "Run automated QA for Fix login?" });
      expect(unchanged(saved(root)), tool).toEqual(before);
      expect(saved(root).pending, tool).toMatchObject({ kind: "qa", answer: null });
      expect(saved(root), tool).not.toHaveProperty("qa");
    }
  });

  it("FR-MCP-083: workflow_status and the task tools still answer while the QA card waits", async () => {
    const root = makeProject(["ask"], withCardHook);
    const { call } = await connect(root, [], { name: "claude-code" });
    await call("workflow_begin", { changeType: "feature", spec: SPEC, taskId: 1 });
    expect(await call("workflow_status")).toMatchObject({
      isError: false,
      change: { waitingQuestion: "Run automated QA for T1?" },
    });
    expect(await call("tasks_list")).toMatchObject({ isError: false });
  });

  it("FR-MCP-084: answered on the card, workflow_reset records the answer instead of resetting, then works", async () => {
    const root = makeProject([], withCardHook);
    const { call } = await connect(root, [], { name: "claude-code" });
    const card = cardOf(await call("workflow_begin", { changeType: "feature", spec: SPEC, title: "Fix login" }));
    await hook(root, "mcp__luseen__workflow_begin");
    await pickOnCard(root, card?.question ?? "", "Run automated QA");
    const recorded = await call("workflow_reset", { reason: "R" });
    expect(recorded).toMatchObject({ status: "ok", isError: false });
    expect(String(recorded["message"])).toContain("Automated QA is on");
    expect(saved(root)).toMatchObject({ step: "spec", pending: null, resets: [] });
    expect(saved(root)).not.toHaveProperty("qa");
  });

  it("FR-MCP-084: answered no with luseen approve, workflow_advance records it, and the next advance asks G1", async () => {
    const root = makeProject([], withCardHook);
    const { call } = await connect(root, [], { name: "claude-code" });
    await call("workflow_begin", { changeType: "feature", spec: SPEC, title: "Fix login" });
    await answerWaiting(root, "no");
    expect(await call("workflow_advance", { to: "implement", summary: "S" })).toMatchObject({
      status: "ok",
      change: { qa: "off", step: "spec" },
    });
    const g1 = await call("workflow_advance", { to: "implement", summary: "S" });
    expect(g1).toMatchObject({ status: "ask-user" });
    expect(cardOf(g1)?.header).toBe("Spec");
    expect(saved(root)).toMatchObject({ qa: "off", pending: { kind: "gate", gate: "G1" } });
  });

  it("FR-MCP-084: with elicitation no QA question is ever saved, so the next tools run at once", async () => {
    for (const answers of [
      ["no", "approve"],
      ["cancel", "approve"],
    ]) {
      const isNo = answers[0] === "no";
      const root = makeProject();
      const { call } = await connect(root, answers);
      const begun = await call("workflow_begin", { changeType: "feature", spec: SPEC, title: "Fix login" });
      expect(begun).toMatchObject({ status: "ok" });
      expect(saved(root).pending).toBeNull();
      expect(await call("workflow_advance", { to: "implement", summary: "S" })).toMatchObject({
        status: "ok",
        answer: "approve",
      });
      expect(saved(root).step).toBe("implement");
      if (isNo) expect(saved(root)).toMatchObject({ qa: "off" });
      else expect(saved(root)).not.toHaveProperty("qa");
    }
  });
});
