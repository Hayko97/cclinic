/** The first prompt in Claude Code, through luseen's MCP server before setup (spec: onboarding FR-ONB-016 to FR-ONB-021). */
import { chmodSync, copyFileSync, existsSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { ElicitRequestSchema, ToolListChangedNotificationSchema } from "@modelcontextprotocol/sdk/types.js";
import { afterEach, describe, expect, it } from "vitest";
import { makeTempFolder, writeProject, isQaStartQuestion, RUN_QA_ANSWER } from "../support/helpers.js";

const REPO = fileURLToPath(new URL("../..", import.meta.url));
const BIN = path.join(REPO, "bin/luseen.js");
const VERSION = (JSON.parse(readFileSync(path.join(REPO, "package.json"), "utf8")) as { version: string }).version;
const NOT_SET_UP_TOOLS = ["workflow_status"];
const EMPTY_FOLDER_TOOLS = [
  "brief_propose",
  "plan_begin",
  "plan_propose",
  "plan_resume",
  "plan_status",
  "plan_suggest",
  "workflow_status",
];

const BRIEF = [
  "# Clinic Booking",
  "## What it is",
  "A web app where patients book appointments with a clinic's doctors, and reception staff manage the day.",
  "## Who uses it",
  "- Patients: find a doctor, see free slots, book and cancel.",
  "- Reception staff: see the day's schedule and add walk-ins.",
  "## Main features",
  "### Booking",
  "- A slot can be booked only once.",
  "- Cancel up to 2 hours before.",
  "## Stack",
  "TypeScript, React, Node and PostgreSQL.",
  "## How we write code",
  "Small modules, unit tests for every rule.",
  "## Out of scope for now",
  "Payments and video calls.",
].join("\n\n");

function environment(home = makeTempFolder()): Record<string, string> {
  const bin = makeTempFolder();
  symlinkSync(process.execPath, path.join(bin, "node"));
  copyFileSync(path.join(REPO, "test/fixtures/fake-claude/claude"), path.join(bin, "claude"));
  chmodSync(path.join(bin, "claude"), 0o755);
  return { PATH: bin, HOME: home, XDG_CONFIG_HOME: path.join(home, "c") };
}

const clients: Client[] = [];
afterEach(async () => {
  await Promise.all(clients.splice(0).map((client) => client.close()));
});

async function connect(root: string, answers: string[] = [], home?: string) {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [BIN, "mcp", "-C", root],
    env: environment(home),
    stderr: "pipe",
  });
  const client = new Client({ name: "e2e", version: "1.0.0" }, { capabilities: { elicitation: {} } });
  client.setRequestHandler(ElicitRequestSchema, (request) => {
    if (isQaStartQuestion(request)) return RUN_QA_ANSWER;
    const next = answers.shift() ?? "cancel";
    return next === "cancel" ? { action: "cancel" } : { action: "accept", content: { answer: next } };
  });
  let toolListChanges = 0;
  client.setNotificationHandler(ToolListChangedNotificationSchema, () => {
    toolListChanges += 1;
  });
  await client.connect(transport);
  clients.push(client);
  const call = async (name: string, args: Record<string, unknown> = {}): Promise<Record<string, unknown>> => {
    const result = await client.callTool({ name, arguments: args });
    const text = (result.content as { text: string }[])[0]?.text ?? "";
    return { ...(JSON.parse(text) as Record<string, unknown>), isError: result.isError === true };
  };
  const toolNames = async () => (await client.listTools()).tools.map((tool) => tool.name).sort();
  return { client, call, toolNames, changes: () => toolListChanges };
}

function projectWithCode(): string {
  const root = makeTempFolder();
  writeProject(root, {
    "src/a.ts": "export const a = 1;\n",
    "src/b.ts": "export const b = 2;\n",
    "README.md": "# App\n",
  });
  return root;
}

function setUpDocuments(root: string): void {
  writeProject(root, {
    ".luseen/sdd/README.md": "# SDD documentation\n",
    ".luseen/sdd/specs/booking/spec.md": "# booking\n",
    ".luseen/sdd/specs/booking/validation.md": "# validation\n",
    ".luseen/sdd/specs/booking/verification.md": "# verification\n",
  });
}

describe("luseen mcp before setup (onboarding)", () => {
  it("TC-ONB-024: an empty folder reports setup empty, and says to start a new project with plan_begin", async () => {
    const { call } = await connect(makeTempFolder());
    const status = await call("workflow_status");
    expect(status).toMatchObject({ status: "ok", setup: "empty", change: null });
    expect(String(status["message"])).toContain("plan_begin");
  });

  it("TC-ONB-024, TC-MCP-138: a folder with code reports setup existing, its files and an ask-user card", async () => {
    const root = projectWithCode();
    const { call, toolNames } = await connect(root);
    expect(await toolNames()).toEqual(NOT_SET_UP_TOOLS);
    const status = await call("workflow_status");
    expect(status).toMatchObject({ status: "ask-user", setup: "existing", files: 3 });
    expect(typeof status["estimatedTokens"]).toBe("number");
    const card = status["card"] as { questions: { question: string; options: { label: string }[] }[] };
    expect(card.questions[0]?.question).toContain("reads 3 files");
    expect(card.questions[0]?.options.map((option) => option.label)).toEqual(["Set it up", "Not now"]);
    expect(String(status["message"])).toContain("/luseen:init");
    expect(existsSync(path.join(root, ".luseen"))).toBe(false);
  });

  it("TC-ONB-024: a set-up project reports setup ready", async () => {
    const root = makeTempFolder();
    setUpDocuments(root);
    const { call } = await connect(root);
    expect(await call("workflow_status")).toMatchObject({ status: "ok", setup: "ready", change: null });
  });

  it("TC-ONB-025: Set it up names the pinned setup command; Not now says to work without the lifecycle", async () => {
    const { call } = await connect(projectWithCode());
    const yes = await call("workflow_status", { setupAnswer: "Set it up" });
    expect(String(yes["message"])).toContain(`npx -y luseen@${VERSION} --yes`);
    expect(String(yes["message"])).toContain("call workflow_status again");
    const no = await call("workflow_status", { setupAnswer: "Not now" });
    expect(String(no["message"])).toContain("without luseen's lifecycle");
    expect(String(no["message"])).toContain("don't ask again");
  });

  it("TC-ONB-026: once the folder is set up, every tool is offered and the host is told the list changed", async () => {
    const root = projectWithCode();
    const { call, toolNames, changes } = await connect(root);
    expect(await toolNames()).toEqual(NOT_SET_UP_TOOLS);
    setUpDocuments(root);
    expect(await call("workflow_status")).toMatchObject({ setup: "ready" });
    await expect.poll(changes).toBeGreaterThan(0);
    const names = await toolNames();
    expect(names).toEqual(
      expect.arrayContaining(["workflow_begin", "workflow_advance", "task_add", "qa_report", "plan_propose"]),
    );
    expect(names).not.toContain("brief_propose");
  });

  it("TC-ONB-027, TC-ONB-021, TC-PLAN-110: an empty folder starts a new project from Claude Code, and its brief writes README.md", async () => {
    const root = makeTempFolder();
    const { call, toolNames } = await connect(root, ["approve"]);
    expect(await toolNames()).toEqual(EMPTY_FOLDER_TOOLS);
    const begun = await call("plan_begin", { target: { kind: "new-project" }, request: "A clinic booking app" });
    expect(begun).toMatchObject({ status: "ok" });
    expect(String(begun["context"])).toContain("Interview the user first");
    expect(String(begun["context"])).toContain("AskUserQuestion");
    const planId = String(begun["planId"]);
    const approved = await call("brief_propose", { planId, markdown: BRIEF, hasScreens: false });
    expect(approved).toMatchObject({ status: "approved" });
    expect(String(approved["message"])).toContain(`npx -y luseen@${VERSION} --yes --no-design --no-environment`);
    expect(readFileSync(path.join(root, "README.md"), "utf8")).toContain("# Clinic Booking");
    const session = JSON.parse(readFileSync(path.join(root, `.luseen/plans/${planId}/session.json`), "utf8")) as {
      project: { phase: string };
    };
    expect(session.project.phase).toBe("specs");
  });

  it("TC-ONB-028: after the specs, the roadmap is asked for and saved at once, and the setup is done", async () => {
    const root = makeTempFolder();
    const { call } = await connect(root, ["approve"]);
    const planId = String((await call("plan_begin", { target: { kind: "new-project" }, request: "Clinic" }))["planId"]);
    await call("brief_propose", { planId, markdown: BRIEF, hasScreens: false });
    setUpDocuments(root);
    const status = await call("workflow_status");
    expect(String(status["projectSetup"])).toContain("The specs are written");
    const resumed = await call("plan_resume", { planId });
    expect(String(resumed["nextStep"])).toContain("plan_propose");
    const saved = await call("plan_propose", {
      planId,
      proposal: {
        roadmap: { title: "First release", goal: "Book appointments" },
        milestones: [
          {
            title: "Foundation",
            goal: "A runnable shell",
            tasks: [
              {
                key: "shell",
                title: "App shell",
                description: "Scaffold, lint and tests.",
                spec: "booking",
                dependsOn: [],
              },
            ],
          },
        ],
        openQuestions: [],
      },
    });
    expect(saved).toMatchObject({ status: "saved" });
    expect(String(saved["message"])).toContain("The project is set up");
    const session = JSON.parse(readFileSync(path.join(root, `.luseen/plans/${planId}/session.json`), "utf8")) as {
      status: string;
      project: { phase: string };
    };
    expect(session).toMatchObject({ status: "approved", project: { phase: "done" } });
  });

  it("TC-ONB-029: an empty folder refuses plan_begin for a roadmap, has no task_add, and writes nothing", async () => {
    const root = makeTempFolder();
    const { client, call } = await connect(root);
    expect(await call("plan_begin", { target: { kind: "new-roadmap" }, request: "A roadmap" })).toMatchObject({
      isError: true,
    });
    const result = await client.callTool({ name: "task_add", arguments: { title: "x" } });
    expect(result.isError).toBe(true);
    expect(existsSync(path.join(root, ".luseen"))).toBe(false);
  });

  it("TC-ONB-029: a folder with code can't start a new project, and offers no task tools", async () => {
    const root = projectWithCode();
    const { client, toolNames } = await connect(root);
    expect(await toolNames()).not.toContain("plan_begin");
    const result = await client.callTool({ name: "task_add", arguments: { title: "x" } });
    expect(result.isError).toBe(true);
    expect(existsSync(path.join(root, ".luseen"))).toBe(false);
  });
});

describe("a new project's setup that stopped (QA run 1, DEF-1)", () => {
  it("TC-ONB-034: a restarted server points to the open setup, resumes it, and refuses a second one", async () => {
    const root = makeTempFolder();
    const first = await connect(root, ["approve"]);
    const planId = String(
      (await first.call("plan_begin", { target: { kind: "new-project" }, request: "Clinic" }))["planId"],
    );
    await first.call("brief_propose", { planId, markdown: BRIEF, hasScreens: false });
    await first.client.close();

    const next = await connect(root);
    expect(await next.toolNames()).toEqual(EMPTY_FOLDER_TOOLS);
    const status = await next.call("workflow_status");
    expect(status).toMatchObject({ status: "ok", setup: "new-project", planId });
    expect(String(status["message"])).toContain("plan_resume");
    expect(String(status["message"])).toContain(`npx -y luseen@${VERSION} --yes --no-design --no-environment`);
    const resumed = await next.call("plan_resume", { planId });
    expect(String(resumed["nextStep"])).toContain("--no-design --no-environment");
    const again = await next.call("plan_begin", { target: { kind: "new-project" }, request: "Again" });
    expect(again).toMatchObject({ isError: true });
    expect(String(again["message"])).toContain(`planning session ${planId}`);
    expect(String(again["message"])).toContain("plan_resume");
  });
});

describe("the code review's findings (review run 1)", () => {
  it("TC-ONB-035: the home folder isn't scanned or set up, and offers no planning tools", async () => {
    const home = makeTempFolder();
    writeProject(home, { "notes.md": "# Notes\n" });
    const { call, toolNames } = await connect(home, [], home);
    expect(await toolNames()).toEqual(NOT_SET_UP_TOOLS);
    const status = await call("workflow_status");
    expect(status).toMatchObject({ status: "ok", setup: "none", isError: false });
    expect(String(status["message"])).toContain("without luseen's lifecycle");
    // QA: an answer to a card it never showed still sets nothing up here.
    expect(await call("workflow_status", { setupAnswer: "Set it up" })).toMatchObject({ setup: "none" });
    expect(existsSync(path.join(home, ".luseen"))).toBe(false);
  });

  it("TC-ONB-025: an answer to the card isn't estimated again", async () => {
    const { call } = await connect(projectWithCode());
    expect(await call("workflow_status", { setupAnswer: "Not now" })).toMatchObject({
      setup: "existing",
      isError: false,
    });
  });

  it("TC-ONB-036: a status call during the design step never skips it; designDone ends it", async () => {
    const root = makeTempFolder();
    const { call } = await connect(root, ["approve"]);
    const planId = String((await call("plan_begin", { target: { kind: "new-project" }, request: "Clinic" }))["planId"]);
    await call("brief_propose", { planId, markdown: BRIEF, hasScreens: true });
    setUpDocuments(root);
    await call("workflow_status");
    await call("plan_resume", { planId });
    const saved = await call("plan_propose", {
      planId,
      proposal: {
        roadmap: { title: "First release", goal: "Book appointments" },
        milestones: [
          {
            title: "Foundation",
            goal: "A runnable shell",
            tasks: [{ key: "shell", title: "App shell", description: "Scaffold.", spec: "booking", dependsOn: [] }],
          },
        ],
        openQuestions: [],
      },
    });
    expect(String(saved["message"])).toContain(`luseen@${VERSION} design --yes`);
    for (let call_ = 0; call_ < 2; call_ += 1)
      expect(String((await call("workflow_status"))["projectSetup"])).toContain("designDone: true");
    const sessionFile = path.join(root, `.luseen/plans/${planId}/session.json`);
    const phase = () => (JSON.parse(readFileSync(sessionFile, "utf8")) as { project: { phase: string } }).project.phase;
    expect(phase()).toBe("design");
    const done = await call("plan_resume", { planId, designDone: true });
    expect(String(done["nextStep"])).toContain("The project is set up");
    expect(phase()).toBe("done");
  });
});

describe("a setup run elsewhere (review run 3, task #77)", () => {
  it("TC-ONB-037: status calls describe the setup without moving it, and leave a setup the terminal holds alone", async () => {
    const root = makeTempFolder();
    const { call } = await connect(root, ["approve"]);
    const planId = String((await call("plan_begin", { target: { kind: "new-project" }, request: "Clinic" }))["planId"]);
    await call("brief_propose", { planId, markdown: BRIEF, hasScreens: false });
    setUpDocuments(root);
    const sessionFile = path.join(root, `.luseen/plans/${planId}/session.json`);
    const session = () =>
      JSON.parse(readFileSync(sessionFile, "utf8")) as { project: { phase: string; isRoadmapAsked: boolean } };
    for (let call_ = 0; call_ < 2; call_ += 1) await call("workflow_status");
    expect(session().project).toMatchObject({ phase: "specs", isRoadmapAsked: false });

    const held = JSON.parse(readFileSync(sessionFile, "utf8")) as Record<string, unknown>;
    writeFileSync(sessionFile, JSON.stringify({ ...held, holder: { place: "terminal", pid: process.pid } }));
    const status = await call("workflow_status");
    expect(String(status["projectSetup"])).toContain("running in a terminal");
    expect(session().project).toMatchObject({ phase: "specs", isRoadmapAsked: false });
    expect(await call("plan_resume", { planId })).toMatchObject({ isError: true });
  });

  it("TC-ONB-039: a setup another live Claude Code conversation holds is left to it", async () => {
    const root = makeTempFolder();
    const first = await connect(root, ["approve"]);
    const planId = String(
      (await first.call("plan_begin", { target: { kind: "new-project" }, request: "Clinic" }))["planId"],
    );
    await first.call("brief_propose", { planId, markdown: BRIEF, hasScreens: false });
    setUpDocuments(root);
    const sessionFile = path.join(root, `.luseen/plans/${planId}/session.json`);
    const held = JSON.parse(readFileSync(sessionFile, "utf8")) as Record<string, unknown>;
    writeFileSync(sessionFile, JSON.stringify({ ...held, holder: { place: "claude-code", pid: process.pid } }));
    const before = readFileSync(sessionFile, "utf8");
    const second = await connect(root);
    const status = await second.call("workflow_status");
    expect(String(status["projectSetup"])).toContain("running in another Claude Code conversation");
    expect(String(status["projectSetup"])).not.toContain("Call plan_resume");
    expect(readFileSync(sessionFile, "utf8")).toBe(before);
  });

  it("TC-ONB-039: before the specs exist, a setup held elsewhere isn't sent to plan_resume either", async () => {
    const root = makeTempFolder();
    const first = await connect(root, ["approve"]);
    const planId = String(
      (await first.call("plan_begin", { target: { kind: "new-project" }, request: "Clinic" }))["planId"],
    );
    await first.call("brief_propose", { planId, markdown: BRIEF, hasScreens: false });
    const sessionFile = path.join(root, `.luseen/plans/${planId}/session.json`);
    const held = JSON.parse(readFileSync(sessionFile, "utf8")) as Record<string, unknown>;
    writeFileSync(sessionFile, JSON.stringify({ ...held, holder: { place: "terminal", pid: process.pid } }));
    const second = await connect(root);
    const status = await second.call("workflow_status");
    expect(status).toMatchObject({ setup: "new-project", planId });
    expect(String(status["message"])).toContain("running in a terminal");
    expect(String(status["message"])).not.toContain("Call plan_resume");
  });
});
