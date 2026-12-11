/** QA of the review fixes to onboarding before setup (spec: onboarding FR-ONB-016, FR-ONB-019; QA run after review run 1). */
import { execFile } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { ElicitRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { afterEach, describe, expect, it } from "vitest";
import { makeTempFolder, writeProject, isQaStartQuestion, RUN_QA_ANSWER } from "../support/helpers.js";

const REPO = fileURLToPath(new URL("../..", import.meta.url));
const BIN = path.join(REPO, "bin/luseen.js");
const runFile = promisify(execFile);

/** Loaded into every node process through NODE_OPTIONS: records each dry run, and can make it fail. */
const DRY_RUN_HOOK = `
const fs = require("node:fs");
if (process.argv.includes("--dry-run")) {
  fs.appendFileSync(process.env.QA_DRY_RUN_LOG, JSON.stringify(process.argv.slice(2)) + "\\n");
  if (process.env.QA_DRY_RUN_MODE === "fail") process.exit(1);
  if (process.env.QA_DRY_RUN_MODE === "text") { process.stdout.write("not json\\n"); process.exit(0); }
}
`;

interface Probe {
  readonly env: Record<string, string>;
  readonly dryRuns: () => string[];
}

function probe(home: string, extra: Record<string, string> = {}): Probe {
  const bin = makeTempFolder();
  symlinkSync(process.execPath, path.join(bin, "node"));
  copyFileSync(path.join(REPO, "test/fixtures/fake-claude/claude"), path.join(bin, "claude"));
  chmodSync(path.join(bin, "claude"), 0o755);
  const hook = path.join(bin, "dry-run-hook.cjs");
  writeFileSync(hook, DRY_RUN_HOOK);
  const log = path.join(bin, "dry-runs.log");
  writeFileSync(log, "");
  return {
    env: {
      PATH: bin,
      HOME: home,
      XDG_CONFIG_HOME: path.join(home, "c"),
      NODE_OPTIONS: `--require ${hook}`,
      QA_DRY_RUN_LOG: log,
      ...extra,
    },
    dryRuns: () => readFileSync(log, "utf8").split("\n").filter(Boolean),
  };
}

const clients: Client[] = [];
const servers: Server[] = [];
afterEach(async () => {
  await Promise.all(clients.splice(0).map((client) => client.close()));
  await Promise.all(servers.splice(0).map((server) => new Promise((resolve) => server.close(resolve))));
});

async function connect(root: string, env: Record<string, string>, answers: string[] = []) {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [BIN, "mcp", "-C", root],
    env,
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
  const call = async (name: string, args: Record<string, unknown> = {}): Promise<Record<string, unknown>> => {
    const result = await client.callTool({ name, arguments: args });
    const text = (result.content as { text: string }[])[0]?.text ?? "";
    return { ...(JSON.parse(text) as Record<string, unknown>), isError: result.isError === true };
  };
  const toolNames = async () => (await client.listTools()).tools.map((tool) => tool.name).sort();
  return { call, toolNames };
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

/** A local stand-in for Anthropic's API that records every request, so a call is seen without the network. */
async function recordingApi(): Promise<{ url: string; requests: string[] }> {
  const requests: string[] = [];
  const server = createServer((request, response) => {
    requests.push(`${request.method ?? ""} ${request.url ?? ""}`);
    request.resume();
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({ input_tokens: 7 }));
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { url: `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`, requests };
}

describe("QA: a home folder or filesystem root (FR-ONB-016)", () => {
  it("TC-ONB-035: the home folder offers only workflow_status, returns setup none, runs no dry run and writes nothing", async () => {
    const home = makeTempFolder();
    writeProject(home, { "notes.md": "# Notes\n" });
    const before = readdirSync(home).sort();
    const { env, dryRuns } = probe(home);
    const { call, toolNames } = await connect(home, env);
    expect(await toolNames()).toEqual(["workflow_status"]);
    const status = await call("workflow_status");
    expect(status).toMatchObject({ status: "ok", setup: "none", change: null, isError: false });
    expect(String(status["message"])).toContain("without luseen's lifecycle");
    expect(status).not.toHaveProperty("card");
    expect(dryRuns()).toEqual([]);
    expect(readdirSync(home).sort()).toEqual(before);
    expect(existsSync(path.join(home, ".luseen"))).toBe(false);
  });

  it("TC-ONB-035: a filesystem root also returns setup none without a dry run", async () => {
    const home = makeTempFolder();
    const { env, dryRuns } = probe(home);
    const { call, toolNames } = await connect(path.parse(REPO).root, env);
    expect(await toolNames()).toEqual(["workflow_status"]);
    expect(await call("workflow_status")).toMatchObject({ setup: "none", isError: false });
    expect(dryRuns()).toEqual([]);
  });

  it("TC-ONB-035 (QA run 2): a setupAnswer in the home folder or a filesystem root never returns the setup command", async () => {
    const home = makeTempFolder();
    writeProject(home, { "notes.md": "# Notes\n" });
    const { env, dryRuns } = probe(home);
    for (const folder of [home, path.parse(REPO).root]) {
      const { call } = await connect(folder, env);
      for (const setupAnswer of ["Set it up", "Not now"]) {
        const reply = await call("workflow_status", { setupAnswer });
        expect(reply).toMatchObject({ status: "ok", setup: "none", change: null, isError: false });
        expect(String(reply["message"])).toContain("home folder or a filesystem root");
        expect(String(reply["message"])).not.toContain("--yes");
        expect(String(reply["message"])).not.toContain("npx");
      }
    }
    expect(dryRuns()).toEqual([]);
    expect(existsSync(path.join(home, ".luseen"))).toBe(false);
  });

  it("TC-ONB-035: a folder inside the home folder is still estimated", async () => {
    const home = makeTempFolder();
    writeProject(home, { "app/src/a.ts": "export const a = 1;\n" });
    const { env, dryRuns } = probe(home);
    const { call } = await connect(path.join(home, "app"), env);
    expect(await call("workflow_status")).toMatchObject({ status: "ask-user", setup: "existing", files: 1 });
    expect(dryRuns()).toHaveLength(1);
  });
});

describe("QA: the setup estimate (FR-ONB-016, FR-ONB-017)", () => {
  it("TC-ONB-025: an answer to the card runs no dry run", async () => {
    const { env, dryRuns } = probe(makeTempFolder());
    const { call } = await connect(projectWithCode(), env);
    const reply = await call("workflow_status", { setupAnswer: "Set it up" });
    expect(reply).toMatchObject({ status: "ok", setup: "existing", isError: false });
    expect(String(reply["message"])).toContain("--yes");
    expect(dryRuns()).toEqual([]);
  });

  it.each([
    ["fails", "fail"],
    ["prints something other than JSON", "text"],
  ])("TC-ONB-024: a dry run that %s asks the card without a file count or cost", async (_label, mode) => {
    const { env, dryRuns } = probe(makeTempFolder(), { QA_DRY_RUN_MODE: mode });
    const { call } = await connect(projectWithCode(), env);
    const status = await call("workflow_status");
    expect(status).toMatchObject({ status: "ask-user", setup: "existing", isError: false });
    expect(status).not.toHaveProperty("files");
    expect(status).not.toHaveProperty("estimatedCostUsd");
    expect(status).not.toHaveProperty("estimatedTokens");
    const card = JSON.stringify(status["card"]);
    expect(card).toContain("Set it up");
    expect(card).toContain("Not now");
    expect(card).not.toMatch(/reads \d+ files/);
    expect(card).not.toContain("$");
    expect(dryRuns()).toHaveLength(1);
  });

  it("TC-ONB-024: with an API key and the API provider set, the estimate sends nothing to Anthropic's API", async () => {
    const api = await recordingApi();
    const keyed = { ANTHROPIC_API_KEY: "dummy", LUSEEN_PROVIDER: "anthropic-api", ANTHROPIC_BASE_URL: api.url };
    const root = projectWithCode();
    // Control: the same dry run, run directly with the key, does reach the stand-in API.
    const control = probe(makeTempFolder(), keyed);
    await runFile(process.execPath, [BIN, root, "--dry-run", "--json"], { env: control.env });
    expect(api.requests.length).toBeGreaterThan(0);
    api.requests.length = 0;

    const { env, dryRuns } = probe(makeTempFolder(), keyed);
    const { call } = await connect(root, env);
    const status = await call("workflow_status");
    expect(status).toMatchObject({ status: "ask-user", setup: "existing", files: 3, isError: false });
    expect(dryRuns()).toHaveLength(1);
    expect(api.requests).toEqual([]);
  });
});

describe("QA: the tools offered once the folder is set up (FR-ONB-018)", () => {
  it("TC-ONB-026: two status calls at once after setup both answer, and each tool is offered once", async () => {
    const root = projectWithCode();
    const { env } = probe(makeTempFolder());
    const { call, toolNames } = await connect(root, env);
    expect(await toolNames()).toEqual(["workflow_status"]);
    writeProject(root, {
      ".luseen/sdd/README.md": "# SDD documentation\n",
      ".luseen/sdd/specs/booking/spec.md": "# booking\n",
      ".luseen/sdd/specs/booking/validation.md": "# validation\n",
      ".luseen/sdd/specs/booking/verification.md": "# verification\n",
    });
    const replies = await Promise.all([call("workflow_status"), call("workflow_status")]);
    for (const reply of replies) expect(reply).toMatchObject({ status: "ok", setup: "ready", isError: false });
    const names = await toolNames();
    expect(new Set(names).size).toBe(names.length);
    expect(names).toContain("workflow_begin");
    expect(names).toContain("task_add");
    expect(await call("workflow_status")).toMatchObject({ setup: "ready", isError: false });
  });
});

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
  "Payments and video calls.",
].join("\n\n");

describe("QA: a new project's design step (FR-ONB-019)", () => {
  async function atDesignStep() {
    const root = makeTempFolder();
    const { env } = probe(makeTempFolder());
    const { call } = await connect(root, env, ["approve"]);
    const planId = String((await call("plan_begin", { target: { kind: "new-project" }, request: "Clinic" }))["planId"]);
    await call("brief_propose", { planId, markdown: BRIEF, hasScreens: true });
    writeProject(root, {
      ".luseen/sdd/README.md": "# SDD documentation\n",
      ".luseen/sdd/specs/booking/spec.md": "# booking\n",
      ".luseen/sdd/specs/booking/validation.md": "# validation\n",
      ".luseen/sdd/specs/booking/verification.md": "# verification\n",
    });
    await call("workflow_status");
    // The status call only describes the step; plan_resume moves the setup on (task #77).
    await call("plan_resume", { planId });
    await call("plan_propose", {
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
    const phase = () =>
      (
        JSON.parse(readFileSync(path.join(root, `.luseen/plans/${planId}/session.json`), "utf8")) as {
          project: { phase: string };
        }
      ).project.phase;
    expect(phase()).toBe("design");
    return { root, call, planId, phase };
  }

  it("TC-ONB-036: a status call while a design draft exists still repeats the design step", async () => {
    const { root, call, phase } = await atDesignStep();
    writeProject(root, { ".luseen/design/design-system.md": "half-written draft\n" });
    for (let index = 0; index < 2; index += 1) {
      const status = await call("workflow_status");
      expect(status["isError"]).toBe(false);
      expect(String(status["projectSetup"])).toContain("designDone: true");
    }
    expect(phase()).toBe("design");
    expect(existsSync(path.join(root, ".luseen/design/design-system.md"))).toBe(true);
  });

  it("TC-ONB-036: a design draft that fails its checks is reported as the next step, not a tool error", async () => {
    const { root, call, planId, phase } = await atDesignStep();
    writeProject(root, { ".luseen/design/design-system.md": "not a design system\n" });
    const resumed = await call("plan_resume", { planId, designDone: true });
    expect(resumed["isError"]).toBe(false);
    expect(String(resumed["nextStep"])).toContain("The setup's next step failed");
    expect(String(resumed["nextStep"])).toContain("plan_resume");
    expect(phase()).toBe("design");
    const status = await call("workflow_status");
    expect(status["isError"]).toBe(false);
  });
});
