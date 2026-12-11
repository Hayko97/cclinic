/** Approved work kept as a task (spec: mcp-server FR-MCP-010, FR-MCP-069 to FR-MCP-073). */
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync } from "node:fs";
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

function tasksOf(root: string) {
  const store = openTaskStore(path.join(root, ".luseen"), "read");
  const tasks = store?.listTasks(true) ?? [];
  store?.close();
  return tasks;
}

function addTask(root: string, input: { title: string; description?: string; spec?: string; milestone?: boolean }) {
  const store = openTaskStore(path.join(root, ".luseen"), "create");
  if (store === undefined) throw new Error("no store");
  const id =
    input.milestone === true
      ? (store.savePlan({
          roadmap: { title: "R", goal: "G" },
          milestones: [
            {
              title: "M",
              goal: "G",
              tasks: [
                {
                  key: "t",
                  title: input.title,
                  description: input.description ?? "",
                  spec: input.spec ?? null,
                  dependsOn: [],
                },
              ],
            },
          ],
        }).taskIds["t"] ?? 0)
      : store.addTask(input).id;
  store.close();
  return id;
}

const saved = (root: string) =>
  JSON.parse(readFileSync(path.join(root, ".luseen/workflow/branch-main.json"), "utf8")) as WorkflowState;

const clients: Client[] = [];
beforeEach(() => {
  vi.spyOn(process.stdout, "write").mockImplementation(() => true);
});
afterEach(async () => {
  await Promise.all(clients.splice(0).map((client) => client.close()));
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

describe("approved work becomes a task (FR-MCP-069 to FR-MCP-073)", () => {
  it("TC-MCP-126: approving the spec of a change with no task adds one, in progress, linked to the change", async () => {
    const root = makeRepo();
    const call = await connect(root, ["approve"]);
    await call("workflow_begin", { changeType: "feature", spec: SPEC, title: "Dark mode toggle" });
    const reply = await call("workflow_advance", { to: "implement", summary: "Adds FR-GUI-110" });
    const [task] = tasksOf(root);
    expect(task).toMatchObject({
      title: "Dark mode toggle",
      description: "Adds FR-GUI-110",
      spec: SPEC,
      status: "in-progress",
      milestoneId: null,
    });
    expect(String(reply["message"])).toContain(`Saved as task ${String(task?.id)}`);
    expect(await call("workflow_status")).toMatchObject({ change: { taskId: task?.id, isTaskAdded: true } });
  });

  it("TC-MCP-127: with no title and no summary, the task is named after the spec", async () => {
    const root = makeRepo();
    const call = await connect(root, ["approve"]);
    await call("workflow_begin", { changeType: "feature", spec: SPEC });
    await call("workflow_advance", { to: "implement" });
    expect(tasksOf(root)[0]).toMatchObject({
      title: `Change to ${SPEC}`,
      description: "The agent gave no summary.",
    });
  });

  it("TC-MCP-128: approving the implementation marks the added task done", async () => {
    const root = makeRepo();
    const call = await connect(root, ["approve", "approve"]);
    await call("workflow_begin", { changeType: "feature", spec: SPEC, title: "Dark mode toggle" });
    await call("workflow_advance", { to: "implement", summary: "Adds FR-GUI-110" });
    await call("workflow_advance", { to: "qa" });
    await call("qa_report", { passed: true });
    await call("workflow_advance", { to: "review" });
    await call("review_report", { verdict: "approve", findings: { blocking: 0, shouldFix: 0, nit: 0 } });
    await call("workflow_advance", { to: "preview" });
    await call("preview_start");
    await call("workflow_advance", { to: "approval" });
    await call("workflow_advance", { to: "commit", summary: "Built it." });
    expect(tasksOf(root)[0]).toMatchObject({ status: "done" });
  });

  it("TC-MCP-129: refine and review-doc add no task", async () => {
    const root = makeRepo();
    const call = await connect(root, ["refine", "review-doc"]);
    await call("workflow_begin", { changeType: "feature", spec: SPEC, title: "X" });
    await call("workflow_advance", { to: "implement", summary: "S" });
    await call("workflow_advance", { to: "implement", summary: "S" });
    expect(tasksOf(root)).toEqual([]);
  });

  it("TC-MCP-130: a title over 200 characters or of only spaces is refused; a key in it is redacted", async () => {
    const root = makeRepo();
    const call = await connect(root, []);
    expect(await call("workflow_begin", { changeType: "feature", spec: SPEC, title: "x".repeat(201) })).toMatchObject({
      isError: true,
    });
    expect(await call("workflow_begin", { changeType: "feature", spec: SPEC, title: "   " })).toMatchObject({
      isError: true,
    });
    expect(await call("workflow_status")).toMatchObject({ change: null });
    const key = `sk-ant-api03-${"a".repeat(90)}AA`;
    await call("workflow_begin", { changeType: "feature", spec: SPEC, title: `Rotate ${key}` });
    expect(saved(root).title).not.toContain(key);
    expect(saved(root).title).toContain("Rotate");
  });

  it("TC-MCP-131: approving a no-behaviour change with no task adds a done task", async () => {
    const root = makeRepo();
    const call = await connect(root, ["approve"]);
    await call("workflow_begin", { changeType: "no-behaviour", spec: SPEC, title: "Rename a helper" });
    await call("workflow_advance", { to: "qa" });
    await call("qa_report", { passed: true });
    await call("workflow_advance", { to: "review" });
    await call("review_report", { verdict: "approve", findings: { blocking: 0, shouldFix: 0, nit: 0 } });
    await call("workflow_advance", { to: "preview" });
    await call("preview_start");
    await call("workflow_advance", { to: "approval" });
    await call("workflow_advance", { to: "commit", summary: "Renamed it." });
    expect(tasksOf(root)).toEqual([
      expect.objectContaining({
        title: "Rename a helper",
        description: "Renamed it.",
        status: "done",
        milestoneId: null,
      }),
    ]);
  });

  it("TC-MCP-132: approving the spec of a planned task records the approved change and sets its spec", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-11-28T10:00:00Z") });
    const root = makeRepo();
    const id = addTask(root, { title: "List", description: "Build the list", milestone: true });
    const before = tasksOf(root)[0];
    const call = await connect(root, ["approve"]);
    await call("workflow_begin", { changeType: "feature", spec: SPEC, taskId: id });
    await call("workflow_advance", { to: "implement", summary: "Adds FR-GUI-111" });
    vi.useRealTimers();
    const after = tasksOf(root)[0];
    expect(after).toMatchObject({
      description: "Build the list\n\nApproved spec change (2026-11-28): Adds FR-GUI-111",
      spec: SPEC,
      title: before?.title,
      milestoneId: before?.milestoneId,
      status: before?.status,
    });
    expect(tasksOf(root)).toHaveLength(1);
  });

  it("TC-MCP-133: a long summary is cut so the description stays at 4,000 characters, the earlier text whole", async () => {
    const root = makeRepo();
    const earlier = "e".repeat(3990);
    const id = addTask(root, { title: "T", description: earlier });
    const call = await connect(root, ["approve"]);
    await call("workflow_begin", { changeType: "feature", spec: SPEC, taskId: id });
    await call("workflow_advance", { to: "implement", summary: "s".repeat(500) });
    const description = tasksOf(root)[0]?.description ?? "";
    expect(description.startsWith(earlier)).toBe(true);
    expect(description).toHaveLength(4000);
    expect(description.endsWith("…")).toBe(true);
  });

  it("TC-MCP-134: with no summary, a linked task's description and spec don't change", async () => {
    const root = makeRepo();
    const id = addTask(root, { title: "T", description: "D", spec: "auth" });
    const call = await connect(root, ["approve"]);
    await call("workflow_begin", { changeType: "feature", spec: SPEC, taskId: id });
    await call("workflow_advance", { to: "implement" });
    expect(tasksOf(root)[0]).toMatchObject({ description: "D", spec: "auth" });
  });

  it("TC-MCP-136: the change reports that the workflow added its task", async () => {
    const root = makeRepo();
    const call = await connect(root, ["approve"]);
    await call("workflow_begin", { changeType: "feature", spec: SPEC, title: "X" });
    await call("workflow_advance", { to: "implement", summary: "S" });
    expect(await call("workflow_status")).toMatchObject({ change: { isTaskAdded: true, title: "X" } });
  });

  it("TC-MCP-137: a change ended without a commit leaves its added task open", async () => {
    const root = makeRepo();
    const call = await connect(root, ["approve", "no"]);
    await call("workflow_begin", { changeType: "feature", spec: SPEC, title: "X" });
    await call("workflow_advance", { to: "implement", summary: "S" });
    for (let run = 0; run < 3; run += 1) {
      await call("workflow_advance", { to: "qa" });
      await call("qa_report", { passed: false, failures: ["broken"] });
    }
    expect(saved(root).status).toBe("stopped");
    await call("workflow_resume");
    expect(saved(root)).toMatchObject({ status: "done", isCommitted: false });
    expect(tasksOf(root)[0]).toMatchObject({ status: "open" });
  });

  it("TC-MCP-140: a state still at the new fields' defaults leaves them out, so an older luseen can read it", async () => {
    const root = makeRepo();
    const call = await connect(root, []);
    await call("workflow_begin", { changeType: "feature", spec: SPEC });
    const raw = JSON.parse(readFileSync(path.join(root, ".luseen/workflow/branch-main.json"), "utf8")) as object;
    expect(Object.keys(raw)).not.toContain("title");
    expect(Object.keys(raw)).not.toContain("isTaskAdded");
    expect(saved(root)).toMatchObject({ status: "open" });
  });

  it("TC-MCP-137: a task database that can't be opened doesn't fail ending the change", async () => {
    const root = makeRepo();
    const call = await connect(root, ["approve", "no"]);
    await call("workflow_begin", { changeType: "feature", spec: SPEC, title: "X" });
    await call("workflow_advance", { to: "implement", summary: "S" });
    for (let run = 0; run < 3; run += 1) {
      await call("workflow_advance", { to: "qa" });
      await call("qa_report", { passed: false, failures: ["broken"] });
    }
    rmSync(path.join(root, ".luseen/tasks.db"));
    mkdirSync(path.join(root, ".luseen/tasks.db"));
    expect(await call("workflow_resume")).toMatchObject({ isError: false });
    expect(saved(root)).toMatchObject({ status: "done", isCommitted: false });
  });
});
