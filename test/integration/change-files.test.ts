/** Uncommitted work by change: files each change touched, kept ended changes and the end question (spec: mcp-server). */
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { ElicitRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openTaskStore } from "../../src/adapters/storage/task-store.js";
import { createProjectServer, runSessionLink } from "../../src/cli/mcp-command.js";
import { createReporter } from "../../src/cli/reporter.js";
import type { WorkflowState } from "../../src/core/workflow.js";
import { makeTempFolder, writeProject, isQaStartQuestion, RUN_QA_ANSWER } from "../support/helpers.js";

const SPEC = "gui";
const SESSION = "11111111-2222-3333-4444-555555555555";
const FINDINGS = { blocking: 0, shouldFix: 0, nit: 0 };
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

/** A Git project on `main` with one spec, everything committed, and `tasks` tasks. */
function makeProject(tasks = 0): string {
  const root = makeTempFolder();
  writeProject(root, {
    [`.luseen/sdd/specs/${SPEC}/spec.md`]: "# gui\n\n| FR-GUI-001 | x |\n",
    [`.luseen/sdd/specs/${SPEC}/validation.md`]: "# validation\n",
    [`.luseen/sdd/specs/${SPEC}/verification.md`]: "# verification\n",
    ".luseen/sdd/README.md": "# SDD\n",
    ".gitignore": ".luseen/tasks.db*\n",
    "base.ts": "export const base = 1;\n",
  });
  if (tasks > 0) {
    const store = openTaskStore(path.join(root, ".luseen"), "create");
    for (let id = 1; id <= tasks; id += 1)
      store?.addTask({ title: id === 7 ? "Add login" : `T${String(id)}`, spec: SPEC });
    store?.close();
  }
  git(root, "init", "-q", "-b", "main");
  git(root, "add", "-A");
  git(root, "-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "-m", "start");
  return root;
}

function write(root: string, file: string): void {
  writeFileSync(path.join(root, file), `export const x = "${file}";\n`);
}

const clients: Client[] = [];
afterEach(async () => {
  await Promise.all(clients.splice(0).map((client) => client.close()));
});
beforeEach(() => {
  vi.spyOn(process.stdout, "write").mockImplementation(() => true);
});
afterEach(() => {
  vi.restoreAllMocks();
});

async function connect(root: string, answers: string[] = []) {
  const server = await createProjectServer({ dir: root, approver: "user" }, context);
  const client = new Client({ name: "test", version: "1.0.0" }, { capabilities: { elicitation: {} } });
  const asked: { message: string; titles: unknown }[] = [];
  client.setRequestHandler(ElicitRequestSchema, (request) => {
    if (isQaStartQuestion(request)) return RUN_QA_ANSWER;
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

const workflowFolder = (root: string) => path.join(root, ".luseen/workflow");
const saved = (root: string, key: string) =>
  JSON.parse(readFileSync(path.join(workflowFolder(root), `${key}.json`), "utf8")) as WorkflowState;

async function hook(root: string, toolName: string, toolInput: unknown = {}, sessionId = SESSION) {
  const input = JSON.stringify({
    session_id: sessionId,
    transcript_path: `/home/me/.claude/projects/p/${sessionId}.jsonl`,
    cwd: root,
    hook_event_name: "PostToolUse",
    tool_name: toolName,
    tool_input: toolInput,
  });
  await runSessionLink(Readable.from([input]), {});
}

/** Drives the open change from `spec` to `commit`, approving every gate. */
async function driveToCommit(call: Awaited<ReturnType<typeof connect>>["call"]) {
  await call("workflow_advance", { to: "implement" });
  await call("workflow_advance", { to: "qa" });
  await call("qa_report", { passed: true });
  await call("workflow_advance", { to: "review" });
  await call("review_report", { verdict: "approve", findings: FINDINGS });
  await call("workflow_advance", { to: "preview" });
  await call("preview_start");
  await call("workflow_advance", { to: "approval" });
  await call("workflow_advance", { to: "commit" });
}

describe("files a change touched (FR-MCP-064)", () => {
  it("TC-MCP-112: records edits the hook reports and files made since the start, not files dirty before it", async () => {
    const root = makeProject();
    write(root, "a.ts");
    const { call } = await connect(root);
    await call("workflow_begin", { changeType: "feature", spec: SPEC });
    await hook(root, "mcp__luseen__workflow_status");
    write(root, "b.ts");
    await hook(root, "Edit", { file_path: path.join(root, "b.ts") });
    write(root, "c.ts");
    await call("workflow_status");
    const state = saved(root, "branch-main");
    expect(state.filesAtStart).toEqual(["a.ts"]);
    expect(state.files).toEqual(["b.ts", "c.ts"]);
  });

  it("TC-MCP-113: ignores edits outside the project, of luseen's state, from unlinked sessions, and bad input", async () => {
    const root = makeProject();
    const { call } = await connect(root);
    await call("workflow_begin", { changeType: "feature", spec: SPEC });
    await hook(root, "mcp__luseen__workflow_status");
    await hook(root, "Write", { file_path: path.join(root, "../outside.ts") });
    await hook(root, "Edit", { file_path: path.join(root, ".luseen/workflow/x.json") });
    await hook(root, "Edit", { file_path: path.join(root, "b.ts") }, "99999999-2222-3333-4444-555555555555");
    await runSessionLink(Readable.from(["not json"]), {});
    expect(saved(root, "branch-main").files).toEqual([]);
    await hook(root, "NotebookEdit", { notebook_path: "n.ipynb" });
    expect(saved(root, "branch-main").files).toEqual(["n.ipynb"]);
  });
});

describe("uncommitted work in workflow_status (FR-MCP-065, FR-MCP-066)", () => {
  it("TC-MCP-115: reports each change's uncommitted files and those of no change", async () => {
    const root = makeProject(7);
    // Already uncommitted before any change starts, so it belongs to no change.
    write(root, "z.ts");
    const { call } = await connect(root, ["yes", "approve", "approve"]);
    await call("workflow_begin", { changeType: "feature", spec: SPEC });
    write(root, "x.ts");
    await call("workflow_status");
    await call("workflow_begin", { changeType: "feature", spec: SPEC, taskId: 7 });
    write(root, "a.ts");
    write(root, "b.ts");
    await driveToCommit(call);
    const status = await call("workflow_status");
    const uncommitted = status["uncommitted"] as Record<string, unknown>;
    expect(
      (uncommitted["changes"] as { name: string; files: string[]; state: string }[]).map((item) => [
        item.name,
        item.files,
        item.state,
      ]),
    ).toEqual([
      ["task-7", ["a.ts", "b.ts"], "approved, not committed"],
      ["branch-main", ["x.ts"], "ended at spec, not committed"],
    ]);
    expect(uncommitted["unattributed"]).toEqual(["z.ts"]);
    expect(uncommitted["total"]).toBe(4);
    expect(status["message"]).toContain("task-7 (Add login): approved, not committed, 2 files uncommitted");
    expect(status["message"]).toContain("branch-main (gui): ended at spec, not committed, 1 files uncommitted");
    expect(status["message"]).toContain("1 uncommitted files belong to no change");
  });

  it("TC-MCP-116: outside a Git repository, uncommitted is null and the rest is unchanged", async () => {
    const root = makeTempFolder();
    writeProject(root, {
      [`.luseen/sdd/specs/${SPEC}/spec.md`]: "# gui\n",
      [`.luseen/sdd/specs/${SPEC}/validation.md`]: "# v\n",
      [`.luseen/sdd/specs/${SPEC}/verification.md`]: "# v\n",
    });
    const { call } = await connect(root);
    const status = await call("workflow_status");
    expect(status).toMatchObject({ status: "ok", change: null, uncommitted: null });
  });

  it("TC-MCP-117: a new change on the same name keeps the ended one under ended/", async () => {
    const root = makeProject();
    const { call } = await connect(root, ["yes"]);
    await call("workflow_begin", { changeType: "feature", spec: SPEC });
    write(root, "a.ts");
    await call("workflow_status");
    const first = saved(root, "branch-main");
    expect(await call("workflow_begin", { changeType: "bug", spec: SPEC })).toMatchObject({ isError: false });
    const stamp = first.startedAt.replace(/[-:]/g, "").replace(/\..*$/, "");
    const kept = path.join(workflowFolder(root), "ended", `branch-main-${stamp}.json`);
    expect(JSON.parse(readFileSync(kept, "utf8"))).toMatchObject({ status: "done", files: ["a.ts"] });
    expect(saved(root, "branch-main")).toMatchObject({ status: "open", changeType: "bug", filesAtStart: ["a.ts"] });
    const status = await call("workflow_status");
    expect((status["change"] as { changeType: string }).changeType).toBe("bug");
    const names = (status["uncommitted"] as { changes: { name: string; status: string }[] }).changes.map(
      (item) => item.status,
    );
    expect(names).toEqual(["done"]);
  });

  it("TC-MCP-118: a kept change whose files were committed or reverted is deleted", async () => {
    const root = makeProject();
    write(root, "tracked.ts");
    git(root, "add", "tracked.ts");
    git(root, "-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "-m", "tracked");
    const { call } = await connect(root, ["yes", "yes"]);
    await call("workflow_begin", { changeType: "feature", spec: SPEC });
    write(root, "a.ts");
    await call("workflow_status");
    await call("workflow_begin", { changeType: "bug", spec: SPEC });
    writeFileSync(path.join(root, "tracked.ts"), "changed\n");
    await call("workflow_status");
    await call("workflow_begin", { changeType: "bug", spec: SPEC });
    const ended = path.join(workflowFolder(root), "ended");
    expect(readdirSync(ended)).toHaveLength(2);
    git(root, "add", "a.ts");
    git(root, "-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "-m", "a");
    git(root, "checkout", "--", "tracked.ts");
    const status = await call("workflow_status");
    expect((status["uncommitted"] as { changes: unknown[] }).changes).toEqual([]);
    expect(readdirSync(ended)).toEqual([]);
  });
});

describe("committed work and the commit (FR-MCP-050, FR-MCP-056, FR-MCP-068)", () => {
  it("TC-MCP-119: a change whose own files were committed ends, though other files are uncommitted", async () => {
    const root = makeProject();
    const { call } = await connect(root);
    await call("workflow_begin", { changeType: "feature", spec: SPEC });
    write(root, "a.ts");
    await call("workflow_status");
    git(root, "add", "a.ts");
    git(root, "-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "-m", "a");
    write(root, "z.ts");
    const status = await call("workflow_status");
    expect(status["change"]).toBeNull();
    expect(saved(root, "branch-main")).toMatchObject({ status: "done", isCommitted: true });
  });

  it("TC-MCP-122: the commit question lists the change's own files and counts the others", async () => {
    const root = makeProject();
    write(root, "z.ts");
    const { call, asked } = await connect(root, ["approve", "approve", "no"]);
    await call("workflow_begin", { changeType: "feature", spec: SPEC });
    write(root, "a.ts");
    write(root, "b.ts");
    await driveToCommit(call);
    await call("workflow_advance", { to: "done", summary: "feat: x (FR-GUI-001)" });
    const commit = asked.at(-1)?.message ?? "";
    expect(commit).toContain("2 files:\na.ts\nb.ts\n1 other uncommitted files stay out of this commit.");
    expect(commit).not.toContain("z.ts");
  });

  it("TC-MCP-123: a yes at the commit lists the files to stage and names one another change touched", async () => {
    const root = makeProject();
    const { call } = await connect(root, ["yes", "approve", "approve", "yes"]);
    await call("workflow_begin", { changeType: "feature", spec: SPEC });
    write(root, "s.ts");
    await call("workflow_status");
    await call("workflow_begin", { changeType: "bug", spec: SPEC });
    await hook(root, "mcp__luseen__workflow_status");
    write(root, "a.ts");
    write(root, "s.ts");
    await hook(root, "Edit", { file_path: path.join(root, "s.ts") });
    await driveToCommit(call);
    const done = await call("workflow_advance", { to: "done", summary: "fix: y (FR-GUI-001)" });
    expect(done).toMatchObject({ answer: "yes", files: ["a.ts", "s.ts"] });
    expect(done["sharedFiles"]).toEqual([
      "s.ts also holds work of branch-main: stage only this change's part, or ask the user.",
    ]);
  });
});

describe("starting new work while a change has its own uncommitted files (FR-MCP-067)", () => {
  async function openWithFiles(answers: string[], taskId?: number) {
    const root = makeProject(taskId === undefined ? 0 : taskId);
    // Without a task, it changes no behaviour, since an approved spec saves a change as a task (FR-MCP-069).
    const { call, asked } = await connect(root, taskId === undefined ? answers : ["approve", ...answers]);
    await call("workflow_begin", {
      changeType: taskId === undefined ? "no-behaviour" : "feature",
      spec: SPEC,
      ...(taskId === undefined ? {} : { taskId }),
    });
    if (taskId !== undefined) await call("workflow_advance", { to: "implement" });
    await call("workflow_advance", { to: "qa" });
    write(root, "a.ts");
    write(root, "b.ts");
    await call("workflow_status");
    return { root, call, asked, key: taskId === undefined ? "branch-main" : `task-${String(taskId)}` };
  }

  it("TC-MCP-120: commit refuses and names the files; task saves one and starts; yes ends; no keeps it", async () => {
    const commit = await openWithFiles(["commit"]);
    const before = readFileSync(path.join(workflowFolder(commit.root), "branch-main.json"), "utf8");
    const refused = await commit.call("workflow_begin", { changeType: "bug", spec: SPEC, taskId: undefined });
    expect(commit.asked.at(-1)?.message).toBe(
      "Change branch-main is still open (qa, open), with 2 uncommitted files of its own: a.ts, b.ts. What should happen to them?",
    );
    expect(commit.asked.at(-1)?.titles).toEqual([
      "Commit its files first",
      "Save it as a task",
      "End it, leave the files",
      "Keep it",
    ]);
    expect(refused).toMatchObject({ isError: true });
    expect(refused["message"]).toContain("a.ts, b.ts");
    expect(readFileSync(path.join(workflowFolder(commit.root), "branch-main.json"), "utf8")).toBe(before);

    const task = await openWithFiles(["task"]);
    expect(await task.call("workflow_begin", { changeType: "bug", spec: SPEC })).toMatchObject({ isError: false });
    const store = openTaskStore(path.join(task.root, ".luseen"), "read");
    const added = store?.listTasks(false).at(-1);
    store?.close();
    expect(added?.title).toBe("Finish the gui change left open at qa");
    expect(added?.description).toContain("- a.ts\n- b.ts");
    const ended = readdirSync(path.join(workflowFolder(task.root), "ended"));
    const endedState = JSON.parse(
      readFileSync(path.join(workflowFolder(task.root), "ended", ended[0] ?? ""), "utf8"),
    ) as WorkflowState;
    expect(endedState.reason).toBe(`Saved as task #${String(added?.id)} to finish later.`);
    expect(saved(task.root, "branch-main")).toMatchObject({ status: "open", changeType: "bug" });

    const yes = await openWithFiles(["yes"]);
    expect(await yes.call("workflow_begin", { changeType: "bug", spec: SPEC })).toMatchObject({ isError: false });

    const no = await openWithFiles(["no"]);
    const kept = await no.call("workflow_begin", { changeType: "bug", spec: SPEC });
    expect(kept).toMatchObject({ isError: true });
    expect(saved(no.root, "branch-main")).toMatchObject({ status: "open", step: "qa" });
    expect(existsSync(path.join(workflowFolder(no.root), "ended"))).toBe(false);
  });

  it("TC-MCP-121: a change with a task isn't offered to be saved as a task", async () => {
    const { call, asked } = await openWithFiles(["no"], 1);
    await call("workflow_begin", { changeType: "bug", spec: SPEC });
    expect(asked.at(-1)?.titles).toEqual(["Commit its files first", "End it, leave the files", "Keep it"]);
  });
});
