/** QA edge cases for the workflow switch (spec: mcp-server FR-MCP-075 to FR-MCP-081, cli-commands FR-CLI-041). */
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import { DatabaseSync } from "node:sqlite";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { ElicitRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openTaskStore } from "../../src/adapters/storage/task-store.js";
import { createProjectServer, runSessionLink } from "../../src/cli/mcp-command.js";
import { createReporter } from "../../src/cli/reporter.js";
import { switchTask } from "../../src/cli/tasks-command.js";
import { switchProject } from "../../src/cli/workflow-switch-command.js";
import { SettingsFileError } from "../../src/core/errors.js";
import type { WorkflowState } from "../../src/core/workflow.js";
import { makeTempFolder, writeProject, isQaStartQuestion, RUN_QA_ANSWER } from "../support/helpers.js";

const SPEC = "gui";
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

function makeProject(tasks = 0, extra: Record<string, string> = {}): string {
  const root = makeTempFolder();
  writeProject(root, {
    [`.luseen/sdd/specs/${SPEC}/spec.md`]: "# gui\n\n| FR-GUI-001 | x |\n",
    [`.luseen/sdd/specs/${SPEC}/validation.md`]: "# validation\n",
    [`.luseen/sdd/specs/${SPEC}/verification.md`]: "# verification\n",
    ".luseen/sdd/README.md": "# SDD\n",
    ".gitignore": ".luseen/tasks.db*\n.luseen/settings.json\n",
    "base.ts": "export const base = 1;\n",
    ...extra,
  });
  if (tasks > 0) {
    const store = openTaskStore(path.join(root, ".luseen"), "create");
    for (let id = 1; id <= tasks; id += 1) store?.addTask({ title: `T${String(id)}`, spec: SPEC });
    store?.close();
  }
  git(root, "init", "-q", "-b", "main");
  git(root, "add", "-A");
  git(root, "-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "-m", "start");
  return root;
}

const settingsFile = (root: string) => path.join(root, ".luseen/settings.json");
const workflowFolder = (root: string) => path.join(root, ".luseen/workflow");
const saved = (root: string, key: string) =>
  JSON.parse(readFileSync(path.join(workflowFolder(root), `${key}.json`), "utf8")) as WorkflowState;
const folderBytes = (root: string) =>
  existsSync(workflowFolder(root))
    ? readdirSync(workflowFolder(root), { recursive: true })
        .map(String)
        .sort()
        .map((name) => {
          try {
            return `${name}:${readFileSync(path.join(workflowFolder(root), name), "utf8")}`;
          } catch {
            return name;
          }
        })
        .join("\n")
    : "";

const clients: Client[] = [];
beforeEach(() => {
  vi.spyOn(process.stdout, "write").mockImplementation(() => true);
});
afterEach(async () => {
  await Promise.all(clients.splice(0).map((client) => client.close()));
  vi.restoreAllMocks();
});

async function connect(root: string, answers: string[] = [], options: { name?: string; elicitation?: boolean } = {}) {
  const server = await createProjectServer({ dir: root, approver: "user" }, context);
  const client = new Client(
    { name: options.name ?? "test", version: "2.1.332" },
    { capabilities: options.elicitation === false ? {} : { elicitation: {} } },
  );
  const asked: string[] = [];
  if (options.elicitation !== false)
    client.setRequestHandler(ElicitRequestSchema, (request) => {
      if (isQaStartQuestion(request)) return RUN_QA_ANSWER;
      asked.push(request.params.message);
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
    if (!text.startsWith("{")) return { message: text, isError: true, isProtocolError: true };
    return { ...(JSON.parse(text) as Record<string, unknown>), isError: result.isError === true };
  };
  return { call, asked };
}

describe("QA: the project's switch", () => {
  it("TC-MCP-155, TC-GUI-199: with a host that can't ask, turning the project off is refused naming luseen disable, and no GUI", async () => {
    const root = makeProject();
    const { call } = await connect(root, [], { elicitation: false });
    const reply = await call("workflow_switch", { enabled: false });
    expect(reply).toMatchObject({ isError: true });
    expect(String(reply["message"])).toContain("luseen disable");
    expect(String(reply["message"])).toContain("luseen tasks disable <id>");
    expect(String(reply["message"])).not.toMatch(/GUI|Workflow switch/);
    expect(existsSync(settingsFile(root))).toBe(false);
  });

  it("TC-MCP-155: with a change open in card mode, turning the project off asks on a card naming the project, and writes nothing yet", async () => {
    const root = makeProject(0, { ".claude/settings.json": JSON.stringify({ hooks: { PostToolUse: [CARD_HOOK] } }) });
    const { call, asked } = await connect(root, [], { name: "claude-code" });
    await call("workflow_begin", { changeType: "no-behaviour", spec: SPEC });
    const reply = await call("workflow_switch", { enabled: false });
    expect(asked).toEqual([]);
    expect(JSON.stringify(reply)).toContain("this project");
    expect(JSON.stringify(reply)).toMatch(/Turn it off/);
    expect(JSON.stringify(reply)).toMatch(/Keep it on/);
    expect(existsSync(settingsFile(root))).toBe(false);
  });

  it("TC-MCP-147: plan_status works while the workflow is off", async () => {
    const root = makeProject(1, { ".luseen/settings.json": JSON.stringify({ workflow: "off" }) });
    const { call } = await connect(root);
    const status = await call("plan_status", { planId: "none" });
    expect(String(status["message"])).not.toContain("workflow is off");
  });

  it("FR-MCP-078: running disable again while off adds no file made meanwhile to the open change", async () => {
    const root = makeProject();
    const { call } = await connect(root, ["yes"]);
    await call("workflow_begin", { changeType: "no-behaviour", spec: SPEC });
    const key = (saved(root, "branch-main") as { key: string }).key;
    await switchProject(root, "off", { environment: process.env });
    writeFileSync(path.join(root, "made-while-off.txt"), "x\n");
    await switchProject(root, "off", { environment: process.env });
    await switchProject(root, "on", { environment: process.env });
    expect(saved(root, key).files).not.toContain("made-while-off.txt");
  });

  it("FR-MCP-075: turning the project off with invalid settings and a change open is refused and stays on", async () => {
    const root = makeProject();
    const { call } = await connect(root, ["yes"]);
    await call("workflow_begin", { changeType: "no-behaviour", spec: SPEC });
    writeFileSync(settingsFile(root), "not json");
    await expect(switchProject(root, "off", { environment: process.env })).rejects.toThrow(".luseen/settings.json");
    expect(readFileSync(settingsFile(root), "utf8")).toBe("not json");
    const status = await call("workflow_status");
    expect(status).toMatchObject({ workflow: "on", isError: false });
    expect(status["change"]).not.toBeNull();
  });

  it.each(["[]", "null", '"off"', "{}"])("FR-MCP-075: settings holding %s count as on", async (text) => {
    const root = makeProject(0, { ".luseen/settings.json": text });
    const { call } = await connect(root);
    expect(await call("workflow_status")).toMatchObject({ workflow: "on" });
  });

  it("FR-MCP-081: turning a task in the open change off is refused without asking the user first", async () => {
    const root = makeProject(5);
    const { call, asked } = await connect(root, ["yes"]);
    await call("workflow_begin", { changeType: "feature", spec: SPEC, taskId: 5 });
    const before = folderBytes(root);
    const reply = await call("workflow_switch", { enabled: false, taskId: 5 });
    expect(reply).toMatchObject({ isError: true });
    expect.soft(folderBytes(root)).toBe(before);
    expect.soft(asked).toEqual([]);
  });

  it("FR-MCP-081: setting the project off when it's already off succeeds and asks nothing", async () => {
    const root = makeProject(0, { ".luseen/settings.json": JSON.stringify({ workflow: "off" }) });
    const { call, asked } = await connect(root, ["yes"]);
    const reply = await call("workflow_switch", { enabled: false });
    expect(reply).toMatchObject({ isError: false, isChanged: false });
    expect(asked).toEqual([]);
  });

  it("FR-MCP-080: with the project off, task_done refuses a task linked to the paused change", async () => {
    const root = makeProject(3);
    const { call } = await connect(root, ["approve", "yes"]);
    await call("workflow_begin", { changeType: "feature", spec: SPEC, taskId: 3 });
    await call("workflow_switch", { enabled: false });
    const done = await call("task_done", { id: 3 });
    expect(done).toMatchObject({ isError: true });
    expect(done).not.toHaveProperty("isProtocolError");
    const store = openTaskStore(path.join(root, ".luseen"), "read");
    expect(store?.getTask(3)?.status).not.toBe("done");
    store?.close();
  });
});

describe("QA: the v2 database upgrade", () => {
  it("FR-TASK-031: a version 2 database written to gains the origin, workflow and QA columns at version 5", () => {
    const root = makeTempFolder();
    const tool = path.join(root, ".luseen");
    writeProject(root, { ".luseen/sdd/README.md": "# SDD\n" });
    const store = openTaskStore(tool, "create");
    store?.addTask({ title: "A" });
    store?.close();
    const file = path.join(tool, "tasks.db");
    const database = new DatabaseSync(file);
    database.exec(`
      CREATE TABLE t2 AS SELECT id, milestone_id, title, description, spec, status, created_at, updated_at FROM tasks;
      DROP TABLE tasks;
      ALTER TABLE t2 RENAME TO tasks;
      PRAGMA user_version = 2;
    `);
    database.close();
    const updated = openTaskStore(tool, "update");
    expect(updated?.getTask(1)).toMatchObject({ workflow: "on", role: "developer", addedBy: "user" });
    expect(updated?.setWorkflow(1, "off").workflow).toBe("off");
    updated?.close();
    const check = new DatabaseSync(file);
    expect(check.prepare("PRAGMA user_version").get()).toEqual({ user_version: 5 });
    check.close();
  });
});

describe("QA: asking on a card after the pre-checks (FR-MCP-081)", () => {
  const SESSION = "11111111-2222-3333-4444-555555555555";
  const CARD_ID = "toolu_switch_qa";
  const transcriptOf = (root: string) => path.join(root, "transcript.jsonl");
  const hook = async (root: string, input: Record<string, unknown>) => {
    const full = {
      session_id: SESSION,
      transcript_path: transcriptOf(root),
      cwd: root,
      hook_event_name: "PostToolUse",
    };
    await runSessionLink(Readable.from([JSON.stringify({ ...full, ...input })]), { CLAUDE_PROJECT_DIR: root });
  };
  const answerCard = async (root: string, question: string, label: string) => {
    const entry = {
      type: "user",
      message: { role: "user", content: [{ type: "tool_result", tool_use_id: CARD_ID, content: "answered" }] },
      toolUseResult: { questions: [], answers: { [question]: label } },
    };
    writeFileSync(transcriptOf(root), `${JSON.stringify(entry)}\n`);
    await hook(root, {
      tool_name: "AskUserQuestion",
      tool_use_id: CARD_ID,
      tool_input: { questions: [] },
      tool_response: { questions: [], answers: { [question]: label } },
    });
  };
  const cardQuestion = (reply: Record<string, unknown>) =>
    (reply["card"] as { questions: { question: string }[] } | undefined)?.questions[0]?.question ?? "";

  async function cardProject() {
    const root = makeProject(0, { ".claude/settings.json": JSON.stringify({ hooks: { PostToolUse: [CARD_HOOK] } }) });
    const connection = await connect(root, [], { name: "claude-code" });
    await connection.call("workflow_begin", { changeType: "no-behaviour", spec: SPEC });
    await hook(root, { tool_name: "mcp__luseen__workflow_status" });
    return { root, ...connection };
  }

  it("Turn it off on the card turns the project off and clears the question", async () => {
    const { root, call, asked } = await cardProject();
    const question = cardQuestion(await call("workflow_switch", { enabled: false }));
    expect(question).toContain("this project");
    await answerCard(root, question, "Turn it off");
    expect(await call("workflow_switch", { enabled: false })).toMatchObject({ workflow: "off", isChanged: true });
    expect(asked).toEqual([]);
    expect(JSON.parse(readFileSync(settingsFile(root), "utf8"))).toEqual({ workflow: "off" });
    expect(saved(root, "branch-main").pending).toBeNull();
  });

  it("Keep it on on the card writes nothing and clears the question", async () => {
    const { root, call } = await cardProject();
    const question = cardQuestion(await call("workflow_switch", { enabled: false }));
    await answerCard(root, question, "Keep it on");
    const reply = await call("workflow_switch", { enabled: false });
    expect(String(reply["message"])).toContain("stays on");
    expect(existsSync(settingsFile(root))).toBe(false);
    expect(saved(root, "branch-main").pending).toBeNull();
  });

  it("a task card names the task and Turn it off turns only that task off", async () => {
    const root = makeProject(2, { ".claude/settings.json": JSON.stringify({ hooks: { PostToolUse: [CARD_HOOK] } }) });
    const { call } = await connect(root, [], { name: "claude-code" });
    await call("workflow_begin", { changeType: "feature", spec: SPEC, taskId: 1 });
    await hook(root, { tool_name: "mcp__luseen__workflow_status" });
    const question = cardQuestion(await call("workflow_switch", { enabled: false, taskId: 2 }));
    expect(question).toContain("task 2");
    await answerCard(root, question, "Turn it off");
    expect(await call("workflow_switch", { enabled: false, taskId: 2 })).toMatchObject({ workflow: "off" });
    const store = openTaskStore(path.join(root, ".luseen"), "read");
    expect([store?.getTask(1)?.workflow, store?.getTask(2)?.workflow]).toEqual(["on", "off"]);
    store?.close();
    expect(existsSync(settingsFile(root))).toBe(false);
  });

  it("elicitation still asks for a task with no change open, and Keep it on changes nothing", async () => {
    const root = makeProject(2);
    const { call, asked } = await connect(root, ["no"]);
    const reply = await call("workflow_switch", { enabled: false, taskId: 2 });
    expect(asked).toHaveLength(1);
    expect(asked[0]).toContain("task 2");
    expect(String(reply["message"])).toContain("stays on");
    const store = openTaskStore(path.join(root, ".luseen"), "read");
    expect(store?.getTask(2)?.workflow).toBe("on");
    store?.close();
  });

  it("a missing task is refused without asking", async () => {
    const root = makeProject(1);
    const { call, asked } = await connect(root, ["yes"]);
    expect(await call("workflow_switch", { enabled: false, taskId: 99 })).toMatchObject({ isError: true });
    expect(asked).toEqual([]);
  });

  it("invalid settings are refused without asking, naming the file", async () => {
    const root = makeProject(0, { ".luseen/settings.json": "not json" });
    const { call, asked } = await connect(root, ["yes"]);
    const reply = await call("workflow_switch", { enabled: false });
    expect(reply).toMatchObject({ isError: true });
    expect(String(reply["message"])).toContain(".luseen/settings.json");
    expect(asked).toEqual([]);
  });

  async function taskCardProject() {
    const root = makeProject(3, { ".claude/settings.json": JSON.stringify({ hooks: { PostToolUse: [CARD_HOOK] } }) });
    const connection = await connect(root, [], { name: "claude-code" });
    await connection.call("workflow_begin", { changeType: "feature", spec: SPEC, taskId: 1 });
    await hook(root, { tool_name: "mcp__luseen__workflow_status" });
    return { root, ...connection };
  }
  const workflowOf = (root: string, id: number) => {
    const store = openTaskStore(path.join(root, ".luseen"), "read");
    const workflow = store?.getTask(id)?.workflow;
    store?.close();
    return workflow;
  };

  it("FR-MCP-081 (review run 1): Turn it off for task 2 isn't reused for task 3 or the project", async () => {
    const { root, call } = await taskCardProject();
    await answerCard(root, cardQuestion(await call("workflow_switch", { enabled: false, taskId: 2 })), "Turn it off");
    const forTask3 = await call("workflow_switch", { enabled: false, taskId: 3 });
    expect(forTask3).toMatchObject({ status: "ask-user" });
    expect(cardQuestion(forTask3)).toContain("task 3");
    expect(workflowOf(root, 3)).toBe("on");
    await answerCard(root, cardQuestion(await call("workflow_switch", { enabled: false, taskId: 2 })), "Turn it off");
    const forProject = await call("workflow_switch", { enabled: false });
    expect(forProject).toMatchObject({ status: "ask-user" });
    expect(cardQuestion(forProject)).toContain("this project");
    expect(existsSync(settingsFile(root))).toBe(false);
    expect([workflowOf(root, 2), workflowOf(root, 3)]).toEqual(["on", "on"]);
  });

  it("FR-MCP-081 (review run 1): switching the project off clears a saved switch-off question", async () => {
    const { root, call } = await taskCardProject();
    await call("workflow_switch", { enabled: false, taskId: 2 });
    expect(saved(root, "task-1").pending).toMatchObject({ kind: "switch-off", reason: "task:2" });
    await switchProject(root, "off", { environment: process.env });
    expect(saved(root, "task-1").pending).toBeNull();
  });

  it("FR-MCP-081 (review run 1): asking to turn off a project that's already off clears a saved switch-off question", async () => {
    const { root, call } = await taskCardProject();
    await call("workflow_switch", { enabled: false, taskId: 2 });
    writeFileSync(settingsFile(root), JSON.stringify({ workflow: "off" }));
    expect(await call("workflow_switch", { enabled: false })).toMatchObject({ workflow: "off", isChanged: false });
    expect(saved(root, "task-1").pending).toBeNull();
  });

  it("FR-MCP-075 (review run 1): settings that can't be read name the real cause and leave the change's state as it was", async () => {
    const { root, call } = await taskCardProject();
    const before = readFileSync(path.join(root, ".luseen/workflow/task-1.json"), "utf8");
    rmSync(settingsFile(root), { force: true });
    mkdirSync(settingsFile(root));
    const refused = await switchProject(root, "off", { environment: process.env }).catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(SettingsFileError);
    expect((refused as Error).message).toContain("can't be read (EISDIR)");
    expect(readFileSync(path.join(root, ".luseen/workflow/task-1.json"), "utf8")).toBe(before);
    expect(String((await call("workflow_status"))["settingsProblem"])).toContain("EISDIR");
  });

  it("QA run 3: a task turned off in a terminal while its card waits leaves no question blocking the change", async () => {
    const { root, call } = await taskCardProject();
    await call("workflow_switch", { enabled: false, taskId: 2 });
    await switchTask(root, 2, "off");
    expect(await call("workflow_switch", { enabled: false, taskId: 2 })).toMatchObject({
      workflow: "off",
      isChanged: false,
    });
    const advanced = await call("workflow_advance", { to: "implement" });
    expect(JSON.stringify(advanced)).not.toMatch(/Turn it off/);
    expect(JSON.stringify(cardQuestion(advanced))).not.toMatch(/Turn luseen's workflow off/);
  });

  it("QA run 3 (FR-MCP-078): while off, a card answered for a gate isn't recorded on the change", async () => {
    const { root, call } = await taskCardProject();
    const gate = await call("workflow_advance", { to: "implement" });
    const question = cardQuestion(gate);
    expect(question).not.toBe("");
    await switchProject(root, "off", { environment: process.env });
    const before = readFileSync(path.join(root, ".luseen/workflow/task-1.json"), "utf8");
    await answerCard(root, question, "Approve");
    expect(readFileSync(path.join(root, ".luseen/workflow/task-1.json"), "utf8")).toBe(before);
  });

  it("QA run 3: by elicitation, a yes for task 2 isn't reused for task 3", async () => {
    const root = makeProject(3);
    const { call, asked } = await connect(root, ["yes", "no"]);
    await call("workflow_begin", { changeType: "feature", spec: SPEC, taskId: 1 });
    const before = asked.length;
    expect(await call("workflow_switch", { enabled: false, taskId: 2 })).toMatchObject({ workflow: "off" });
    const third = await call("workflow_switch", { enabled: false, taskId: 3 });
    expect(asked.length - before).toBe(2);
    expect(asked.at(-1)).toContain("task 3");
    expect(String(third["message"])).toContain("stays on");
    expect([workflowOf(root, 2), workflowOf(root, 3)]).toEqual(["off", "on"]);
  });
});

describe.skipIf(process.getuid?.() === 0)("QA run 3: settings the process can't read or write", () => {
  it("EACCES on read: status names the cause, and a switch is refused with nothing written", async () => {
    const root = makeProject(0, { ".luseen/settings.json": JSON.stringify({ workflow: "on" }) });
    chmodSync(settingsFile(root), 0o000);
    try {
      const { call } = await connect(root, ["yes"]);
      const status = await call("workflow_status");
      expect(status).toMatchObject({ workflow: "on" });
      expect(String(status["settingsProblem"])).toContain("can't be read (EACCES)");
      const reply = await call("workflow_switch", { enabled: false });
      expect(reply).toMatchObject({ isError: true });
      expect(String(reply["message"])).toContain("EACCES");
      await expect(switchProject(root, "off", { environment: process.env })).rejects.toThrow("EACCES");
    } finally {
      chmodSync(settingsFile(root), 0o644);
    }
    expect(readFileSync(settingsFile(root), "utf8")).toBe(JSON.stringify({ workflow: "on" }));
  });

  it("EACCES on write: the switch fails, the file stays as it was, and no .tmp file is left", async () => {
    const root = makeProject(0, { ".luseen/settings.json": JSON.stringify({ workflow: "on" }) });
    const folder = path.join(root, ".luseen");
    chmodSync(folder, 0o555);
    try {
      await expect(switchProject(root, "off", { environment: process.env })).rejects.toThrow();
    } finally {
      chmodSync(folder, 0o755);
    }
    expect(readFileSync(settingsFile(root), "utf8")).toBe(JSON.stringify({ workflow: "on" }));
    expect(readdirSync(folder).filter((name) => name.endsWith(".tmp"))).toEqual([]);
  });
});
