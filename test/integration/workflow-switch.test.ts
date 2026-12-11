/** Turning luseen's workflow off and on, for the project and for one task (spec: mcp-server FR-MCP-075 to 081). */
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { ElicitRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openTaskStore } from "../../src/adapters/storage/task-store.js";
import { createWorkflowTools, type WorkflowPorts } from "../../src/application/workflow-tools.js";
import { createProjectServer, runSessionLink } from "../../src/cli/mcp-command.js";
import { createReporter } from "../../src/cli/reporter.js";
import type { WorkflowState } from "../../src/core/workflow.js";
import { makeTempFolder, writeProject, isQaStartQuestion, RUN_QA_ANSWER } from "../support/helpers.js";

const SPEC = "gui";
const SESSION = "11111111-2222-3333-4444-555555555555";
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

/** A committed Git project with one spec and `tasks` tasks; task IDs listed in `off` have the workflow off. */
function makeProject(tasks = 0, off: readonly number[] = []): string {
  const root = makeTempFolder();
  writeProject(root, {
    [`.luseen/sdd/specs/${SPEC}/spec.md`]: "# gui\n\n| FR-GUI-001 | x |\n",
    [`.luseen/sdd/specs/${SPEC}/validation.md`]: "# validation\n",
    [`.luseen/sdd/specs/${SPEC}/verification.md`]: "# verification\n",
    ".luseen/sdd/README.md": "# SDD\n",
    ".gitignore": ".luseen/tasks.db*\n.luseen/settings.json\n",
    "base.ts": "export const base = 1;\n",
  });
  if (tasks > 0) {
    const store = openTaskStore(path.join(root, ".luseen"), "create");
    for (let id = 1; id <= tasks; id += 1)
      store?.addTask({ title: `T${String(id)}`, spec: SPEC, workflow: off.includes(id) ? "off" : "on" });
    store?.close();
  }
  git(root, "init", "-q", "-b", "main");
  git(root, "add", "-A");
  git(root, "-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "-m", "start");
  return root;
}

const settingsFile = (root: string) => path.join(root, ".luseen/settings.json");
const writeSettings = (root: string, text: string) => {
  writeFileSync(settingsFile(root), text);
};
const readSettings = (root: string) => JSON.parse(readFileSync(settingsFile(root), "utf8")) as Record<string, unknown>;

function taskOf(root: string, id: number) {
  const store = openTaskStore(path.join(root, ".luseen"), "read");
  const task = store?.getTask(id);
  store?.close();
  return task;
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

async function connect(root: string, answers: string[] = [], approver: "user" | "pm-agent" = "user") {
  const server = await createProjectServer({ dir: root, approver }, context);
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
  return { call, asked, client };
}

const workflowFolder = (root: string) => path.join(root, ".luseen/workflow");
const saved = (root: string, key: string) =>
  JSON.parse(readFileSync(path.join(workflowFolder(root), `${key}.json`), "utf8")) as WorkflowState;
const folderBytes = (root: string) =>
  existsSync(workflowFolder(root))
    ? readdirSync(workflowFolder(root), { recursive: true })
        .map(String)
        .sort()
        .map((name) => {
          const file = path.join(workflowFolder(root), name);
          try {
            return `${name}:${readFileSync(file, "utf8")}`;
          } catch {
            return name;
          }
        })
        .join("\n")
    : "";

async function hook(root: string, toolName: string, toolInput: unknown = {}) {
  const input = JSON.stringify({
    session_id: SESSION,
    transcript_path: `/home/me/.claude/projects/p/${SESSION}.jsonl`,
    cwd: root,
    hook_event_name: "PostToolUse",
    tool_name: toolName,
    tool_input: toolInput,
  });
  await runSessionLink(Readable.from([input]), {});
}

/** A change at `qa` with one failed QA run behind it, so it has a QA run and the G1 decision. */
async function changeAtQa(call: Awaited<ReturnType<typeof connect>>["call"], taskId?: number) {
  await call("workflow_begin", { changeType: "feature", spec: SPEC, ...(taskId === undefined ? {} : { taskId }) });
  await call("workflow_advance", { to: "implement" });
  await call("workflow_advance", { to: "qa" });
  await call("qa_report", { passed: false });
  await call("workflow_advance", { to: "qa" });
}

describe("the project's workflow switch", () => {
  it("TC-MCP-141: a project with no settings is on, and turning it off writes the file", async () => {
    const root = makeProject();
    const { call, asked } = await connect(root, ["yes"]);
    expect(await call("workflow_status")).toMatchObject({ workflow: "on", isError: false });
    expect(await call("workflow_switch", { enabled: false })).toMatchObject({ workflow: "off", isChanged: true });
    expect(asked[0]?.titles).toEqual(["Turn it off", "Keep it on"]);
    expect(readSettings(root)).toEqual({ workflow: "off" });
  });

  it("TC-MCP-142: switching keeps the file's other keys", async () => {
    const root = makeProject();
    writeSettings(root, JSON.stringify({ other: 1 }));
    const { call } = await connect(root, ["yes"]);
    await call("workflow_switch", { enabled: false });
    expect(readSettings(root)).toEqual({ other: 1, workflow: "off" });
    await call("workflow_switch", { enabled: true });
    expect(readSettings(root)).toEqual({ other: 1, workflow: "on" });
  });

  it.each(["not json", JSON.stringify({ workflow: "maybe" })])(
    "TC-MCP-143: settings holding %s count as on, are named, and refuse a switch",
    async (text) => {
      const root = makeProject();
      writeSettings(root, text);
      const { call } = await connect(root, ["yes"]);
      const status = await call("workflow_status");
      expect(status).toMatchObject({ workflow: "on" });
      expect(String(status["settingsProblem"])).toContain(".luseen/settings.json");
      const switched = await call("workflow_switch", { enabled: false });
      expect(switched).toMatchObject({ isError: true });
      expect(String(switched["message"])).toContain(".luseen/settings.json");
      expect(readFileSync(settingsFile(root), "utf8")).toBe(text);
    },
  );

  it("TC-MCP-144: with the workflow off and no change, status says to work directly", async () => {
    const root = makeProject();
    writeSettings(root, JSON.stringify({ workflow: "off" }));
    const { call } = await connect(root);
    const status = await call("workflow_status");
    expect(status).toMatchObject({ workflow: "off", change: null, isError: false });
    expect(String(status["message"])).toMatch(/no spec, QA, review, preview, approval or commit steps/);
    expect(String(status["message"])).toContain("luseen enable");
    expect(status).not.toHaveProperty("uncommitted");
  });

  it("TC-MCP-145, TC-MCP-148: a paused change keeps its step and counts, and files made meanwhile belong to no change", async () => {
    const root = makeProject(1);
    const { call } = await connect(root, ["approve", "yes"]);
    await changeAtQa(call, 1);
    const before = saved(root, "task-1");
    expect(before.qaRuns).toHaveLength(1);
    await call("workflow_switch", { enabled: false });
    const status = await call("workflow_status");
    expect(String(status["message"])).toContain("Paused");
    expect(status).toMatchObject({ workflow: "off", change: { step: "qa", taskId: 1 } });
    writeFileSync(path.join(root, "b.txt"), "b\n");
    await hook(root, "Write", { file_path: path.join(root, "b.txt") });
    await hook(root, "mcp__luseen__workflow_status");
    await call("workflow_switch", { enabled: true });
    const after = await call("workflow_status");
    expect(after).toMatchObject({ workflow: "on", change: { step: "qa" } });
    await call("tasks_list");
    const state = saved(root, "task-1");
    expect(state.qaRuns).toHaveLength(1);
    expect(state.decisions).toEqual(before.decisions);
    expect(state.files).not.toContain("b.txt");
    const uncommitted = (await call("workflow_status"))["uncommitted"] as { unattributed: string[] };
    expect(uncommitted.unattributed).toContain("b.txt");
  });

  it("TC-MCP-146: with the workflow off, every gate tool is refused and changes nothing", async () => {
    const root = makeProject(1);
    const { call } = await connect(root, ["approve"]);
    await call("workflow_begin", { changeType: "feature", spec: SPEC, taskId: 1 });
    writeSettings(root, JSON.stringify({ workflow: "off" }));
    const before = folderBytes(root);
    const calls: [string, Record<string, unknown>][] = [
      ["workflow_begin", { changeType: "bug", spec: SPEC }],
      ["workflow_advance", { to: "implement" }],
      ["workflow_skip", { step: "qa", reason: "r" }],
      ["workflow_reset", { reason: "r" }],
      ["workflow_resume", {}],
      ["qa_handoff", {}],
      ["qa_report", { passed: true }],
      ["review_report", { verdict: "approve", findings: { blocking: 0, shouldFix: 0, nit: 0 } }],
      ["preview_start", {}],
    ];
    for (const [name, args] of calls) {
      const reply = await call(name, args);
      expect(reply, name).toMatchObject({ isError: true });
      expect(String(reply["message"]), name).toMatch(/workflow is off.*luseen enable/s);
    }
    expect(folderBytes(root)).toBe(before);
  });

  it("TC-MCP-147: with the workflow off, task and planning tools and resources still work", async () => {
    const root = makeProject(1);
    writeSettings(root, JSON.stringify({ workflow: "off" }));
    const { call, client } = await connect(root);
    expect(await call("tasks_list")).toMatchObject({ status: "success", isError: false });
    expect(await call("task_get", { id: 1 })).toMatchObject({ task: { id: 1 } });
    expect(await call("task_start", { id: 1 })).toMatchObject({ task: { status: "in-progress" } });
    expect(await call("task_add", { title: "New" })).toMatchObject({ task: { title: "New" } });
    expect(await call("auto_status")).toMatchObject({ isError: false });
    const roadmap = await client.readResource({ uri: "luseen://roadmap" });
    expect(JSON.stringify(roadmap.contents)).toContain("T1");
  });
});

describe("a task's workflow switch", () => {
  it("TC-MCP-149: task_start says the workflow is off, and workflow_begin refuses the task", async () => {
    const root = makeProject(5, [5]);
    const { call } = await connect(root);
    const started = await call("task_start", { id: 5 });
    expect(started).toMatchObject({ task: { status: "in-progress", workflow: "off" } });
    expect(String(started["message"])).toMatch(/workflow is off for task 5.*task_done/);
    const begun = await call("workflow_begin", { changeType: "feature", spec: SPEC, taskId: 5 });
    expect(begun).toMatchObject({ isError: true });
    expect(String(begun["message"])).toContain("task_done");
    expect(existsSync(path.join(workflowFolder(root), "task-5.json"))).toBe(false);
  });

  it("TC-MCP-150: the task tools return each task's workflow", async () => {
    const root = makeProject(2, [2]);
    const { call } = await connect(root);
    const listed = (await call("tasks_list"))["tasks"] as { id: number; workflow: string }[];
    expect(listed.map((task) => [task.id, task.workflow])).toEqual([
      [1, "on"],
      [2, "off"],
    ]);
    expect(await call("task_get", { id: 2 })).toMatchObject({ task: { workflow: "off" } });
    expect(await call("task_next")).toMatchObject({ task: { id: 1, workflow: "on" } });
  });

  it("TC-MCP-151: task_done marks a task with the workflow off done", async () => {
    const root = makeProject(5, [5]);
    const { call } = await connect(root);
    await call("task_start", { id: 5 });
    expect(await call("task_done", { id: 5 })).toMatchObject({ task: { status: "done" }, isError: false });
    expect(taskOf(root, 5)?.status).toBe("done");
  });

  it("TC-MCP-152: task_done refuses a task with the workflow on while the project's is on", async () => {
    const root = makeProject(6);
    const { call } = await connect(root);
    const reply = await call("task_done", { id: 6 });
    expect(reply).toMatchObject({ isError: true });
    expect(String(reply["message"])).toContain("G5");
    expect(taskOf(root, 6)?.status).toBe("open");
  });

  it("TC-MCP-153: with the project's workflow off, task_done marks any task done", async () => {
    const root = makeProject(6);
    writeSettings(root, JSON.stringify({ workflow: "off" }));
    const { call } = await connect(root);
    expect(await call("task_done", { id: 6 })).toMatchObject({ task: { status: "done" } });
  });

  it("TC-MCP-155: turning the project off asks first, and Keep it on changes nothing", async () => {
    const root = makeProject();
    const { call, asked } = await connect(root, ["no", "yes"]);
    expect(await call("workflow_switch", { enabled: false })).toMatchObject({ isError: false });
    expect(asked[0]?.message).toContain("this project");
    expect(existsSync(settingsFile(root))).toBe(false);
    await call("workflow_switch", { enabled: false });
    expect(readSettings(root)).toEqual({ workflow: "off" });
  });

  it("TC-MCP-156: turning the workflow on asks nothing", async () => {
    const root = makeProject();
    writeSettings(root, JSON.stringify({ workflow: "off" }));
    const { call, asked } = await connect(root);
    expect(await call("workflow_switch", { enabled: true })).toMatchObject({ workflow: "on", isChanged: true });
    expect(asked).toHaveLength(0);
    expect(readSettings(root)).toEqual({ workflow: "on" });
  });

  it("TC-MCP-157: a task in the open change can't be turned off", async () => {
    const root = makeProject(5);
    const { call } = await connect(root, ["yes"]);
    await call("workflow_begin", { changeType: "feature", spec: SPEC, taskId: 5 });
    const reply = await call("workflow_switch", { enabled: false, taskId: 5 });
    expect(reply).toMatchObject({ isError: true });
    expect(String(reply["message"])).toContain("task-5");
    expect(taskOf(root, 5)?.workflow).toBe("on");
  });

  it("TC-MCP-157: a task a running automated run holds can't be turned off", async () => {
    const root = makeProject(5);
    writeProject(root, {
      ".luseen/auto/.lock": JSON.stringify({ pid: process.pid, runId: "R1" }),
      ".luseen/auto/R1/run.json": JSON.stringify({ runId: "R1", tasks: [{ taskId: 5, status: "running" }] }),
    });
    const { call } = await connect(root, ["yes"]);
    const reply = await call("workflow_switch", { enabled: false, taskId: 5 });
    expect(reply).toMatchObject({ isError: true });
    expect(String(reply["message"])).toContain("R1");
    expect(taskOf(root, 5)?.workflow).toBe("on");
  });

  it("TC-MCP-159: setting a switch to the state it has succeeds and writes nothing", async () => {
    const root = makeProject(5);
    const { call } = await connect(root);
    const project = await call("workflow_switch", { enabled: true });
    expect(project).toMatchObject({ isChanged: false, isError: false });
    expect(String(project["message"])).toContain("already on");
    expect(existsSync(settingsFile(root))).toBe(false);
    const updatedAt = taskOf(root, 5)?.updatedAt;
    expect(await call("workflow_switch", { enabled: true, taskId: 5 })).toMatchObject({ isChanged: false });
    expect(taskOf(root, 5)?.updatedAt).toBe(updatedAt);
  });
});

/** The tools with the pm-agent approver, which a project server can't start yet, over fake ports. */
function pmAgentTools(tasks: { id: number; workflow: "on" | "off" }[]) {
  const askUser = vi.fn();
  const switchProject = vi.fn();
  const switchTask = vi.fn();
  const setStatus = vi.fn();
  const ports: WorkflowPorts = {
    approverMode: "pm-agent",
    states: {
      list: () => Promise.resolve([]),
      save: () => Promise.resolve(),
      listEnded: () => Promise.resolve([]),
      keepEnded: () => Promise.resolve(),
      removeEnded: () => Promise.resolve(),
    },
    useTasks: (_, run) =>
      run({
        listTasks: () => [],
        getTask: (id) => tasks.find((task) => task.id === id) as never,
        addTask: () => {
          throw new Error("Not used");
        },
        setStatus,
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
    isCardMode: () => Promise.resolve(false),
    readCardResult: () => Promise.resolve(undefined),
    readSettings: () => Promise.resolve({ workflow: "on", values: {}, problem: null }),
    switchProject,
    switchTask,
    now: () => "2026-12-02T09:00:00.000Z",
  };
  const { tools } = createWorkflowTools(ports);
  const run = (name: string, input: unknown) => {
    const tool = tools.find((item) => item.name === name);
    if (tool === undefined) throw new Error(`No ${name}`);
    return tool.run(input);
  };
  return { run, askUser, switchProject, switchTask, setStatus };
}

describe("with the pm-agent approver", () => {
  it("TC-MCP-154: task_done is refused and sets no task done", async () => {
    const tools = pmAgentTools([
      { id: 7, workflow: "off" },
      { id: 8, workflow: "off" },
    ]);
    expect(await tools.run("task_done", { id: 7 })).toMatchObject({ isError: true });
    expect(await tools.run("task_done", { id: 8 })).toMatchObject({ isError: true });
    expect(tools.setStatus).not.toHaveBeenCalled();
  });

  it("TC-MCP-158: turning a switch off is refused, and nothing is written", async () => {
    const tools = pmAgentTools([{ id: 1, workflow: "on" }]);
    expect(await tools.run("workflow_switch", { enabled: false })).toMatchObject({ isError: true });
    expect(await tools.run("workflow_switch", { enabled: false, taskId: 1 })).toMatchObject({ isError: true });
    expect(tools.askUser).not.toHaveBeenCalled();
    expect(tools.switchProject).not.toHaveBeenCalled();
    expect(tools.switchTask).not.toHaveBeenCalled();
  });
});
