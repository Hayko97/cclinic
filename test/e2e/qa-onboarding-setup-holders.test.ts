/** QA for task #77: status calls only describe a new project's setup, and leave one held elsewhere alone (FR-ONB-019). */
import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { ElicitRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { afterEach, describe, expect, it } from "vitest";
import { makeTempFolder, writeProject, isQaStartQuestion, RUN_QA_ANSWER } from "../support/helpers.js";

const REPO = fileURLToPath(new URL("../..", import.meta.url));
const BIN = path.join(REPO, "bin/luseen.js");
const VERSION = (JSON.parse(readFileSync(path.join(REPO, "package.json"), "utf8")) as { version: string }).version;

const BRIEF = [
  "# Clinic Booking",
  "## What it is",
  "A web app where patients book appointments with a clinic's doctors, and reception staff manage the day.",
  "## Who uses it",
  "- Patients: find a doctor, see free slots, book and cancel.",
  "## Main features",
  "### Booking",
  "- A slot can be booked only once.",
  "## Stack",
  "TypeScript, React, Node and PostgreSQL.",
  "## How we write code",
  "Small modules, unit tests for every rule.",
  "## Out of scope for now",
  "Payments.",
].join("\n\n");

const PROPOSAL = {
  roadmap: { title: "First release", goal: "Book appointments" },
  milestones: [
    {
      title: "Foundation",
      goal: "A runnable shell",
      tasks: [{ key: "shell", title: "App shell", description: "Scaffold.", spec: "booking", dependsOn: [] }],
    },
  ],
  openQuestions: [],
};

function environment(): Record<string, string> {
  const home = makeTempFolder();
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

async function connect(root: string, answers: string[] = []) {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [BIN, "mcp", "-C", root],
    env: environment(),
    stderr: "pipe",
  });
  const client = new Client({ name: "qa", version: "1.0.0" }, { capabilities: { elicitation: {} } });
  client.setRequestHandler(ElicitRequestSchema, (request) => {
    if (isQaStartQuestion(request)) return RUN_QA_ANSWER;
    const next = answers.shift() ?? "cancel";
    return next === "cancel" ? { action: "cancel" } : { action: "accept", content: { answer: next } };
  });
  await client.connect(transport);
  clients.push(client);
  return async (name: string, args: Record<string, unknown> = {}): Promise<Record<string, unknown>> => {
    const result = await client.callTool({ name, arguments: args });
    const text = (result.content as { text: string }[])[0]?.text ?? "";
    return { ...(JSON.parse(text) as Record<string, unknown>), isError: result.isError === true };
  };
}

function setUpDocuments(root: string): void {
  writeProject(root, {
    ".luseen/sdd/README.md": "# SDD documentation\n",
    ".luseen/sdd/specs/booking/spec.md": "# booking\n",
    ".luseen/sdd/specs/booking/validation.md": "# validation\n",
    ".luseen/sdd/specs/booking/verification.md": "# verification\n",
  });
}

interface SessionFile {
  status: string;
  holder: { place: string; pid: number } | null;
  project: { phase: string; isRoadmapAsked: boolean };
}

function sessionAt(root: string, planId: string) {
  const file = path.join(root, `.luseen/plans/${planId}/session.json`);
  return {
    read: () => JSON.parse(readFileSync(file, "utf8")) as SessionFile,
    raw: () => readFileSync(file, "utf8"),
    patch: (change: (session: Record<string, unknown>) => Record<string, unknown>) => {
      writeFileSync(file, JSON.stringify(change(JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>)));
    },
  };
}

function deadPid(): number {
  const child = spawnSync(process.execPath, ["-e", ""]);
  return child.pid;
}

async function briefApproved(root: string, hasScreens: boolean) {
  const call = await connect(root, ["approve"]);
  const planId = String((await call("plan_begin", { target: { kind: "new-project" }, request: "Clinic" }))["planId"]);
  const proposed = await call("brief_propose", { planId, markdown: BRIEF, hasScreens });
  expect(proposed.isError).toBe(false);
  return { call, planId, session: sessionAt(root, planId) };
}

describe("QA #77: workflow_status only describes a new project's setup (FR-ONB-019)", () => {
  it("QA-077-1: before the specs exist, repeated status calls give the specs step ending in plan_resume and write nothing", async () => {
    const root = makeTempFolder();
    const { call, planId, session } = await briefApproved(root, false);
    const before = session.raw();
    for (let index = 0; index < 3; index += 1) {
      const status = await call("workflow_status");
      expect(status).toMatchObject({ setup: "new-project", planId });
      expect(JSON.stringify(status)).toContain(`luseen@${VERSION} --yes --no-design --no-environment`);
      expect(JSON.stringify(status)).toContain(`call plan_resume with planId ${planId}`);
    }
    expect(session.raw()).toBe(before);
  });

  it("QA-077-2: in the roadmap phase with the roadmap not yet asked, status calls never mark it asked", async () => {
    const root = makeTempFolder();
    const { call, planId, session } = await briefApproved(root, false);
    setUpDocuments(root);
    session.patch((value) => ({
      ...value,
      project: { ...(value["project"] as object), phase: "roadmap", isRoadmapAsked: false },
    }));
    const before = session.raw();
    for (let index = 0; index < 3; index += 1) {
      const status = await call("workflow_status");
      expect(String(status["projectSetup"])).toContain(`plan_resume with planId ${planId}`);
    }
    expect(session.read().project).toMatchObject({ phase: "roadmap", isRoadmapAsked: false });
    expect(session.raw()).toBe(before);
  });

  for (const place of ["terminal", "gui"] as const) {
    it(`QA-077-3 (${place}): a live ${place} holder, before and after the specs: status says it runs there, changes nothing, and resume/propose are refused`, async () => {
      const root = makeTempFolder();
      const { call, planId, session } = await briefApproved(root, false);
      session.patch((value) => ({ ...value, holder: { place, pid: process.pid } }));
      const expected = place === "terminal" ? "running in a terminal" : "running in an older luseen's GUI";

      // Not set up yet: setup "new-project".
      const early = await call("workflow_status");
      expect(JSON.stringify(early)).toContain(expected);
      expect(session.read().project.phase).toBe("specs");

      setUpDocuments(root);
      const before = session.raw();
      for (let index = 0; index < 3; index += 1) {
        const status = await call("workflow_status");
        expect(String(status["projectSetup"])).toContain(expected);
      }
      expect(session.raw()).toBe(before);
      expect(await call("plan_resume", { planId })).toMatchObject({ isError: true });
      expect(await call("plan_propose", { planId, proposal: PROPOSAL })).toMatchObject({ isError: true });
      expect(session.read()).toMatchObject({
        holder: { place, pid: process.pid },
        project: { phase: "specs", isRoadmapAsked: false },
      });
    });
  }

  it("QA-077-4: a fresh server in a set-up folder with a live terminal holder leaves the setup alone", async () => {
    const root = makeTempFolder();
    const first = await briefApproved(root, false);
    setUpDocuments(root);
    first.session.patch((value) => ({ ...value, holder: { place: "terminal", pid: process.pid } }));
    const before = first.session.raw();
    const call = await connect(root);
    const status = await call("workflow_status");
    expect(status).toMatchObject({ setup: "ready" });
    expect(String(status["projectSetup"])).toContain("running in a terminal");
    expect(first.session.raw()).toBe(before);
  });

  it("QA-077-5: a dead terminal holder lets Claude Code go on with plan_resume", async () => {
    const root = makeTempFolder();
    const { call, planId, session } = await briefApproved(root, false);
    setUpDocuments(root);
    session.patch((value) => ({ ...value, holder: { place: "terminal", pid: deadPid() } }));
    const status = await call("workflow_status");
    expect(String(status["projectSetup"])).not.toContain("running in");
    expect(String(status["projectSetup"])).toContain(`plan_resume with planId ${planId}`);
    expect(session.read().project.phase).toBe("specs");
    const resumed = await call("plan_resume", { planId });
    expect(resumed.isError).toBe(false);
    expect(String(resumed["nextStep"])).toContain("plan_propose");
    expect(session.read()).toMatchObject({ holder: { place: "claude-code" }, project: { phase: "roadmap" } });
    const saved = await call("plan_propose", { planId, proposal: PROPOSAL });
    expect(saved).toMatchObject({ status: "saved" });
    expect(session.read()).toMatchObject({ status: "approved", project: { phase: "done" } });
  });

  it("QA-077-6: the whole new-project flow with screens, status calls between every step", async () => {
    const root = makeTempFolder();
    const call = await connect(root, ["approve"]);
    const begun = await call("plan_begin", { target: { kind: "new-project" }, request: "Clinic" });
    const planId = String(begun["planId"]);
    const session = sessionAt(root, planId);
    expect(session.read().project.phase).toBe("brief");
    expect(await call("workflow_status")).toMatchObject({ setup: "new-project", planId });
    expect(session.read().project.phase).toBe("brief");

    const brief = await call("brief_propose", { planId, markdown: BRIEF, hasScreens: true });
    expect(JSON.stringify(brief)).toContain(`luseen@${VERSION} --yes --no-design --no-environment`);
    expect(session.read().project.phase).toBe("specs");
    await call("workflow_status");
    expect(session.read().project.phase).toBe("specs");

    setUpDocuments(root);
    for (let index = 0; index < 2; index += 1) {
      expect(String((await call("workflow_status"))["projectSetup"])).toContain("The specs are written");
    }
    expect(session.read().project).toMatchObject({ phase: "specs", isRoadmapAsked: false });

    const resumed = await call("plan_resume", { planId });
    expect(String(resumed["nextStep"])).toContain("plan_propose");
    expect(session.read().project.phase).toBe("roadmap");
    const asked = session.read().project.isRoadmapAsked;
    await call("workflow_status");
    expect(session.read().project).toMatchObject({ phase: "roadmap", isRoadmapAsked: asked });

    const saved = await call("plan_propose", { planId, proposal: PROPOSAL });
    expect(saved).toMatchObject({ status: "saved" });
    expect(String(saved["message"])).toContain(`luseen@${VERSION} design --yes`);
    expect(session.read().project.phase).toBe("design");
    for (let index = 0; index < 2; index += 1) {
      expect(String((await call("workflow_status"))["projectSetup"])).toContain("designDone: true");
    }
    expect(session.read().project.phase).toBe("design");

    const done = await call("plan_resume", { planId, designDone: true });
    expect(String(done["nextStep"])).toContain("The project is set up");
    expect(session.read()).toMatchObject({ status: "approved", project: { phase: "done" } });
    const after = await call("workflow_status");
    expect(after.isError).toBe(false);
    expect(JSON.stringify(after["projectSetup"] ?? "")).not.toContain("plan_resume");
  });
});

describe("QA review round: a setup held elsewhere before .luseen/sdd exists (FR-ONB-019, TC-ONB-039)", () => {
  const holders = [
    { name: "terminal", place: "terminal", live: true, says: "running in a terminal" },
    { name: "GUI", place: "gui", live: true, says: "running in an older luseen's GUI" },
    {
      name: "other Claude Code",
      place: "claude-code",
      live: true,
      says: "running in another Claude Code conversation",
    },
    { name: "dead terminal", place: "terminal", live: false, says: undefined },
  ] as const;

  for (const phase of ["brief", "specs"] as const) {
    for (const holder of holders) {
      it(`QA-R-039 (${phase}, ${holder.name}): a second server's status names the setup, and only a live holder keeps it`, async () => {
        const root = makeTempFolder();
        const first = await connect(root, ["approve"]);
        const begun = await first("plan_begin", { target: { kind: "new-project" }, request: "Clinic" });
        const planId = String(begun["planId"]);
        if (phase === "specs") await first("brief_propose", { planId, markdown: BRIEF, hasScreens: false });
        const session = sessionAt(root, planId);
        expect(session.read().project.phase).toBe(phase);
        const pid = holder.live ? process.pid : deadPid();
        session.patch((value) => ({ ...value, holder: { place: holder.place, pid } }));
        const before = session.raw();

        const second = await connect(root);
        for (let index = 0; index < 2; index += 1) {
          const status = await second("workflow_status");
          expect(status).toMatchObject({ setup: "new-project", planId, isError: false });
          const message = String(status["message"]);
          expect(message.startsWith(`A new project's setup is in progress in planning session ${planId}. `)).toBe(true);
          if (holder.says === undefined) {
            expect(message).not.toContain("running in");
            expect(message).toContain("plan_resume");
          } else {
            expect(message).toContain(holder.says);
            expect(message).toContain("don't call plan_resume");
            expect(message).not.toContain("Call plan_resume");
            expect(message).not.toMatch(/call plan_resume with/i);
          }
        }
        expect(session.raw()).toBe(before);
        expect(existsSync(path.join(root, ".luseen/sdd"))).toBe(false);
      });
    }
  }
});
