/** QA of an added task left open when its change ends without a commit (spec: mcp-server FR-MCP-073; QA after review run 2). */
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { ElicitRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openTaskStore } from "../../src/adapters/storage/task-store.js";
import { createProjectServer } from "../../src/cli/mcp-command.js";
import { createReporter } from "../../src/cli/reporter.js";
import type { WorkflowState } from "../../src/core/workflow.js";
import { makeTempFolder, writeProject, isQaStartQuestion, RUN_QA_ANSWER } from "../support/helpers.js";

const SPEC = "gui";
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

function makeRepo(): string {
  const root = makeTempFolder();
  writeProject(root, {
    [`.luseen/sdd/specs/${SPEC}/spec.md`]: "# gui\n\n| FR-GUI-001 | x |\n",
    [`.luseen/sdd/specs/${SPEC}/validation.md`]: "# validation\n",
    [`.luseen/sdd/specs/${SPEC}/verification.md`]: "# verification\n",
    ".luseen/sdd/README.md": "# SDD\n",
    ".gitignore": ".luseen/tasks.db*\n",
  });
  git(root, "init", "-q", "-b", "main");
  git(root, "add", "-A");
  git(root, "-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "-m", "start");
  return root;
}

const folder = (root: string) => path.join(root, ".luseen/workflow");
const saved = (root: string) =>
  JSON.parse(readFileSync(path.join(folder(root), "branch-main.json"), "utf8")) as WorkflowState;
const endedStates = (root: string) =>
  readdirSync(path.join(folder(root), "ended")).map(
    (file) => JSON.parse(readFileSync(path.join(folder(root), "ended", file), "utf8")) as WorkflowState,
  );

function tasksOf(root: string) {
  const store = openTaskStore(path.join(root, ".luseen"), "read");
  const tasks = store?.listTasks(true) ?? [];
  store?.close();
  return tasks;
}

const clients: Client[] = [];
const lockers: DatabaseSync[] = [];
beforeEach(() => {
  vi.spyOn(process.stdout, "write").mockImplementation(() => true);
});
afterEach(async () => {
  await Promise.all(clients.splice(0).map((client) => client.close()));
  for (const locker of lockers.splice(0)) locker.close();
  vi.restoreAllMocks();
});

async function connect(root: string, answers: string[]) {
  const server = await createProjectServer({ dir: root, approver: "user" }, context);
  const client = new Client({ name: "test", version: "1.0.0" }, { capabilities: { elicitation: {} } });
  client.setRequestHandler(ElicitRequestSchema, (request) => {
    if (isQaStartQuestion(request)) return RUN_QA_ANSWER;
    const next = answers.shift() ?? "cancel";
    return next === "cancel" ? { action: "cancel" } : { action: "accept", content: { answer: next } };
  });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await server.connect(serverSide);
  await client.connect(clientSide);
  clients.push(client);
  return async (tool: string, args: Record<string, unknown> = {}): Promise<Record<string, unknown>> => {
    const result = await client.callTool({ name: tool, arguments: args });
    const text = (result.content as { text: string }[])[0]?.text ?? "";
    try {
      return { ...(JSON.parse(text) as Record<string, unknown>), isError: result.isError === true };
    } catch {
      return { message: text, isError: result.isError === true };
    }
  };
}

type Spoil = (file: string) => void;
const spoilers: readonly [string, Spoil | null][] = [
  ["healthy", null],
  [
    "a folder in its place",
    (file) => {
      rmSync(file, { recursive: true, force: true });
      mkdirSync(file);
    },
  ],
  [
    "with no permission to open it",
    (file) => {
      chmodSync(file, 0o000);
    },
  ],
  [
    "damaged",
    (file) => {
      writeFileSync(file, "this is not a SQLite database, just some text\n".repeat(50));
    },
  ],
  [
    "locked by another writer",
    (file) => {
      const locker = new DatabaseSync(file);
      locker.exec("BEGIN EXCLUSIVE");
      lockers.push(locker);
    },
  ],
];

/** A change past G1 with a task the workflow added; with `ownFile`, it has an uncommitted file of its own. */
async function openWithAddedTask(root: string, answers: string[], ownFile: boolean) {
  const call = await connect(root, ["approve", ...answers]);
  await call("workflow_begin", { changeType: "feature", spec: SPEC, title: "X" });
  await call("workflow_advance", { to: "implement", summary: "S" });
  if (ownFile) writeFileSync(path.join(root, "a.ts"), "export const a = 1;\n");
  await call("workflow_status");
  expect(tasksOf(root)[0]).toMatchObject({ status: "in-progress" });
  return call;
}

describe("QA: FR-MCP-073 on every way a change ends without a commit, with any task database", () => {
  it.each(spoilers)("FR-MCP-051 yes, tasks.db %s: the change ends and the new one starts", async (label, spoil) => {
    const root = makeRepo();
    const call = await openWithAddedTask(root, ["yes"], false);
    spoil?.(path.join(root, ".luseen/tasks.db"));
    const reply = await call("workflow_begin", { changeType: "bug", spec: SPEC });
    expect(reply["isError"]).toBe(false);
    expect(endedStates(root)).toEqual([expect.objectContaining({ status: "done", isCommitted: false })]);
    expect(saved(root)).toMatchObject({ status: "open", changeType: "bug" });
    for (const locker of lockers.splice(0)) locker.close();
    if (label === "with no permission to open it") chmodSync(path.join(root, ".luseen/tasks.db"), 0o644);
    if (spoil === null || label === "locked by another writer" || label === "with no permission to open it")
      expect(tasksOf(root)[0]).toMatchObject({ status: spoil === null ? "open" : "in-progress" });
  });

  it.each(spoilers)("FR-MCP-067 yes, tasks.db %s: the change ends and the new one starts", async (label, spoil) => {
    const root = makeRepo();
    const call = await openWithAddedTask(root, ["yes"], true);
    spoil?.(path.join(root, ".luseen/tasks.db"));
    const reply = await call("workflow_begin", { changeType: "bug", spec: SPEC });
    expect(reply["isError"]).toBe(false);
    expect(endedStates(root)).toEqual([
      expect.objectContaining({
        status: "done",
        isCommitted: false,
        reason: "The user ended it to start another change.",
      }),
    ]);
    expect(saved(root)).toMatchObject({ status: "open", changeType: "bug" });
    for (const locker of lockers.splice(0)) locker.close();
    if (label === "with no permission to open it") chmodSync(path.join(root, ".luseen/tasks.db"), 0o644);
    if (spoil === null || label === "locked by another writer" || label === "with no permission to open it")
      expect(tasksOf(root)[0]).toMatchObject({ status: spoil === null ? "open" : "in-progress" });
  });

  it.each(spoilers)("FR-MCP-043 workflow_resume no, tasks.db %s: the change ends", async (label, spoil) => {
    const root = makeRepo();
    const call = await openWithAddedTask(root, ["no"], false);
    for (let run = 0; run < 3; run += 1) {
      await call("workflow_advance", { to: "qa" });
      await call("qa_report", { passed: false, failures: ["broken"] });
    }
    expect(saved(root).status).toBe("stopped");
    spoil?.(path.join(root, ".luseen/tasks.db"));
    expect(await call("workflow_resume")).toMatchObject({ isError: false });
    expect(saved(root)).toMatchObject({ status: "done", isCommitted: false });
    for (const locker of lockers.splice(0)) locker.close();
    if (label === "with no permission to open it") chmodSync(path.join(root, ".luseen/tasks.db"), 0o644);
    if (spoil === null || label === "locked by another writer" || label === "with no permission to open it")
      expect(tasksOf(root)[0]).toMatchObject({ status: spoil === null ? "open" : "in-progress" });
  });

  it("a task the user already marked done or blocked isn't reopened", async () => {
    const root = makeRepo();
    const call = await openWithAddedTask(root, ["yes"], false);
    const id = tasksOf(root)[0]?.id ?? 0;
    const store = openTaskStore(path.join(root, ".luseen"), "update");
    store?.setStatus(id, "blocked");
    store?.close();
    expect(await call("workflow_begin", { changeType: "bug", spec: SPEC })).toMatchObject({ isError: false });
    expect(tasksOf(root)[0]).toMatchObject({ status: "blocked" });
  });

  it("a task the user removed doesn't fail ending the change", async () => {
    const root = makeRepo();
    const call = await openWithAddedTask(root, ["yes"], false);
    const id = tasksOf(root)[0]?.id ?? 0;
    const store = openTaskStore(path.join(root, ".luseen"), "update");
    store?.removeTask(id);
    store?.close();
    expect(await call("workflow_begin", { changeType: "bug", spec: SPEC })).toMatchObject({ isError: false });
    expect(saved(root)).toMatchObject({ status: "open", changeType: "bug" });
  });
});
