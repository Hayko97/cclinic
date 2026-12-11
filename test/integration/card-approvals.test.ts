/** Approvals answered with Claude Code's question card (spec: mcp-server, FR-MCP-059 to FR-MCP-062). */
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { ElicitRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { openWorkflowStore } from "../../src/adapters/storage/workflow-store.js";
import { createProjectServer, runSessionLink } from "../../src/cli/mcp-command.js";
import { createReporter } from "../../src/cli/reporter.js";
import { answerPending, beginChange, linkSession, stateKey, withPending } from "../../src/core/workflow.js";
import {
  makeTempFolder,
  writeProject,
  isQaStartQuestion,
  RUN_QA_ANSWER,
  runQaOnWaitingCard,
} from "../support/helpers.js";

const SPEC = "user-login";
const CARD_HOOK = {
  matcher: "mcp__luseen__.*|AskUserQuestion",
  hooks: [{ type: "command", command: "npx luseen session-link" }],
};
const EARLIER_HOOK = { matcher: "mcp__luseen__.*", hooks: CARD_HOOK.hooks };
const SESSION = "11111111-2222-3333-4444-555555555555";
const CARD_ID = "toolu_card_1";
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

function makeProject(hook: object = CARD_HOOK): string {
  const root = makeTempFolder();
  writeProject(root, {
    [`.luseen/sdd/specs/${SPEC}/spec.md`]: "# user-login\n\n| FR-AUTH-001 | lock |\n",
    [`.luseen/sdd/specs/${SPEC}/validation.md`]: "# validation\n",
    [`.luseen/sdd/specs/${SPEC}/verification.md`]: "# verification\n",
    ".luseen/sdd/README.md": "# SDD documentation\n",
    ".claude/settings.json": JSON.stringify({ hooks: { PostToolUse: [hook] } }),
  });
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: root });
  return root;
}

const open: Client[] = [];
afterEach(async () => {
  await Promise.all(open.splice(0).map((client) => client.close()));
  vi.restoreAllMocks();
});

/** A client with elicitation that answers `approve` and records each question it's asked. */
async function connect(root: string, name = "claude-code") {
  const server = await createProjectServer({ dir: root, approver: "user" }, context);
  const client = new Client({ name, version: "2.1.332" }, { capabilities: { elicitation: {} } });
  const elicited: string[] = [];
  client.setRequestHandler(ElicitRequestSchema, (request) => {
    if (isQaStartQuestion(request)) return RUN_QA_ANSWER;
    elicited.push(request.params.message);
    return { action: "accept", content: { answer: "approve" } };
  });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await server.connect(serverSide);
  await client.connect(clientSide);
  open.push(client);
  const call = async (tool: string, args: Record<string, unknown> = {}): Promise<Record<string, unknown>> => {
    const result = await client.callTool({ name: tool, arguments: args });
    const text = (result.content as { text: string }[])[0]?.text ?? "";
    let body: Record<string, unknown>;
    try {
      body = JSON.parse(text) as Record<string, unknown>;
    } catch {
      body = { message: text };
    }
    // FR-MCP-083: tests not about the QA question run automated QA, so their cards come next.
    if (tool === "workflow_begin" && (await runQaOnWaitingCard(root))) return call(tool, args);
    return { ...body, isError: result.isError === true };
  };
  return { call, elicited };
}

const transcriptOf = (root: string) => path.join(root, "transcript.jsonl");

/** Runs luseen's hook as Claude Code would, for this project. */
async function hook(root: string, input: Record<string, unknown>): Promise<void> {
  vi.spyOn(process.stdout, "write").mockImplementation(() => true);
  const full = { session_id: SESSION, transcript_path: transcriptOf(root), cwd: root, hook_event_name: "PostToolUse" };
  await runSessionLink(Readable.from([JSON.stringify({ ...full, ...input })]), { CLAUDE_PROJECT_DIR: root });
}

const linkThisSession = (root: string) => hook(root, { tool_name: "mcp__luseen__workflow_advance" });

const cardAnswer = (question: string, picked: string, notes?: string) => ({
  tool_name: "AskUserQuestion",
  tool_use_id: CARD_ID,
  tool_input: { questions: [] },
  tool_response: {
    questions: [],
    answers: { [question]: picked },
    ...(notes === undefined ? {} : { annotations: { [question]: { notes } } }),
  },
});

function writeTranscript(root: string, question: string, picked: string, toolUseId = CARD_ID): void {
  const entry = {
    type: "user",
    message: { role: "user", content: [{ type: "tool_result", tool_use_id: toolUseId, content: "answered" }] },
    toolUseResult: { questions: [], answers: { [question]: picked } },
  };
  writeFileSync(
    transcriptOf(root),
    `${JSON.stringify({ type: "assistant", message: { content: [] } })}\n${JSON.stringify(entry)}\n`,
  );
}

/** The project's only saved change. */
async function onlyChange(root: string) {
  const [state] = await openWorkflowStore(root).list();
  if (state === undefined) throw new Error("No change saved");
  return state;
}

function savedChange(root: string, key = "branch-main") {
  return JSON.parse(readFileSync(path.join(root, `.luseen/workflow/${key}.json`), "utf8")) as {
    step: string;
    pending: {
      answer: string | null;
      notes: string | null;
      isCard?: boolean;
      cardAnswer?: unknown;
      question: string;
    } | null;
    decisions: { gate: string; answer: string; approver: string }[];
    sessions: unknown[];
  };
}

/** Starts a change and returns the G1 card the server asked for. */
async function askedSpecCard(root: string) {
  const { call, elicited } = await connect(root);
  await call("workflow_begin", { changeType: "feature", spec: SPEC });
  const reply = await call("workflow_advance", { to: "implement" });
  await linkThisSession(root);
  const card = reply["card"] as { questions: { header: string; question: string; options: unknown[] }[] };
  return { call, elicited, reply, question: card.questions[0]?.question ?? "" };
}

describe("card mode (FR-MCP-059)", () => {
  it("TC-MCP-100: in Claude Code with luseen's card hook, the spec approval is a card, not elicitation", async () => {
    const root = makeProject();
    const { reply, elicited } = await askedSpecCard(root);
    expect(elicited).toEqual([]);
    expect(reply).toMatchObject({ status: "ask-user", isError: false });
    expect(String(reply["message"])).toContain("AskUserQuestion");
    const card = reply["card"] as { questions: Record<string, unknown>[] };
    expect(card.questions).toHaveLength(1);
    expect(card.questions[0]).toMatchObject({
      header: "Spec",
      multiSelect: false,
      options: [
        { label: "Approve", description: "Start building it." },
        { label: "Ask for changes", description: "Tell the agent what to change in the spec." },
        {
          label: "See a visual review first",
          description: "The agent writes a review doc with diagrams and mockups, then asks again.",
        },
      ],
    });
    expect(String(card.questions[0]?.["question"])).toMatch(/^Approve the spec change for spec "user-login"\?/);
    expect(savedChange(root).pending).toMatchObject({ isCard: true, answer: null });
  });

  it("TC-MCP-101: with luseen's earlier hook, or another client, the question uses elicitation", async () => {
    for (const [root, name] of [
      [makeProject(EARLIER_HOOK), "claude-code"],
      [makeProject(), "other"],
    ] as const) {
      const { call, elicited } = await connect(root, name);
      await call("workflow_begin", { changeType: "feature", spec: SPEC });
      expect(await call("workflow_advance", { to: "implement" })).toMatchObject({ answer: "approve" });
      expect(elicited).toHaveLength(1);
    }
  });

  it("TC-MCP-102: skip and open-change questions are cards too", async () => {
    const root = makeProject();
    const store = openWorkflowStore(root);
    const other = beginChange(
      { changeType: "feature", spec: SPEC, taskId: 7 },
      { key: stateKey(7, "main"), approverMode: "user", now: "2026-11-27T09:00:00.000Z" },
    );
    await store.save(other);
    const { call } = await connect(root);
    const begin = await call("workflow_begin", { changeType: "bug", spec: SPEC });
    expect(begin).toMatchObject({
      status: "ask-user",
      card: {
        questions: [
          {
            header: "Open change",
            options: [{ label: "End it and start the new one" }, { label: "Keep it" }],
          },
        ],
      },
    });
    await store.save({ ...(await onlyChange(root)), status: "done" });
    await call("workflow_begin", { changeType: "bug", spec: SPEC });
    const skip = await call("workflow_skip", { step: "qa", reason: "docs only" });
    expect(skip).toMatchObject({
      status: "ask-user",
      card: { questions: [{ header: "Skip step", options: [{ label: "Skip it" }, { label: "Don't skip" }] }] },
    });
  });
});

describe("recording the card's answer (FR-MCP-061)", () => {
  it("TC-MCP-104: records the pick, its notes, the card and the session, without linking anything new", async () => {
    const root = makeProject();
    const { question } = await askedSpecCard(root);
    const sessions = savedChange(root).sessions.length;
    await hook(root, cardAnswer(question, "Ask for changes", "add a limit"));
    const saved = savedChange(root);
    expect(saved.pending).toMatchObject({
      answer: "refine",
      notes: "add a limit",
      cardAnswer: { toolUseId: CARD_ID, sessionId: SESSION },
    });
    expect(saved.sessions).toHaveLength(sessions);
  });

  it("TC-MCP-105: records nothing from another session, another question, typed text at G6, or a terminal question", async () => {
    const root = makeProject();
    const { question } = await askedSpecCard(root);
    await hook(root, { ...cardAnswer(question, "Approve"), session_id: "99999999-2222-3333-4444-555555555555" });
    await hook(root, cardAnswer(`${question} (old)`, "Approve"));
    expect(savedChange(root).pending).toMatchObject({ answer: null });

    const store = openWorkflowStore(root);
    const state = await onlyChange(root);
    const atCommit = withPending(
      { ...state, step: "commit" },
      {
        kind: "gate",
        gate: "G6",
        step: null,
        reason: null,
        question: "Commit this change?",
        answers: ["yes", "no"],
        answer: null,
        notes: null,
        isCard: true,
      },
      "2026-11-27T09:00:00.000Z",
    );
    await store.save(atCommit);
    await hook(root, cardAnswer("Commit this change?", "only the docs please"));
    expect(savedChange(root).pending).toMatchObject({ answer: null });

    if (atCommit.pending === null) throw new Error("No question waiting");
    await store.save({ ...atCommit, pending: { ...atCommit.pending, isCard: false } });
    await hook(root, cardAnswer("Commit this change?", "Commit"));
    expect(savedChange(root).pending).toMatchObject({ answer: null });
  });

  it("TC-MCP-106: typed text at G5 is a change request, with the text as the notes", async () => {
    const root = makeProject();
    const store = openWorkflowStore(root);
    const state = linkSession(
      beginChange(
        { changeType: "feature", spec: SPEC },
        { key: stateKey(null, "main"), approverMode: "user", now: "2026-11-27T09:00:00.000Z" },
      ),
      { sessionId: SESSION, transcriptPath: transcriptOf(root) },
      "2026-11-27T09:00:00.000Z",
    );
    await store.save(
      withPending(
        { ...state, step: "approval" },
        {
          kind: "gate",
          gate: "G5",
          step: null,
          reason: null,
          question: "Approve the implementation?",
          answers: ["approve", "request changes"],
          answer: null,
          notes: null,
          isCard: true,
        },
        "2026-11-27T09:00:00.000Z",
      ),
    );
    await hook(root, cardAnswer("Approve the implementation?", "rename the button"));
    expect(savedChange(root).pending).toMatchObject({ answer: "request changes", notes: "rename the button" });
  });
});

describe("confirming the answer in the transcript (FR-MCP-062)", () => {
  it("TC-MCP-107: a pick the transcript confirms is applied", async () => {
    const root = makeProject();
    const { call, question } = await askedSpecCard(root);
    writeTranscript(root, question, "Approve");
    await hook(root, cardAnswer(question, "Approve"));
    expect(await call("workflow_advance", { to: "implement" })).toMatchObject({ answer: "approve", isError: false });
    const saved = savedChange(root);
    expect(saved.step).toBe("implement");
    expect(saved.decisions).toEqual([expect.objectContaining({ gate: "G1", answer: "approve", approver: "user" })]);
  });

  it("TC-MCP-108: a pick the transcript doesn't confirm is refused and asked again", async () => {
    for (const transcript of ["other card", "other answer", "missing"] as const) {
      const root = makeProject();
      const { call, question } = await askedSpecCard(root);
      if (transcript === "other card") writeTranscript(root, question, "Approve", "toolu_other");
      if (transcript === "other answer") writeTranscript(root, question, "Ask for changes");
      await hook(root, cardAnswer(question, "Approve"));
      const reply = await call("workflow_advance", { to: "implement" });
      expect(reply).toMatchObject({ isError: true });
      expect(String(reply["message"])).toContain("couldn't be confirmed in the Claude Code transcript");
      const saved = savedChange(root);
      expect(saved.step).toBe("spec");
      expect(saved.pending).toMatchObject({ answer: null, cardAnswer: null });
    }
  });

  it("TC-MCP-109: an answer from luseen approve to a card question needs no transcript", async () => {
    const root = makeProject();
    const { call } = await askedSpecCard(root);
    const store = openWorkflowStore(root);
    const answered = answerPending(await onlyChange(root), "approve", null, "2026-11-27T09:00:00.000Z");
    if ("refusal" in answered) throw new Error(answered.refusal);
    await store.save(answered.state);
    expect(await call("workflow_advance", { to: "implement" })).toMatchObject({ answer: "approve", isError: false });
  });

  it("asking again before the user answered returns the same card and records nothing", async () => {
    const root = makeProject();
    const { call, reply } = await askedSpecCard(root);
    expect(await call("workflow_advance", { to: "implement" })).toMatchObject({
      status: "ask-user",
      card: reply["card"],
    });
    expect(savedChange(root).pending).toMatchObject({ answer: null, isCard: true });
  });
});
