/** QA edge cases for the files each change touched and the uncommitted work (spec: mcp-server, FR-MCP-064 to FR-MCP-068). */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { ElicitRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openTaskStore } from "../../src/adapters/storage/task-store.js";
import { openWorkflowStore } from "../../src/adapters/storage/workflow-store.js";
import { answerChange } from "../../src/application/gui-answers.js";
import { createProjectServer, runSessionLink } from "../../src/cli/mcp-command.js";
import { createReporter } from "../../src/cli/reporter.js";
import { buildCanvas } from "../../src/core/canvas.js";
import { answerPending, type WorkflowState } from "../../src/core/workflow.js";
import { makeTempFolder, writeProject } from "../support/helpers.js";

const SPEC = "gui";
const SESSION = "11111111-2222-3333-4444-555555555555";
const CARD_ID = "toolu_end_files";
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
const commit = (root: string, message: string) =>
  git(root, "-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "-m", message);

/** A Git repository with the luseen project in `sub` ("" for the top), everything committed. */
function makeRepo(sub = "", extra: Record<string, string> = {}): { repo: string; root: string } {
  const repo = makeTempFolder();
  const prefix = sub === "" ? "" : `${sub}/`;
  writeProject(repo, {
    [`${prefix}.luseen/sdd/specs/${SPEC}/spec.md`]: "# gui\n\n| FR-GUI-001 | x |\n",
    [`${prefix}.luseen/sdd/specs/${SPEC}/validation.md`]: "# validation\n",
    [`${prefix}.luseen/sdd/specs/${SPEC}/verification.md`]: "# verification\n",
    [`${prefix}.luseen/sdd/README.md`]: "# SDD\n",
    ".gitignore": "**/.luseen/tasks.db*\n",
    [`${prefix}base.ts`]: "export const base = 1;\n",
    ...extra,
  });
  git(repo, "init", "-q", "-b", "main");
  git(repo, "add", "-A");
  commit(repo, "start");
  return { repo, root: sub === "" ? repo : path.join(repo, sub) };
}

function write(root: string, file: string, text = `export const x = "${file}";\n`): void {
  mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
  writeFileSync(path.join(root, file), text);
}

const clients: Client[] = [];
beforeEach(() => {
  vi.spyOn(process.stdout, "write").mockImplementation(() => true);
});
afterEach(async () => {
  await Promise.all(clients.splice(0).map((client) => client.close()));
  vi.restoreAllMocks();
});

async function connect(root: string, answers: string[] | null = [], name = "test") {
  const server = await createProjectServer({ dir: root, approver: "user" }, context);
  const client = new Client(
    { name, version: "2.1.332" },
    { capabilities: answers === null ? {} : { elicitation: {} } },
  );
  const asked: string[] = [];
  if (answers !== null)
    client.setRequestHandler(ElicitRequestSchema, (request) => {
      asked.push(request.params.message);
      const next = answers.shift() ?? "cancel";
      return next === "cancel" ? { action: "cancel" } : { action: "accept", content: { answer: next } };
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
    return { ...body, isError: result.isError === true };
  };
  return { call, asked };
}

const folder = (root: string) => path.join(root, ".luseen/workflow");
const saved = (root: string, key = "branch-main") =>
  JSON.parse(readFileSync(path.join(folder(root), `${key}.json`), "utf8")) as WorkflowState;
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

type Uncommitted = {
  changes: { name: string; files: string[]; fileCount: number; status: string }[];
  unattributed: string[];
  unattributedCount: number;
  total: number;
};
const uncommittedOf = (status: Record<string, unknown>) => status["uncommitted"] as Uncommitted;

/** An open change with no task at `qa`, with `a.ts` and `b.ts` uncommitted of its own. */
async function openAtQa(root: string, answers: string[] | null, name?: string) {
  const connection = await connect(root, answers === null ? null : ["approve", ...answers], name);
  await connection.call("workflow_begin", { changeType: "feature", spec: SPEC });
  if (answers === null) {
    // No elicitation: G1 waits for `luseen approve`.
    await connection.call("workflow_advance", { to: "implement" });
    await answerWaiting(root, "approve");
  }
  await connection.call("workflow_advance", { to: "implement" });
  await connection.call("workflow_advance", { to: "qa" });
  write(root, "a.ts");
  write(root, "b.ts");
  await connection.call("workflow_status");
  return connection;
}

/** As `luseen approve` does: records the answer on the waiting question's newest state. */
async function answerWaiting(root: string, answer: string, key = "branch-main") {
  const store = openWorkflowStore(root);
  const state = (await store.list()).find((item) => item.key === key);
  if (state === undefined) throw new Error("No state");
  const outcome = answerPending(state, answer, null, new Date().toISOString());
  if ("refusal" in outcome) throw new Error(outcome.refusal);
  await store.save(outcome.state);
}

describe("QA: a project in a subfolder of its repository (FR-MCP-064, FR-MCP-065)", () => {
  it("records paths relative to the project, never a file outside it, and lists outside files as ../", async () => {
    const { repo, root } = makeRepo("app");
    write(repo, "before-outside.ts");
    const { call } = await connect(root);
    await call("workflow_begin", { changeType: "feature", spec: SPEC });
    expect(saved(root).filesAtStart).toEqual(["../before-outside.ts"]);
    await hook(root, "mcp__luseen__workflow_status");
    write(root, "src/b.ts");
    await hook(root, "Edit", { tool_input: { file_path: path.join(root, "src/b.ts") } });
    write(repo, "outside.ts");
    await hook(root, "Write", { tool_input: { file_path: path.join(repo, "outside.ts") } });
    const status = await call("workflow_status");
    expect(saved(root).files).toEqual(["src/b.ts"]);
    const uncommitted = uncommittedOf(status);
    expect(uncommitted.changes.map((item) => [item.name, item.files])).toEqual([["branch-main", ["src/b.ts"]]]);
    expect(uncommitted.unattributed).toEqual(["../before-outside.ts", "../outside.ts"]);
    expect(uncommitted.total).toBe(3);
    // luseen's own state in the subfolder project is never listed.
    expect(JSON.stringify(uncommitted)).not.toContain(".luseen/workflow");
  });
});

describe("QA: renames in Git status (FR-MCP-064)", () => {
  it("a staged rename records the new path; an unstaged move records the new file and the deleted one", async () => {
    const { root } = makeRepo("", { "old.ts": "old\n", "moved.ts": "moved\n" });
    const { call } = await connect(root);
    await call("workflow_begin", { changeType: "feature", spec: SPEC });
    git(root, "mv", "old.ts", "new.ts");
    renameSync(path.join(root, "moved.ts"), path.join(root, "moved-2.ts"));
    await call("workflow_status");
    const files = saved(root).files;
    expect(files).toContain("new.ts");
    expect(files).toContain("moved-2.ts");
    expect(files).toContain("moved.ts");
  });
});

describe("QA: the hook racing a tool save (FR-MCP-064)", () => {
  it("a save from a state read before the hook recorded a file keeps that file", async () => {
    const { root } = makeRepo();
    const { call } = await connect(root);
    await call("workflow_begin", { changeType: "feature", spec: SPEC });
    await hook(root, "mcp__luseen__workflow_status");
    const store = openWorkflowStore(root);
    const stale = (await store.list()).find((item) => item.key === "branch-main");
    if (stale === undefined) throw new Error("No state");
    await hook(root, "Edit", { tool_input: { file_path: path.join(root, "late.ts") } });
    await store.save({ ...stale, step: "implement", files: ["early.ts"] });
    expect(saved(root)).toMatchObject({ step: "implement", files: ["early.ts", "late.ts"] });
  });

  it("the same file edited twice is recorded once, and files stay sorted", async () => {
    const { root } = makeRepo();
    const { call } = await connect(root);
    await call("workflow_begin", { changeType: "feature", spec: SPEC });
    await hook(root, "mcp__luseen__workflow_status");
    for (const file of ["z.ts", "a.ts", "z.ts", "./m.ts"])
      await hook(root, "MultiEdit", { tool_input: { file_path: path.join(root, file) } });
    expect(saved(root).files).toEqual(["a.ts", "m.ts", "z.ts"]);
  });
});

describe("QA: kept ended changes (FR-MCP-066)", () => {
  it("a hand-edited kept change with an unsafe key is deleted only inside ended/, and nothing outside is touched", async () => {
    const { root } = makeRepo();
    const { call } = await connect(root);
    await call("workflow_begin", { changeType: "feature", spec: SPEC });
    const state = saved(root);
    const ended = path.join(folder(root), "ended");
    mkdirSync(ended, { recursive: true });
    write(root, "victim.json", "keep me\n");
    git(root, "add", "victim.json");
    commit(root, "victim");
    writeFileSync(
      path.join(ended, "odd.json"),
      JSON.stringify({ ...state, key: "../../victim", status: "done", files: ["gone.ts"] }),
    );
    const status = await call("workflow_status");
    expect(status).toMatchObject({ isError: false });
    expect(readdirSync(ended)).toEqual([]);
    expect(readFileSync(path.join(root, "victim.json"), "utf8")).toBe("keep me\n");
  });

  it("a kept change whose files are partly committed is listed with what's left, and kept", async () => {
    const { root } = makeRepo();
    const { call } = await connect(root, ["yes"]);
    await call("workflow_begin", { changeType: "feature", spec: SPEC });
    write(root, "a.ts");
    write(root, "b.ts");
    await call("workflow_status");
    expect(await call("workflow_begin", { changeType: "bug", spec: SPEC })).toMatchObject({ isError: false });
    git(root, "add", "a.ts");
    commit(root, "a");
    const status = await call("workflow_status");
    const kept = uncommittedOf(status).changes.find((item) => item.status === "done");
    expect(kept).toMatchObject({ name: "branch-main", files: ["b.ts"], fileCount: 1 });
    expect(readdirSync(path.join(folder(root), "ended"))).toHaveLength(1);
    expect(status["message"]).toContain("branch-main (gui): ended at spec, not committed, 1 files uncommitted");
  });

  it("the same change name ended twice in the same second gets -2", async () => {
    const { root } = makeRepo();
    const { call } = await connect(root, ["yes", "yes"]);
    await call("workflow_begin", { changeType: "feature", spec: SPEC });
    write(root, "a.ts");
    await call("workflow_status");
    const first = saved(root);
    await call("workflow_begin", { changeType: "bug", spec: SPEC });
    // A second change that started in the same second as the first, ended with its own file.
    const store = openWorkflowStore(root);
    await store.save({ ...saved(root), startedAt: first.startedAt.replace(/\.\d+Z$/, ".999Z") });
    write(root, "b.ts");
    await call("workflow_status");
    await call("workflow_begin", { changeType: "bug", spec: SPEC });
    const stamp = first.startedAt.replace(/[-:]/g, "").replace(/\..*$/, "");
    expect(readdirSync(path.join(folder(root), "ended")).sort()).toEqual([
      `branch-main-${stamp}-2.json`,
      `branch-main-${stamp}.json`,
    ]);
  });
});

describe("QA: the end question with the change's own files (FR-MCP-067)", () => {
  it("TC-MCP-120 (yes): ends it with FR-MCP-051's reason, starts the new change, and leaves the files", async () => {
    const { root } = makeRepo();
    const { call } = await openAtQa(root, ["yes"]);
    expect(await call("workflow_begin", { changeType: "bug", spec: SPEC })).toMatchObject({ isError: false });
    const ended = readdirSync(path.join(folder(root), "ended"));
    const old = JSON.parse(readFileSync(path.join(folder(root), "ended", ended[0] ?? ""), "utf8")) as WorkflowState;
    expect(old).toMatchObject({
      status: "done",
      isCommitted: false,
      reason: "The user ended it to start another change.",
    });
    expect(saved(root)).toMatchObject({ status: "open", changeType: "bug" });
    expect(existsSync(path.join(root, "a.ts"))).toBe(true);
    expect(git(root, "status", "--porcelain")).toContain("a.ts");
  });

  it("TC-MCP-120 (commit): the reply says to commit with the requirement IDs and call workflow_begin again", async () => {
    const { root } = makeRepo();
    const { call } = await openAtQa(root, ["commit"]);
    const reply = await call("workflow_begin", { changeType: "bug", spec: SPEC });
    expect(reply).toMatchObject({ isError: true });
    expect(String(reply["message"])).toMatch(/requirement IDs/);
    expect(String(reply["message"])).toContain("workflow_begin again");
    expect(saved(root)).toMatchObject({ status: "open", step: "qa", pending: null });
  });

  it("task: when the task database can't be opened, nothing changes", async () => {
    const { root } = makeRepo();
    const { call } = await openAtQa(root, ["task"]);
    mkdirSync(path.join(root, ".luseen/tasks.db"));
    const reply = await call("workflow_begin", { changeType: "bug", spec: SPEC });
    expect(reply).toMatchObject({ isError: true });
    expect(saved(root)).toMatchObject({ status: "open", step: "qa", changeType: "feature" });
    expect(existsSync(path.join(folder(root), "ended"))).toBe(false);
    expect(String(reply["message"])).toContain("The task couldn't be saved, so nothing changed");
  });

  it("without elicitation the question waits for luseen approve, with its four labels, and a task answer applies", async () => {
    const { root } = makeRepo();
    const { call } = await openAtQa(root, null);
    const waiting = await call("workflow_begin", { changeType: "bug", spec: SPEC });
    expect(waiting).toMatchObject({ status: "waiting-for-approval", answers: ["commit", "task", "yes", "no"] });
    expect((waiting["choices"] as { label: string }[]).map((choice) => choice.label)).toEqual([
      "Commit its files first",
      "Save it as a task",
      "End it, leave the files",
      "Keep it",
    ]);
    expect(saved(root).pending).toMatchObject({ kind: "end-files", answer: null });
    const store = openWorkflowStore(root);
    const state = (await store.list()).find((item) => item.key === "branch-main");
    if (state === undefined) throw new Error("No state");
    expect(answerPending(state, "maybe", null, new Date().toISOString())).toHaveProperty("refusal");
    await answerWaiting(root, "task");
    expect(await call("workflow_begin", { changeType: "bug", spec: SPEC })).toMatchObject({ isError: false });
    const tasks = openTaskStore(path.join(root, ".luseen"), "read");
    const added = tasks?.listTasks(false).at(-1);
    tasks?.close();
    expect(added).toMatchObject({ title: "Finish the gui change left open at qa", spec: SPEC });
    expect(saved(root)).toMatchObject({ status: "open", changeType: "bug" });
  });

  it("the GUI shows the waiting end-files question with its labels, and records an answer", async () => {
    const { root } = makeRepo();
    const { call } = await openAtQa(root, null);
    await call("workflow_begin", { changeType: "bug", spec: SPEC });
    const store = openWorkflowStore(root);
    const states = await store.list();
    const view = JSON.stringify(
      buildCanvas(
        { overview: { roadmaps: [], unassigned: [] }, runs: [], workflows: states, problems: [] },
        new Date(),
      ),
    );
    for (const label of ["Commit its files first", "Save it as a task", "End it, leave the files", "Keep it"])
      expect(view).toContain(label);
    const question = states.find((item) => item.key === "branch-main")?.pending?.question;
    const result = await answerChange(
      { update: (key, decide) => store.update(key, decide), now: () => new Date() },
      "branch-main",
      { question, answer: "commit" },
    );
    expect(result).toMatchObject({ status: "answered" });
    expect(saved(root).pending).toMatchObject({ kind: "end-files", answer: "commit" });
  });
});

describe("QA: the end-files question as a card (FR-MCP-059, FR-MCP-061, FR-MCP-067)", () => {
  function transcriptEntry(answers: Record<string, string>): string {
    return JSON.stringify({
      type: "user",
      message: { role: "user", content: [{ type: "tool_result", tool_use_id: CARD_ID, content: "answered" }] },
      toolUseResult: { questions: [], answers },
    });
  }

  async function cardAnswered(label: string) {
    const { root } = makeRepo("", { ".claude/settings.json": JSON.stringify({ hooks: { PostToolUse: [CARD_HOOK] } }) });
    const { call } = await connect(root, ["approve"], "claude-code");
    await call("workflow_begin", { changeType: "feature", spec: SPEC });
    await hook(root, "mcp__luseen__workflow_status");
    // G1 by card, then answered.
    const g1 = await call("workflow_advance", { to: "implement" });
    const g1Question = (g1["card"] as { questions: { question: string }[] }).questions[0]?.question ?? "";
    writeFileSync(transcriptOf(root), `${transcriptEntry({ [g1Question]: "Approve" })}\n`);
    await hook(root, "AskUserQuestion", {
      tool_use_id: CARD_ID,
      tool_input: { questions: [] },
      tool_response: { questions: [], answers: { [g1Question]: "Approve" } },
    });
    await call("workflow_advance", { to: "implement" });
    write(root, "a.ts");
    write(root, "b.ts");
    await call("workflow_status");
    const reply = await call("workflow_begin", { changeType: "bug", spec: SPEC });
    const card = (reply["card"] as { questions: { header: string; question: string; options: { label: string }[] }[] })
      .questions[0];
    const question = card?.question ?? "";
    writeFileSync(transcriptOf(root), `${transcriptEntry({ [question]: label })}\n`);
    await hook(root, "AskUserQuestion", {
      tool_use_id: CARD_ID,
      tool_input: { questions: [] },
      tool_response: { questions: [], answers: { [question]: label } },
    });
    return { root, call, card };
  }

  it("the card has the Open change header and the four labels; Save it as a task saves one and starts", async () => {
    const { root, call, card } = await cardAnswered("Save it as a task");
    expect(card?.header).toBe("Open change");
    expect(card?.options.map((option) => option.label)).toEqual([
      "Commit its files first",
      "Save it as a task",
      "End it, leave the files",
      "Keep it",
    ]);
    expect(await call("workflow_begin", { changeType: "bug", spec: SPEC })).toMatchObject({ isError: false });
    expect(saved(root)).toMatchObject({ status: "open", changeType: "bug" });
    const tasks = openTaskStore(path.join(root, ".luseen"), "read");
    expect(tasks?.listTasks(false).at(-1)?.title).toBe("Finish the gui change left open at implement");
    tasks?.close();
  });

  it("Commit its files first refuses, names the files, and clears the question", async () => {
    const { root, call } = await cardAnswered("Commit its files first");
    const reply = await call("workflow_begin", { changeType: "bug", spec: SPEC });
    expect(reply).toMatchObject({ isError: true });
    expect(String(reply["message"])).toContain("a.ts, b.ts");
    expect(saved(root)).toMatchObject({ status: "open", changeType: "feature", pending: null });
  });
});

describe("QA: uncommitted lists (FR-MCP-065)", () => {
  it("TC-MCP-116: an open change with 40 files of its own lists 30 paths and the count of 40", async () => {
    const { root } = makeRepo();
    const { call } = await connect(root);
    await call("workflow_begin", { changeType: "feature", spec: SPEC });
    for (let index = 1; index <= 40; index += 1) write(root, `f${String(index).padStart(2, "0")}.ts`);
    const status = await call("workflow_status");
    const [change] = uncommittedOf(status).changes;
    expect(change?.files).toHaveLength(30);
    expect(change?.fileCount).toBe(40);
    expect(status["message"]).toContain("branch-main (gui): open at spec, 40 files uncommitted");
  });

  it("40 files of no change list 30 paths and the count of 40", async () => {
    const { root } = makeRepo();
    for (let index = 1; index <= 40; index += 1) write(root, `f${String(index).padStart(2, "0")}.ts`);
    const { call } = await connect(root);
    const status = await call("workflow_status");
    expect(uncommittedOf(status)).toMatchObject({ changes: [], unattributedCount: 40, total: 40 });
    expect(uncommittedOf(status).unattributed).toHaveLength(30);
    expect(status["message"]).toContain("40 uncommitted files belong to no change");
  });
});

describe("QA: the commit reply (FR-MCP-068)", () => {
  it("TC-MCP-123: a yes at the commit tells the agent to stage only the listed files, by path", async () => {
    const { root } = makeRepo();
    const { call } = await connect(root, ["approve", "approve", "yes"]);
    await call("workflow_begin", { changeType: "feature", spec: SPEC });
    await call("workflow_advance", { to: "implement" });
    write(root, "a.ts");
    await call("workflow_advance", { to: "qa" });
    await call("qa_report", { passed: true });
    await call("workflow_advance", { to: "review" });
    await call("review_report", { verdict: "approve", findings: { blocking: 0, shouldFix: 0, nit: 0 } });
    await call("workflow_advance", { to: "preview" });
    await call("preview_start");
    await call("workflow_advance", { to: "approval" });
    await call("workflow_advance", { to: "commit" });
    const done = await call("workflow_advance", { to: "done", summary: "feat: a (FR-GUI-001)" });
    expect(done).toMatchObject({ answer: "yes", files: ["a.ts"] });
    expect(String(done["message"])).toMatch(/stage only/i);
    expect(String(done["message"])).toMatch(/by path/i);
  });
});
