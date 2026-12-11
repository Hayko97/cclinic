/** QA of approved work kept as a task when the task database fails (spec: mcp-server FR-MCP-069 to FR-MCP-071; QA after review run 1). */
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { ElicitRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TaskDatabaseError } from "../../src/core/errors.js";
import type { WorkflowState } from "../../src/core/workflow.js";
import { makeTempFolder, writeProject, isQaStartQuestion, RUN_QA_ANSWER } from "../support/helpers.js";

const failures = vi.hoisted(() => ({ setStatus: false }));

vi.mock("../../src/adapters/storage/task-store.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../src/adapters/storage/task-store.js")>();
  return {
    ...original,
    openTaskStore: (...args: Parameters<typeof original.openTaskStore>) => {
      const store = original.openTaskStore(...args);
      if (store === undefined) return store;
      return {
        ...store,
        setStatus: (...statusArgs: Parameters<typeof store.setStatus>) => {
          if (failures.setStatus) throw new TaskDatabaseError("The task database is locked.");
          return store.setStatus(...statusArgs);
        },
      };
    },
  };
});

const { openTaskStore } = await import("../../src/adapters/storage/task-store.js");
const { createProjectServer } = await import("../../src/cli/mcp-command.js");
const { createReporter } = await import("../../src/cli/reporter.js");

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

const saved = (root: string) =>
  JSON.parse(readFileSync(path.join(root, ".luseen/workflow/branch-main.json"), "utf8")) as WorkflowState;

function tasksOf(root: string) {
  const store = openTaskStore(path.join(root, ".luseen"), "read");
  const tasks = store?.listTasks(true) ?? [];
  store?.close();
  return tasks;
}

const clients: Client[] = [];
const lockers: DatabaseSync[] = [];
beforeEach(() => {
  failures.setStatus = false;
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

describe("QA: a failing task database never undoes an approval (FR-MCP-069)", () => {
  it.each([
    [
      "a folder in its place",
      (file: string) => {
        rmSync(file, { recursive: true, force: true });
        mkdirSync(file);
      },
    ],
    [
      "with no permission to open it (QA run 2)",
      (file: string) => {
        openTaskStore(path.dirname(file), "create")?.close();
        chmodSync(file, 0o000);
      },
    ],
    [
      "damaged",
      (file: string) => {
        writeFileSync(file, "this is not a SQLite database, just some text\n".repeat(50));
      },
    ],
    [
      "locked by another writer",
      (file: string) => {
        const store = openTaskStore(path.dirname(file), "create");
        store?.close();
        const locker = new DatabaseSync(file);
        locker.exec("BEGIN EXCLUSIVE");
        lockers.push(locker);
      },
    ],
  ])(
    "TC-MCP-126: with tasks.db %s, G1's approval is saved and the reply says why no task was saved",
    async (_label, spoil) => {
      const root = makeRepo();
      const call = await connect(root, ["approve"]);
      await call("workflow_begin", { changeType: "feature", spec: SPEC, title: "Dark mode toggle" });
      spoil(path.join(root, ".luseen/tasks.db"));
      const reply = await call("workflow_advance", { to: "implement", summary: "Adds FR-GUI-110" });
      expect(reply["isError"]).toBe(false);
      expect(String(reply["message"])).toContain("The work couldn't be saved as a task");
      const state = saved(root);
      expect(state.step).toBe("implement");
      expect(state.decisions).toEqual([expect.objectContaining({ gate: "G1", answer: "approve" })]);
      expect(state.taskId).toBeNull();
      expect(await call("workflow_status")).toMatchObject({ isError: false, change: { step: "implement" } });
    },
  );

  it("TC-MCP-126: when the added task can't be marked in progress, it's still linked, and G5 adds no second task", async () => {
    const root = makeRepo();
    const call = await connect(root, ["approve", "approve"]);
    await call("workflow_begin", { changeType: "feature", spec: SPEC, title: "Dark mode toggle" });
    failures.setStatus = true;
    const reply = await call("workflow_advance", { to: "implement", summary: "Adds FR-GUI-110" });
    expect(reply["isError"]).toBe(false);
    const [task] = tasksOf(root);
    expect(String(reply["message"])).toContain(
      `Saved as task ${String(task?.id)}, but it couldn't be marked in-progress`,
    );
    expect(saved(root)).toMatchObject({ step: "implement", taskId: task?.id, isTaskAdded: true });
    failures.setStatus = false;
    await call("workflow_advance", { to: "qa" });
    await call("qa_report", { passed: true });
    await call("workflow_advance", { to: "review" });
    await call("review_report", { verdict: "approve", findings: { blocking: 0, shouldFix: 0, nit: 0 } });
    await call("workflow_advance", { to: "preview" });
    await call("preview_start");
    await call("workflow_advance", { to: "approval" });
    await call("workflow_advance", { to: "commit", summary: "Built it." });
    const tasks = tasksOf(root);
    expect(tasks).toHaveLength(1);
    expect(tasks[0]).toMatchObject({ id: task?.id, status: "done" });
  });
});
