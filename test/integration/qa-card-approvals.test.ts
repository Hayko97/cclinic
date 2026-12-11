/** QA edge cases for approvals answered with Claude Code's question card (spec: mcp-server, FR-MCP-059 to FR-MCP-063). */
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { ElicitRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { openWorkflowStore } from "../../src/adapters/storage/workflow-store.js";
import { createWorkflowTools } from "../../src/application/workflow-tools.js";
import { createProjectServer, runSessionLink } from "../../src/cli/mcp-command.js";
import { createReporter } from "../../src/cli/reporter.js";
import { hasCardHook, mergeClaudeSettings } from "../../src/core/mcp-config.js";
import {
  beginChange,
  linkSession,
  questionCard,
  stateKey,
  withPending,
  type WorkflowState,
} from "../../src/core/workflow.js";
import {
  makeTempFolder,
  writeProject,
  isQaStartQuestion,
  RUN_QA_ANSWER,
  runQaOnWaitingCard,
} from "../support/helpers.js";

const SPEC = "user-login";
const CARD_HOOK = {
  matcher: "mcp__luseen__.*|AskUserQuestion|Edit|Write|MultiEdit|NotebookEdit",
  hooks: [{ type: "command", command: "npx luseen session-link" }],
};
const SESSION = "11111111-2222-3333-4444-555555555555";
const CARD_ID = "toolu_card_qa";
const NOW = "2026-11-27T09:00:00.000Z";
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

function makeProject(settings: object | string = { hooks: { PostToolUse: [CARD_HOOK] } }): string {
  const root = makeTempFolder();
  writeProject(root, {
    [`.luseen/sdd/specs/${SPEC}/spec.md`]: "# user-login\n\n| FR-AUTH-001 | lock |\n",
    [`.luseen/sdd/specs/${SPEC}/validation.md`]: "# validation\n",
    [`.luseen/sdd/specs/${SPEC}/verification.md`]: "# verification\n",
    ".luseen/sdd/README.md": "# SDD documentation\n",
    ".claude/settings.json": typeof settings === "string" ? settings : JSON.stringify(settings),
  });
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: root });
  return root;
}

const clients: Client[] = [];
afterEach(async () => {
  await Promise.all(clients.splice(0).map((client) => client.close()));
  vi.restoreAllMocks();
});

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
  clients.push(client);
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
  return { call, elicited, client };
}

const transcriptOf = (root: string) => path.join(root, "transcript.jsonl");

let printed = "";
async function hook(root: string, input: Record<string, unknown>): Promise<void> {
  printed = "";
  vi.spyOn(process.stdout, "write").mockImplementation((text: string | Uint8Array) => {
    printed += String(text);
    return true;
  });
  const full = { session_id: SESSION, transcript_path: transcriptOf(root), cwd: root, hook_event_name: "PostToolUse" };
  await runSessionLink(Readable.from([JSON.stringify({ ...full, ...input })]), { CLAUDE_PROJECT_DIR: root });
  vi.restoreAllMocks();
}

const linkThisSession = (root: string) => hook(root, { tool_name: "mcp__luseen__workflow_status" });

const cardHook = (answers: Record<string, string>, annotations?: Record<string, { notes?: string }>) => ({
  tool_name: "AskUserQuestion",
  tool_use_id: CARD_ID,
  tool_input: { questions: [] },
  tool_response: { questions: [], answers, ...(annotations === undefined ? {} : { annotations }) },
});

function transcriptEntry(answers: Record<string, string>, toolUseId = CARD_ID): string {
  return JSON.stringify({
    type: "user",
    message: { role: "user", content: [{ type: "tool_result", tool_use_id: toolUseId, content: "answered" }] },
    toolUseResult: { questions: [], answers },
  });
}

function savedFiles(root: string): string[] {
  const folder = path.join(root, ".luseen/workflow");
  return existsSync(folder) ? readdirSync(folder).sort() : [];
}

function saved(root: string, key = "branch-main") {
  return JSON.parse(readFileSync(path.join(root, `.luseen/workflow/${key}.json`), "utf8")) as WorkflowState;
}

const cardOf = (reply: Record<string, unknown>) =>
  (reply["card"] as { questions: { header: string; question: string; options: { label: string }[] }[] }).questions[0];

/** Starts a change, links this session, and returns the G1 card's question text. */
async function askedSpecCard(root: string) {
  const connection = await connect(root);
  await connection.call("workflow_begin", { changeType: "feature", spec: SPEC });
  await linkThisSession(root);
  const reply = await connection.call("workflow_advance", { to: "implement" });
  return { ...connection, reply, question: cardOf(reply)?.question ?? "" };
}

function gateState(root: string, gate: "G5" | "G6", question: string, answers: string[]): WorkflowState {
  const state = linkSession(
    beginChange({ changeType: "feature", spec: SPEC }, { key: stateKey(null, "main"), approverMode: "user", now: NOW }),
    { sessionId: SESSION, transcriptPath: transcriptOf(root) },
    NOW,
  );
  return withPending(
    { ...state, step: gate === "G5" ? "approval" : "commit" },
    { kind: "gate", gate, step: null, reason: null, question, answers, answer: null, notes: null, isCard: true },
    NOW,
  );
}

describe("QA: card headers (FR-MCP-059)", () => {
  it("gives each kind of question its header", () => {
    const asked = { question: "q", answers: ["yes", "no"], choices: [] } as never;
    const header = (kind: string, gate: string | null) =>
      questionCard({ kind, gate } as never, asked).questions[0]?.header;
    expect(header("gate", "G1")).toBe("Spec");
    expect(header("gate", "G5")).toBe("Approve");
    expect(header("gate", "G6")).toBe("Commit");
    expect(header("skip", null)).toBe("Skip step");
    expect(header("resume", null)).toBe("Continue?");
    expect(header("end", null)).toBe("Open change");
  });
});

describe("QA: card mode detection (FR-MCP-059, FR-MCP-060)", () => {
  it("an invalid regex matcher, a hand-changed command, or no settings file means elicitation", async () => {
    for (const settings of [
      { hooks: { PostToolUse: [{ ...CARD_HOOK, matcher: "mcp__luseen__.*|AskUserQuestion(" }] } },
      { hooks: { PostToolUse: [{ ...CARD_HOOK, hooks: [{ type: "command", command: "echo hi" }] }] } },
      "not json",
    ]) {
      const root = makeProject(settings);
      const { call, elicited } = await connect(root);
      await call("workflow_begin", { changeType: "feature", spec: SPEC });
      expect(await call("workflow_advance", { to: "implement" })).toMatchObject({ answer: "approve" });
      expect(elicited).toHaveLength(1);
    }
  });

  it("hasCardHook accepts luseen's own matcher and a broader one that still matches AskUserQuestion", () => {
    const of = (matcher: string) => JSON.stringify({ hooks: { PostToolUse: [{ ...CARD_HOOK, matcher }] } });
    expect(hasCardHook(of(CARD_HOOK.matcher))).toBe(true);
    expect(hasCardHook(of("AskUserQuestion|mcp__luseen__.*"))).toBe(true);
    expect(hasCardHook(of("mcp__luseen__.*"))).toBe(false);
    expect(hasCardHook(of("AskUserQuestionX"))).toBe(false);
    expect(hasCardHook(undefined)).toBe(false);
  });

  it("the pm-agent approver never asks by card, even when the client is in card mode", async () => {
    const states: WorkflowState[] = [];
    const askUser = vi.fn(() => Promise.resolve({ kind: "answered" as const, answer: "approve", notes: null }));
    const isCardMode = vi.fn(() => Promise.resolve(true));
    const { tools } = createWorkflowTools({
      approverMode: "pm-agent",
      states: {
        list: () => Promise.resolve([...states]),
        save: (state) => {
          const index = states.findIndex((item) => item.key === state.key);
          if (index === -1) states.push(state);
          else states[index] = state;
          return Promise.resolve();
        },
        listEnded: () => Promise.resolve([]),
        keepEnded: () => Promise.resolve(),
        removeEnded: () => Promise.resolve(),
      },
      useTasks: (_, run) => run(undefined),
      roadmapText: () => "",
      askUser,
      currentBranch: () => Promise.resolve("main"),
      headCommit: () => Promise.resolve("a".repeat(40)),
      readWorkSince: () => Promise.resolve({ laterCommit: null, uncommittedFiles: [] }),
      changedFiles: () => Promise.resolve([]),
      runHoldingTask: () => Promise.resolve(undefined),
      readRun: () => Promise.resolve(undefined),
      startPreview: () => Promise.resolve({ isRunning: false, detail: "" }),
      readDocument: () => Promise.resolve("# doc\n"),
      readDocumentAt: () => Promise.resolve(undefined),
      documentsFolder: ".luseen/sdd",
      isCardMode,
      readCardResult: () => Promise.resolve(undefined),
      readSettings: () => Promise.resolve({ workflow: "on" as const, values: {}, problem: null }),
      switchProject: () => Promise.reject(new Error("Not used")),
      switchTask: () => Promise.reject(new Error("Not used")),
      now: () => NOW,
    });
    const run = (name: string, input: object) => {
      const tool = tools.find((item) => item.name === name);
      if (tool === undefined) throw new Error(`No ${name}`);
      return tool.run(input);
    };
    await run("workflow_begin", { changeType: "feature", spec: SPEC });
    const reply = await run("workflow_advance", { to: "implement" });
    expect(reply.text).not.toContain("ask-user");
    expect(askUser).toHaveBeenCalledTimes(1);
    expect(states[0]?.pending?.isCard).not.toBe(true);
  });
});

describe("QA: recording card answers (FR-MCP-061)", () => {
  it("two questions on one card: only the waiting one is recorded", async () => {
    const root = makeProject();
    const { question } = await askedSpecCard(root);
    await hook(root, cardHook({ "Which colour?": "Blue", [question]: "Approve" }));
    expect(saved(root).pending).toMatchObject({ answer: "approve", notes: null, cardAnswer: { toolUseId: CARD_ID } });
    expect(printed).toBe("");
  });

  it("whitespace-only notes are recorded as no notes", async () => {
    const root = makeProject();
    const { question } = await askedSpecCard(root);
    await hook(root, cardHook({ [question]: "Approve" }, { [question]: { notes: "   \n " } }));
    expect(saved(root).pending).toMatchObject({ answer: "approve", notes: null });
  });

  it("another gate's label at G5 counts as typed text, a change request", async () => {
    const root = makeProject();
    await openWorkflowStore(root).save(
      gateState(root, "G5", "Approve the implementation?", ["approve", "request changes"]),
    );
    await hook(root, cardHook({ "Approve the implementation?": "Ask for changes" }));
    expect(saved(root).pending).toMatchObject({ answer: "request changes", notes: "Ask for changes" });
  });

  it("G5's own 'Approve' label maps to approve", async () => {
    const root = makeProject();
    await openWorkflowStore(root).save(
      gateState(root, "G5", "Approve the implementation?", ["approve", "request changes"]),
    );
    await hook(root, cardHook({ "Approve the implementation?": "Approve" }));
    expect(saved(root).pending).toMatchObject({ answer: "approve", notes: null });
  });

  it("typed 'approve' in lower case at G1 is typed text, recorded as refine", async () => {
    const root = makeProject();
    const { question } = await askedSpecCard(root);
    await hook(root, cardHook({ [question]: "approve" }));
    expect(saved(root).pending).toMatchObject({ answer: "refine", notes: "approve" });
  });

  it("a second card answer doesn't overwrite the first", async () => {
    const root = makeProject();
    const { question } = await askedSpecCard(root);
    await hook(root, cardHook({ [question]: "Approve" }));
    await hook(root, { ...cardHook({ [question]: "Ask for changes" }), tool_use_id: "toolu_second" });
    expect(saved(root).pending).toMatchObject({ answer: "approve", cardAnswer: { toolUseId: CARD_ID } });
  });

  it("malformed tool responses or a missing tool_use_id write nothing and print nothing", async () => {
    const root = makeProject();
    const { question } = await askedSpecCard(root);
    const before = readFileSync(path.join(root, ".luseen/workflow/branch-main.json"), "utf8");
    for (const input of [
      { ...cardHook({}), tool_response: "Approve" },
      { ...cardHook({}), tool_response: null },
      { ...cardHook({}), tool_response: { answers: [question, "Approve"] } },
      { ...cardHook({}), tool_response: { answers: { [question]: 1 } } },
      { ...cardHook({ [question]: "Approve" }), tool_use_id: undefined },
      { ...cardHook({ [question]: "Approve" }), tool_response: { answers: { [question]: "Approve" }, annotations: 5 } },
    ]) {
      await hook(root, input);
      expect(printed).toBe("");
    }
    expect(readFileSync(path.join(root, ".luseen/workflow/branch-main.json"), "utf8")).toBe(before);
  });

  it("with no workflow folder, or no open change, the hook writes no file", async () => {
    const root = makeProject();
    await hook(root, cardHook({ "Anything?": "Approve" }));
    expect(existsSync(path.join(root, ".luseen/workflow"))).toBe(false);
    expect(printed).toBe("");

    const doneRoot = makeProject();
    const state = gateState(doneRoot, "G5", "Q?", ["approve", "request changes"]);
    await openWorkflowStore(doneRoot).save({ ...state, status: "done" });
    const before = savedFiles(doneRoot);
    const content = readFileSync(path.join(doneRoot, ".luseen/workflow/branch-main.json"), "utf8");
    await hook(doneRoot, cardHook({ "Q?": "Approve" }));
    expect(savedFiles(doneRoot)).toEqual(before);
    expect(readFileSync(path.join(doneRoot, ".luseen/workflow/branch-main.json"), "utf8")).toBe(content);
  });

  it("an AskUserQuestion hook in a folder with no luseen project creates nothing", async () => {
    const root = makeTempFolder();
    await hook(root, cardHook({ "Q?": "Approve" }));
    expect(readdirSync(root)).toEqual([]);
  });
});

describe("QA: confirming in the transcript (FR-MCP-062)", () => {
  it("typed text at G1 confirmed by the transcript is applied as refine with the text as notes", async () => {
    const root = makeProject();
    const { call, question } = await askedSpecCard(root);
    writeFileSync(transcriptOf(root), `${transcriptEntry({ [question]: "add a limit" })}\n`);
    await hook(root, cardHook({ [question]: "add a limit" }));
    const reply = await call("workflow_advance", { to: "implement" });
    expect(reply).toMatchObject({ answer: "refine", isError: false });
    const state = saved(root);
    expect(state.step).toBe("spec");
    expect(state.decisions).toEqual([expect.objectContaining({ gate: "G1", answer: "refine", notes: "add a limit" })]);
  });

  it("an entry only in the transcript's newest part is found; one before it is not", async () => {
    const root = makeProject();
    const { call, question } = await askedSpecCard(root);
    const filler = `${JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text: "x".repeat(1000) }] } })}\n`;
    const padding = filler.repeat(Math.ceil(17_000_000 / filler.length));
    writeFileSync(transcriptOf(root), `${transcriptEntry({ [question]: "Approve" })}\n${padding}`);
    await hook(root, cardHook({ [question]: "Approve" }));
    expect(await call("workflow_advance", { to: "implement" })).toMatchObject({ isError: true });
    expect(saved(root).pending).toMatchObject({ answer: null, cardAnswer: null });

    writeFileSync(transcriptOf(root), `${padding}${transcriptEntry({ [question]: "Approve" })}\n`);
    expect(await call("workflow_advance", { to: "implement" })).toMatchObject({ status: "ask-user" });
    await hook(root, cardHook({ [question]: "Approve" }));
    expect(await call("workflow_advance", { to: "implement" })).toMatchObject({ answer: "approve", isError: false });
    expect(saved(root).step).toBe("implement");
  }, 30_000);

  it("a change asked by card is approved after the client reconnects", async () => {
    const root = makeProject();
    const { client, question } = await askedSpecCard(root);
    await client.close();
    writeFileSync(transcriptOf(root), `${transcriptEntry({ [question]: "Approve" })}\n`);
    await hook(root, cardHook({ [question]: "Approve" }));
    const again = await connect(root);
    expect(await again.call("workflow_advance", { to: "implement" })).toMatchObject({
      answer: "approve",
      isError: false,
    });
    expect(again.elicited).toEqual([]);
    expect(saved(root).step).toBe("implement");
  });

  it("a stale card answered after the question text changed records nothing", async () => {
    const root = makeProject();
    const { call, question } = await askedSpecCard(root);
    const state = saved(root);
    if (state.pending === null) throw new Error("No question");
    await openWorkflowStore(root).save({ ...state, pending: { ...state.pending, question: `${question} (v2)` } });
    await hook(root, cardHook({ [question]: "Approve" }));
    expect(saved(root).pending).toMatchObject({ answer: null });
    expect(await call("workflow_advance", { to: "implement" })).toMatchObject({ status: "ask-user" });
  });
});

describe("QA: skip, resume and end cards end to end (FR-MCP-059 to FR-MCP-062)", () => {
  it("'Skip it' on the skip card skips the step", async () => {
    const root = makeProject();
    const { call } = await connect(root);
    await call("workflow_begin", { changeType: "bug", spec: SPEC });
    await linkThisSession(root);
    const reply = await call("workflow_skip", { step: "qa", reason: "docs only" });
    const question = cardOf(reply)?.question ?? "";
    writeFileSync(transcriptOf(root), `${transcriptEntry({ [question]: "Skip it" })}\n`);
    await hook(root, cardHook({ [question]: "Skip it" }));
    expect(await call("workflow_skip", { step: "qa", reason: "docs only" })).toMatchObject({ isError: false });
    expect(saved(root).skips).toEqual([expect.objectContaining({ step: "qa", reason: "docs only" })]);
    expect(saved(root).pending).toBeNull();
  });

  it("'Don't skip' on the skip card doesn't skip", async () => {
    const root = makeProject();
    const { call } = await connect(root);
    await call("workflow_begin", { changeType: "bug", spec: SPEC });
    await linkThisSession(root);
    const question = cardOf(await call("workflow_skip", { step: "qa", reason: "docs only" }))?.question ?? "";
    writeFileSync(transcriptOf(root), `${transcriptEntry({ [question]: "Don't skip" })}\n`);
    await hook(root, cardHook({ [question]: "Don't skip" }));
    const reply = await call("workflow_skip", { step: "qa", reason: "docs only" });
    expect(String(reply["message"])).toContain("isn't skipped");
    expect(saved(root).skips).toEqual([]);
  });

  it("'Continue' on the resume card resumes a stopped change; 'End the change' ends it", async () => {
    for (const [label, status] of [
      ["Continue", "open"],
      ["End the change", "done"],
    ] as const) {
      const root = makeProject();
      const store = openWorkflowStore(root);
      const state = linkSession(
        beginChange(
          { changeType: "feature", spec: SPEC },
          { key: stateKey(null, "main"), approverMode: "user", now: NOW },
        ),
        { sessionId: SESSION, transcriptPath: transcriptOf(root) },
        NOW,
      );
      await store.save({ ...state, step: "qa", status: "stopped", reason: "QA failed 3 times." });
      const { call } = await connect(root);
      const reply = await call("workflow_resume");
      expect(cardOf(reply)).toMatchObject({ header: "Continue?" });
      const question = cardOf(reply)?.question ?? "";
      writeFileSync(transcriptOf(root), `${transcriptEntry({ [question]: label })}\n`);
      await hook(root, cardHook({ [question]: label }));
      expect(await call("workflow_resume")).toMatchObject({ isError: false });
      expect(saved(root).status).toBe(status);
    }
  });

  it("'End it and start the new one' on the open-change card ends it and begins the new change", async () => {
    const root = makeProject();
    const store = openWorkflowStore(root);
    const other = linkSession(
      beginChange(
        { changeType: "feature", spec: SPEC, taskId: 7 },
        { key: stateKey(7, "main"), approverMode: "user", now: NOW },
      ),
      { sessionId: SESSION, transcriptPath: transcriptOf(root) },
      NOW,
    );
    await store.save(other);
    const { call } = await connect(root);
    const reply = await call("workflow_begin", { changeType: "bug", spec: SPEC });
    const question = cardOf(reply)?.question ?? "";
    writeFileSync(transcriptOf(root), `${transcriptEntry({ [question]: "End it and start the new one" })}\n`);
    await hook(root, cardHook({ [question]: "End it and start the new one" }));
    expect(await call("workflow_begin", { changeType: "bug", spec: SPEC })).toMatchObject({ isError: false });
    const states = await store.list();
    expect(states.filter((item) => item.status === "open")).toEqual([
      expect.objectContaining({ changeType: "bug", taskId: null }),
    ]);
  });
});

describe("QA: settings merge (FR-MCP-044, FR-MCP-060, FR-MCP-063)", () => {
  it("a hand-changed luseen hook is kept, and no deny rule is added next to it", () => {
    const changed = JSON.stringify({
      hooks: {
        PostToolUse: [{ ...CARD_HOOK, hooks: [{ type: "command", command: "npx luseen@0.1.5 session-link" }] }],
      },
    });
    expect(mergeClaudeSettings(changed)).toMatchObject({ status: "kept" });
  });

  it("the deny rule isn't added twice, and unreadable permissions leave the file alone", () => {
    const withRule = JSON.stringify({
      permissions: { deny: ["Edit(.luseen/workflow/**)"] },
      hooks: { PostToolUse: [CARD_HOOK] },
    });
    expect(mergeClaudeSettings(withRule)).toMatchObject({ status: "unchanged" });
    expect(mergeClaudeSettings(JSON.stringify({ permissions: { deny: "x" } }))).toMatchObject({ status: "unreadable" });
    expect(mergeClaudeSettings(JSON.stringify({ permissions: [] }))).toMatchObject({ status: "unreadable" });
  });

  it("the earlier and the new entry both present: the earlier one goes", () => {
    const both = JSON.stringify({
      permissions: { deny: ["Edit(.luseen/workflow/**)"] },
      hooks: { PostToolUse: [{ ...CARD_HOOK, matcher: "mcp__luseen__.*" }, CARD_HOOK] },
    });
    const merged = mergeClaudeSettings(both);
    expect(merged).toMatchObject({ status: "updated" });
    if (!("content" in merged)) throw new Error("No content");
    expect(JSON.parse(merged.content)).toEqual({
      permissions: { deny: ["Edit(.luseen/workflow/**)"] },
      hooks: { PostToolUse: [CARD_HOOK] },
    });
  });
});
