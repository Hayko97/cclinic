/** The process pane's plugin, `luseen process`, and the events and findings it shows (spec: process-pane). */
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { ElicitRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  buildPluginFiles,
  findPluginDrift,
  readPackageInfo,
  writePluginFiles,
} from "../../src/adapters/storage/plugin-files.js";
import { openPlanStore } from "../../src/adapters/storage/plan-store.js";
import { openTaskStore } from "../../src/adapters/storage/task-store.js";
import { openWorkflowStore } from "../../src/adapters/storage/workflow-store.js";
import { createProjectServer } from "../../src/cli/mcp-command.js";
import { runProcessCommand } from "../../src/cli/process-command.js";
import { createReporter } from "../../src/cli/reporter.js";
import { parseChangeEvents } from "../../src/core/change-events.js";
import { newPlanSession } from "../../src/core/planning.js";
import type { ProcessSnapshot } from "../../src/core/process.js";
import { beginChange, stateKey, type WorkflowState } from "../../src/core/workflow.js";
import { makeTempFolder, REPO_ROOT, writeProject } from "../support/helpers.js";

const SPEC = "refunds";
const git = (root: string, ...args: string[]) => execFileSync("git", args, { cwd: root, encoding: "utf8" });
const commit = (root: string, message: string) =>
  git(root, "-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "-m", message);

function makeProject(): string {
  const root = makeTempFolder();
  writeProject(root, {
    [`.luseen/sdd/specs/${SPEC}/spec.md`]:
      "# refunds\n\n| FR-X-001 | One | docs-only | x |\n| FR-X-002 | Two | docs-only | x |\n",
    [`.luseen/sdd/specs/${SPEC}/validation.md`]: "# validation\n",
    [`.luseen/sdd/specs/${SPEC}/verification.md`]: "# verification\n",
    ".luseen/sdd/README.md": "# SDD\n",
    ".gitignore": ".luseen/tasks.db*\n.luseen/workflow/\n",
    "src/a.ts": "export const a = 1;\n",
  });
  git(root, "init", "-q", "-b", "main");
  git(root, "add", "-A");
  commit(root, "start");
  return root;
}

function contextWith(output: string[]) {
  return {
    reporter: createReporter({
      quiet: false,
      debug: false,
      color: "never",
      environment: {},
      stdout: {
        write: (text: string) => {
          output.push(text);
          return true;
        },
      },
      stderr: { write: () => true },
    }),
    environment: process.env,
    signal: new AbortController().signal,
    version: "0.1.0",
  };
}

async function snapshotOf(root: string): Promise<ProcessSnapshot> {
  const output: string[] = [];
  await runProcessCommand({ dir: root, json: true }, contextWith(output));
  return JSON.parse(output.join("")) as ProcessSnapshot;
}

async function saveState(root: string, state: WorkflowState): Promise<void> {
  await openWorkflowStore(root).save(state);
}

function changeIn(root: string, overrides: Partial<WorkflowState> = {}): WorkflowState {
  const head = git(root, "rev-parse", "HEAD").trim();
  const now = new Date().toISOString();
  return {
    ...beginChange(
      { changeType: "feature", spec: SPEC, title: "Refunds" },
      { key: stateKey(null, "main"), approverMode: "user", now, baseCommit: head },
    ),
    ...overrides,
  };
}

const clients: Client[] = [];
beforeEach(() => {
  vi.spyOn(process.stdout, "write").mockImplementation(() => true);
});
afterEach(async () => {
  await Promise.all(clients.splice(0).map((client) => client.close()));
  vi.restoreAllMocks();
});

/** A client that answers each question from `answers` in order. */
async function connect(root: string, answers: string[]) {
  const output: string[] = [];
  const server = await createProjectServer({ dir: root, approver: "user" }, contextWith(output));
  const client = new Client({ name: "test", version: "1" }, { capabilities: { elicitation: {} } });
  client.setRequestHandler(ElicitRequestSchema, () => ({
    action: "accept",
    content: { answer: answers.shift() ?? "approve" },
  }));
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await server.connect(serverSide);
  await client.connect(clientSide);
  clients.push(client);
  return async (name: string, args: Record<string, unknown> = {}) => {
    const result = await client.callTool({ name, arguments: args });
    const text = (result.content as { text: string }[])[0]?.text ?? "";
    // Input the tool's schema refuses never reaches the tool: the SDK answers with its own error text.
    if (!text.startsWith("{")) return { text, isError: result.isError === true };
    return { ...(JSON.parse(text) as Record<string, unknown>), isError: result.isError === true };
  };
}

const eventsFile = (root: string, key = "branch-main") => path.join(root, ".luseen/workflow/events", `${key}.jsonl`);

describe("the pane's plugin", () => {
  it("TC-PANE-001: the marketplace lists luseen and luseen-pane, each with a description", () => {
    const marketplace = JSON.parse(readFileSync(path.join(REPO_ROOT, ".claude-plugin/marketplace.json"), "utf8")) as {
      plugins: { name: string; source: string; description: string }[];
    };
    expect(marketplace.plugins.map((plugin) => [plugin.name, plugin.source])).toEqual([
      ["luseen", "./plugins/luseen"],
      ["luseen-pane", "./plugins/luseen-pane"],
    ]);
    expect(marketplace.plugins.every((plugin) => plugin.description.length > 0)).toBe(true);
  });

  it("TC-PANE-002: the pane's plugin holds its manifest, hooks, module and contract, and runs luseen at its version", async () => {
    const info = await readPackageInfo(REPO_ROOT);
    const folder = path.join(REPO_ROOT, "plugins/luseen-pane");
    const manifest = JSON.parse(readFileSync(path.join(folder, ".claude-plugin/plugin.json"), "utf8")) as Record<
      string,
      unknown
    >;
    expect(manifest).toMatchObject({ name: "luseen-pane", version: info.version, types: "./types/index.d.ts" });
    expect(JSON.parse(readFileSync(path.join(folder, "hooks/hooks.json"), "utf8"))).toEqual({
      modules: ["./register.tsx"],
    });
    expect(existsSync(path.join(folder, "types/index.d.ts"))).toBe(true);
    const module = readFileSync(path.join(folder, "hooks/register.tsx"), "utf8");
    expect(module).toContain(`export const LUSEEN_VERSION = "${info.version}"`);
    expect(module).toContain('"npx", "-y", `luseen@${LUSEEN_VERSION}`');
    expect(module).not.toContain("0.0.0-luseen-version");
  });

  it("TC-PANE-003: a hand edit to the built module is drift", async () => {
    const root = makeTempFolder();
    writeFileSync(path.join(root, "package.json"), readFileSync(path.join(REPO_ROOT, "package.json")));
    const files = await buildPluginFiles(REPO_ROOT);
    await writePluginFiles(root, files);
    expect(await findPluginDrift(root, files)).toEqual([]);
    const module = path.join(root, "plugins/luseen-pane/hooks/register.tsx");
    writeFileSync(module, `${readFileSync(module, "utf8")} `);
    expect(await findPluginDrift(root, files)).toEqual(["plugins/luseen-pane/hooks/register.tsx"]);
  });

  it("TC-PANE-004: claude plugin validate --strict and claude plugin test pass", () => {
    let hasClaude = true;
    try {
      execFileSync("claude", ["--version"], { stdio: "ignore" });
    } catch {
      hasClaude = false;
    }
    if (!hasClaude) {
      console.warn("TC-PANE-004 skipped: claude isn't installed");
      return;
    }
    const folder = path.join(REPO_ROOT, "plugins/luseen-pane");
    execFileSync("claude", ["plugin", "validate", "--strict", folder], { stdio: "ignore" });
    execFileSync("claude", ["plugin", "test", folder], { stdio: "ignore" });
  }, 120_000);

  it("TC-PANE-005: the luseen plugin still ships no hooks", () => {
    const folder = path.join(REPO_ROOT, "plugins/luseen");
    expect(existsSync(path.join(folder, "hooks"))).toBe(false);
    expect(readFileSync(path.join(folder, ".claude-plugin/plugin.json"), "utf8")).not.toContain('"hooks"');
  });
});

describe("luseen process", () => {
  it("TC-PANE-009: prints a JSON snapshot, and the same as text without --json", async () => {
    const root = makeProject();
    await saveState(root, changeIn(root, { step: "implement" }));
    const snapshot = await snapshotOf(root);
    expect(Object.keys(snapshot)).toEqual(
      expect.arrayContaining(["change", "changes", "roadmaps", "planning", "timeline"]),
    );
    const output: string[] = [];
    await runProcessCommand({ dir: root }, contextWith(output));
    expect(output.join("")).toContain("Change: Refunds (spec refunds): open at implement");
    expect(output.join("")).toContain("● implement");
  });

  it("FR-PANE-008: a folder without luseen is refused", async () => {
    await expect(runProcessCommand({ dir: makeTempFolder(), json: true }, contextWith([]))).rejects.toThrow(
      /isn't set up/,
    );
  });

  it("TC-PANE-017: the spec step names the IDs changed since the start, the review doc, the preview and the commit", async () => {
    const root = makeProject();
    const state = changeIn(root);
    writeProject(root, {
      [`.luseen/sdd/specs/${SPEC}/spec.md`]:
        "# refunds\n\n| FR-X-001 | One | docs-only | x |\n| FR-X-002 | Two, edited | docs-only | x |\n| FR-X-010 | Ten | docs-only | x |\n",
      [`.luseen/reviews/${SPEC}/review.md`]: "# Review\n",
    });
    git(root, "add", ".luseen/sdd");
    commit(root, "feat: refunds");
    await saveState(root, {
      ...state,
      step: "done",
      status: "done",
      isCommitted: true,
      files: [`.luseen/sdd/specs/${SPEC}/spec.md`],
      preview: { isRunning: true, detail: "http://localhost:5173", at: state.startedAt },
    });
    const steps = (await snapshotOf(root)).change?.flow?.steps ?? [];
    expect(steps[0]?.documents.map((document) => [document.label, document.detail])).toEqual([
      ["spec.md", "FR-X-002, FR-X-010"],
      ["validation.md", null],
      ["verification.md", null],
      ["Review doc", null],
    ]);
    expect(steps.find((step) => step.step === "preview")?.documents[0]?.detail).toBe("http://localhost:5173");
    const hash = git(root, "rev-parse", "--short", "HEAD").trim();
    expect(steps.find((step) => step.step === "commit")?.documents[0]?.detail).toBe(`${hash} feat: refunds`);
  });

  it("TC-PANE-010: a change kept in ended/ is shown when none is open, with its events", async () => {
    const root = makeProject();
    const store = openWorkflowStore(root);
    const state = changeIn(root);
    await store.save(state);
    await store.save({ ...state, status: "done", step: "done", updatedAt: new Date().toISOString() });
    await store.keepEnded(state.key);
    const snapshot = await snapshotOf(root);
    expect(snapshot.change).toMatchObject({ key: "branch-main", status: "done", title: "Refunds" });
    expect(snapshot.timeline.map((event) => event.text)).toContain("Change done");
  });

  it("TC-PANE-018: a starting commit that no longer exists lists the spec files with no IDs", async () => {
    const root = makeProject();
    await saveState(root, changeIn(root, { baseCommit: "0123456789abcdef0123456789abcdef01234567" }));
    const steps = (await snapshotOf(root)).change?.flow?.steps ?? [];
    expect(steps[0]?.documents.map((document) => document.detail)).toEqual([null, null, null]);
  });

  it("TC-PANE-020: roadmaps come from the task database, with milestones, tasks and dependencies", async () => {
    const root = makeProject();
    const store = openTaskStore(path.join(root, ".luseen"), "create");
    if (store === undefined) throw new Error("No store");
    const task = (key: string, dependsOn: string[] = []) => ({
      key,
      title: `Task ${key}`,
      description: "",
      spec: SPEC,
      dependsOn,
    });
    store.savePlan({
      roadmap: { title: "Shop", goal: "" },
      milestones: [
        { title: "M1", goal: "", tasks: [task("a"), task("b", ["a"])] },
        { title: "M2", goal: "", tasks: [task("c"), task("d")] },
      ],
    });
    store.close();
    const [roadmap] = (await snapshotOf(root)).roadmaps;
    expect(roadmap?.title).toBe("Shop");
    expect(roadmap?.milestones.map((milestone) => milestone.tasks.map((one) => one.title))).toEqual([
      ["Task a", "Task b"],
      ["Task c", "Task d"],
    ]);
    const [first, second] = roadmap?.milestones[0]?.tasks ?? [];
    expect(second?.dependsOn).toEqual([first?.id]);
    expect(first?.now).toBeNull();
  });
});

describe("events and findings the MCP server records", () => {
  it("TC-PANE-027: each step of a change adds its event line, in order", async () => {
    const root = makeProject();
    const call = await connect(root, ["yes", "approve"]);
    await call("workflow_begin", { changeType: "feature", spec: SPEC, title: "Refunds" });
    await call("workflow_advance", { to: "implement", summary: "Refunds" });
    await call("workflow_advance", { to: "qa" });
    await call("qa_handoff");
    await call("qa_report", { passed: false, failures: ["TC-X-001"] });
    await call("workflow_advance", { to: "qa" });
    await call("qa_report", { passed: true, failures: [] });
    await call("workflow_advance", { to: "review" });
    await call("review_report", { verdict: "approve", findings: { blocking: 0, shouldFix: 0, nit: 0 } });

    const { events, skipped } = parseChangeEvents(readFileSync(eventsFile(root), "utf8"));
    expect(skipped).toBe(0);
    const kinds = events.map((event) => event.kind);
    // Asked and answered in one call, a question never waits, so only its answer is an event.
    for (const kind of ["started", "answered", "qa-handoff", "qa-report", "review-report"])
      expect(kinds, kind).toContain(kind);
    expect(kinds.indexOf("qa-handoff")).toBeLessThan(kinds.indexOf("qa-report"));
    expect(kinds.filter((kind) => kind === "qa-report")).toHaveLength(2);
    expect(events.every((event) => typeof event.at === "string" && event.role.length > 0)).toBe(true);
    expect(events.every((event) => "step" in event)).toBe(true);
    expect(kinds).not.toContain("asked");
    expect(events.find((event) => event.kind === "answered")).toMatchObject({
      role: "you",
      answer: "approve",
      gate: "G1",
      step: "spec",
    });
  });

  it("TC-PANE-028: a folder events can't be written to doesn't fail the tool", async () => {
    const root = makeProject();
    const call = await connect(root, ["yes", "approve"]);
    await call("workflow_begin", { changeType: "feature", spec: SPEC, title: "Refunds" });
    await call("workflow_advance", { to: "implement", summary: "Refunds" });
    await call("workflow_advance", { to: "qa" });
    chmodSync(path.join(root, ".luseen/workflow/events"), 0o500);
    try {
      const reply = await call("qa_report", { passed: true, failures: [] });
      expect(reply.isError).toBe(false);
      const state = JSON.parse(
        readFileSync(path.join(root, ".luseen/workflow/branch-main.json"), "utf8"),
      ) as WorkflowState;
      expect(state.qaRuns).toHaveLength(1);
    } finally {
      chmodSync(path.join(root, ".luseen/workflow/events"), 0o700);
    }
  });

  it("TC-PANE-030: a kept ended change takes its events with it, under the same name, and they go when it does", async () => {
    const root = makeProject();
    const store = openWorkflowStore(root);
    const state = changeIn(root);
    await store.save(state);
    const ended = { ...state, status: "done" as const, step: "done" as const, updatedAt: new Date().toISOString() };
    await store.save(ended);
    await store.keepEnded(state.key);
    const [kept] = readdirSync(path.join(root, ".luseen/workflow/ended"));
    const keptEvents = path.join(root, ".luseen/workflow/events/ended", (kept ?? "").replace(/\.json$/, ".jsonl"));
    expect(existsSync(keptEvents)).toBe(true);
    expect(existsSync(eventsFile(root))).toBe(false);
    await store.removeEnded(ended);
    expect(existsSync(keptEvents)).toBe(false);
  });

  it("TC-PANE-031: review findings given as items are saved and shown", async () => {
    const root = makeProject();
    const call = await connect(root, ["yes", "approve"]);
    await call("workflow_begin", { changeType: "feature", spec: SPEC, title: "Refunds" });
    await call("workflow_advance", { to: "implement", summary: "Refunds" });
    await call("workflow_advance", { to: "qa" });
    await call("qa_report", { passed: true, failures: [] });
    await call("workflow_advance", { to: "review" });
    const items = [
      { severity: "blocking", text: "Unchecked input", file: "src/a.ts", line: 3 },
      { severity: "nit", text: "Name it refundTotal" },
    ];
    const reply = await call("review_report", {
      verdict: "changes",
      findings: { blocking: 1, shouldFix: 0, nit: 1 },
      items,
    });
    expect(reply.isError).toBe(false);
    const state = JSON.parse(
      readFileSync(path.join(root, ".luseen/workflow/branch-main.json"), "utf8"),
    ) as WorkflowState;
    expect(state.reviews[0]?.items).toEqual(items);
    const review = (await snapshotOf(root)).change?.flow?.steps.find((step) => step.step === "review");
    expect(review?.rounds[0]?.items?.map((item) => item.text)).toEqual(["Unchecked input", "Name it refundTotal"]);
  });

  it("TC-PANE-032: more than 50 items, or an item over 500 characters, is refused and nothing is saved", async () => {
    const root = makeProject();
    const call = await connect(root, ["yes", "approve"]);
    await call("workflow_begin", { changeType: "feature", spec: SPEC, title: "Refunds" });
    await call("workflow_advance", { to: "implement", summary: "Refunds" });
    await call("workflow_advance", { to: "qa" });
    await call("qa_report", { passed: true, failures: [] });
    await call("workflow_advance", { to: "review" });
    const findings = { blocking: 0, shouldFix: 0, nit: 51 };
    const many = Array.from({ length: 51 }, () => ({ severity: "nit", text: "x" }));
    expect((await call("review_report", { verdict: "approve", findings, items: many })).isError).toBe(true);
    const long = [{ severity: "nit", text: "x".repeat(501) }];
    expect((await call("review_report", { verdict: "approve", findings, items: long })).isError).toBe(true);
    const state = JSON.parse(
      readFileSync(path.join(root, ".luseen/workflow/branch-main.json"), "utf8"),
    ) as WorkflowState;
    expect(state.reviews).toEqual([]);
  });

  it("TC-PANE-033: a review with counts and no items still works", async () => {
    const root = makeProject();
    const call = await connect(root, ["yes", "approve"]);
    await call("workflow_begin", { changeType: "feature", spec: SPEC, title: "Refunds" });
    await call("workflow_advance", { to: "implement", summary: "Refunds" });
    await call("workflow_advance", { to: "qa" });
    await call("qa_report", { passed: true, failures: [] });
    await call("workflow_advance", { to: "review" });
    const reply = await call("review_report", { verdict: "approve", findings: { blocking: 0, shouldFix: 0, nit: 0 } });
    expect(reply.isError).toBe(false);
    const state = JSON.parse(
      readFileSync(path.join(root, ".luseen/workflow/branch-main.json"), "utf8"),
    ) as WorkflowState;
    expect(state.reviews[0]).not.toHaveProperty("items");
  });
});

describe("planning phase times on disk", () => {
  it("TC-PANE-023: a new-project session saved from brief to specs records ISO times for both in session.json", async () => {
    const root = makeProject();
    const store = openPlanStore(root);
    const created = await store.create((id) =>
      newPlanSession({
        id,
        target: { kind: "new-project" },
        summary: "A shop",
        holder: { place: "claude-code", pid: 1 },
        claudeSessionId: null,
        transcriptPath: null,
        now: "2026-12-13T10:00:00.000Z",
      }),
    );
    const save = (patch: (session: typeof created) => typeof created) =>
      store.update(created.id, (session) => ({ save: patch(session), value: undefined }));
    await save((session) => ({
      ...session,
      project: session.project && {
        ...session.project,
        brief: { markdown: "# Shop", hasScreens: false, proposedAt: "2026-12-13T10:05:00.000Z" },
      },
      updatedAt: "2026-12-13T10:05:00.000Z",
    }));
    await save((session) => ({
      ...session,
      project: session.project && { ...session.project, phase: "specs" },
      updatedAt: "2026-12-13T10:10:00.000Z",
    }));
    const onDisk = JSON.parse(readFileSync(path.join(root, ".luseen/plans", created.id, "session.json"), "utf8")) as {
      project: { phaseStartedAt: Record<string, string> };
    };
    expect(onDisk.project.phaseStartedAt).toEqual({
      brief: "2026-12-13T10:05:00.000Z",
      specs: "2026-12-13T10:10:00.000Z",
    });
  });
});
