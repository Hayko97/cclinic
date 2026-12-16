/**
 * QA run 8 probes around DEF-17, DEF-18 and DEF-19: a stopped turn answered elsewhere, in Claude Code, then resumed
 * in the terminal; a turn stopped after the PM wrote part of its turn; the terminal's resumed history
 * (roadmap-planning FR-PLAN-014, FR-PLAN-031, FR-PLAN-046, TC-PLAN-073). Tests named with "QA" assert
 * what the spec says.
 */
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { text } from "@clack/prompts";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openPlanStore } from "../../src/adapters/storage/plan-store.js";
import { openTaskStore } from "../../src/adapters/storage/task-store.js";
import { createProjectServer } from "../../src/cli/mcp-command.js";
import { runPlanCommand } from "../../src/cli/plan-command.js";
import { createReporter } from "../../src/cli/reporter.js";
import { answerLastMessage } from "../../src/core/planning.js";
import { agentHarness, makeTempFolder, writeProject, type FakeClaudeRule } from "../support/helpers.js";

vi.mock("@clack/prompts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@clack/prompts")>()),
  confirm: vi.fn(),
  select: vi.fn(),
  multiselect: vi.fn(),
  text: vi.fn(),
}));
const inputMock = vi.mocked(text);

const SLOW = 120_000;
const SPAWN_WAIT = { timeout: 15_000, interval: 50 };

const isTty = process.stdin.isTTY;

beforeEach(() => {
  process.stdin.isTTY = true;
});
afterEach(() => {
  process.stdin.isTTY = isTty;
  vi.resetAllMocks();
});

function project(): string {
  const root = makeTempFolder();
  writeProject(root, { ".luseen/sdd/overview.md": "# Overview\n", ".luseen/sdd/README.md": "# Specs\n" });
  const store = openTaskStore(path.join(root, ".luseen"), "create");
  if (store === undefined) throw new Error("No store");
  store.savePlan({
    roadmap: { title: "Launch", goal: "Ship" },
    milestones: [
      { title: "One", goal: "", tasks: [{ key: "x", title: "X", description: "", spec: null, dependsOn: [] }] },
    ],
  });
  store.close();
  return root;
}

async function planInTerminal(root: string, harness: ReturnType<typeof agentHarness>, resume?: string) {
  return runPlanCommand(
    {
      dir: root,
      timeoutMinutes: 30,
      model: "haiku",
      effort: "low",
      ...(resume === undefined ? { roadmap: 1 } : { resume }),
    },
    harness.context,
  ).catch((caught: unknown) => caught);
}

/** Starts "A portal", gets "Who uses it?", sends "Patients" and stops it in the terminal. */
async function stoppedInTerminal(
  root: string,
  rules: FakeClaudeRule[] = [{ message: "Who uses it?" }, { hang: true }],
) {
  const harness = agentHarness({ rules });
  inputMock.mockResolvedValueOnce("A portal").mockResolvedValueOnce("Patients");
  const first = planInTerminal(root, harness);
  // The turn for "Patients" is stopped after Claude Code wrote the message, as it does when the turn starts.
  await vi.waitFor(async () => {
    expect(harness.calls()).toHaveLength(2);
    expect(await isWritten(root, "Patients")).toBe(true);
  }, SPAWN_WAIT);
  return {
    harness,
    stop: async () => {
      harness.controller.abort();
      await first;
    },
  };
}

/** Claude Code takes the session with plan_resume, as `claude` with luseen's MCP server does. */
async function resumeInClaudeCode(root: string): Promise<void> {
  const quiet = { write: () => true };
  const server = await createProjectServer(
    { dir: root, approver: "user" },
    {
      reporter: createReporter({
        quiet: true,
        debug: false,
        color: "never",
        environment: {},
        stdout: quiet,
        stderr: quiet,
      }),
      environment: process.env,
      signal: new AbortController().signal,
      version: "0.1.0",
    },
  );
  const client = new Client({ name: "test", version: "1.0.0" }, { capabilities: {} });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await server.connect(serverSide);
  await client.connect(clientSide);
  const resumed = await client.callTool({ name: "plan_resume", arguments: { planId: "plan-1" } });
  expect(resumed.isError).not.toBe(true);
  await client.close();
}

const line = (type: string, content: unknown, withTime = true) =>
  `${JSON.stringify({ type, ...(withTime ? { timestamp: new Date().toISOString() } : {}), message: { role: type, content } })}\n`;

async function transcriptOf(root: string): Promise<string> {
  const session = await openPlanStore(root).read("plan-1");
  const file = session?.transcriptPath ?? "";
  expect(existsSync(file)).toBe(true);
  return file;
}

/** In Claude Code: the PM answers "Patients", and the user and PM exchange one more message. */
async function answeredInClaudeCode(root: string, withTime = true): Promise<void> {
  const file = await transcriptOf(root);
  appendFileSync(file, line("assistant", [{ type: "text", text: "Patients, noted. Anyone else?" }], withTime));
  appendFileSync(file, line("user", "Staff too", withTime));
  appendFileSync(file, line("assistant", [{ type: "text", text: "Staff, noted." }], withTime));
}

/** Claude Code has exited: its hold is on a process that's no longer running. */
async function claudeCodeExited(root: string): Promise<void> {
  await openPlanStore(root).update("plan-1", (current) => ({
    save: { ...current, holder: { place: "claude-code", pid: 2 ** 30 } },
    value: undefined,
  }));
}

const count = (text: string, part: string) => text.split(part).length - 1;

/** Whether Claude Code has written the user's message `text` to plan-1's transcript. */
async function isWritten(root: string, text: string): Promise<boolean> {
  const file = (await openPlanStore(root).read("plan-1"))?.transcriptPath ?? "";
  if (!existsSync(file)) return false;
  return readFileSync(file, "utf8")
    .split("\n")
    .filter(Boolean)
    .some((entry) => {
      const parsed = JSON.parse(entry) as { type: string; message: { content: unknown } };
      return parsed.type === "user" && parsed.message.content === text;
    });
}

describe("QA run 8: TC-PLAN-073", () => {
  it(
    "TC-PLAN-073 (terminal): a turn stopped in the terminal and answered in Claude Code isn't asked again on --resume",
    async () => {
      const root = project();
      const { harness, stop } = await stoppedInTerminal(root);
      await stop();
      await resumeInClaudeCode(root);
      await answeredInClaudeCode(root);
      await claudeCodeExited(root);

      const again = agentHarness({
        rules: [{ message: "Should not be called" }],
        env: { HOME: harness.environment.HOME },
      });
      inputMock.mockRejectedValueOnce(new Error("stop here"));
      await planInTerminal(root, again, "plan-1");
      expect(again.calls()).toEqual([]);
      const record = await openPlanStore(root).read("plan-1");
      expect(record?.isAwaitingReply).toBe(false);
      expect(record?.unansweredMessage).toBeNull();
      expect(record?.turnStartedAt).toBeNull();
      const history = again.output.err;
      expect(count(history, "You › Patients"), history).toBe(1);
      expect(count(history, "You › Staff too"), history).toBe(1);
      expect(count(history, "You › A portal"), history).toBe(1);
      expect(history).toContain("PM › Staff, noted.");
      expect(history).not.toContain("Your last turn was stopped");
      // The newest message shown is the PM's last reply, not the old "Patients".
      expect(history.lastIndexOf("You › Patients")).toBeLessThan(history.indexOf("PM › Patients, noted."));
    },
    SLOW,
  );
});

describe("QA run 8: probes around answered turns", () => {
  it(
    "FR-PLAN-014 QA: a turn stopped after the PM wrote only a lead-in and a tool call has no complete reply, so --resume asks again",
    async () => {
      const root = project();
      const { harness, stop } = await stoppedInTerminal(root);
      await vi.waitFor(async () => {
        expect(readFileSync(await transcriptOf(root), "utf8")).toContain("Patients");
      }, SPAWN_WAIT);
      const file = await transcriptOf(root);
      // Claude Code writes each block as it comes: a lead-in text, then the tool call it was running when stopped.
      appendFileSync(file, line("assistant", [{ type: "text", text: "Let me look at the specs first." }]));
      appendFileSync(file, line("assistant", [{ type: "tool_use", id: "r", name: "Read", input: { file_path: "a" } }]));
      await stop();

      const again = agentHarness({ rules: [{ message: "Patients, noted." }], env: { HOME: harness.environment.HOME } });
      inputMock.mockRejectedValueOnce(new Error("stop here"));
      await planInTerminal(root, again, "plan-1");
      // FR-PLAN-014: the transcript has "Patients", so it's asked again without repeating it.
      expect(again.calls().map((call) => call.prompt)).toEqual([answerLastMessage(null)]);
    },
    SLOW,
  );

  it(
    "FR-PLAN-031 QA: the terminal's resumed history shows a repeated message stopped before Claude wrote it",
    async () => {
      const root = project();
      const harness = agentHarness({
        rules: [{ message: "Web?" }, { message: "Mobile too?" }, { hang: true, beforeTranscript: true }],
      });
      inputMock.mockResolvedValueOnce("A portal").mockResolvedValueOnce("Yes").mockResolvedValueOnce("Yes");
      const first = planInTerminal(root, harness);
      await vi.waitFor(() => {
        expect(harness.calls()).toHaveLength(3);
      }, SPAWN_WAIT);
      harness.controller.abort();
      await first;
      const again = agentHarness({ rules: [{ hang: true }], env: { HOME: harness.environment.HOME } });
      const resumed = planInTerminal(root, again, "plan-1");
      await vi.waitFor(() => {
        expect(again.calls()).toHaveLength(1);
      }, SPAWN_WAIT);
      again.controller.abort();
      await resumed;
      expect(again.calls()[0]?.prompt).toBe(answerLastMessage("Yes"));
      const history = again.output.err;
      expect(count(history, "You › Yes"), history).toBe(2);
      expect(history.lastIndexOf("You › Yes")).toBeGreaterThan(history.indexOf("PM › Mobile too?"));
    },
    SLOW,
  );

  it(
    "FR-PLAN-031 QA (probe, unspecified): a session answered in Claude Code whose transcript lines have no timestamps",
    async () => {
      const root = project();
      const { harness, stop } = await stoppedInTerminal(root);
      await stop();
      await resumeInClaudeCode(root);
      await answeredInClaudeCode(root, false);
      await claudeCodeExited(root);
      const again = agentHarness({ rules: [{ message: "Noted." }], env: { HOME: harness.environment.HOME } });
      inputMock.mockRejectedValueOnce(new Error("stop here"));
      const outcome = await planInTerminal(root, again, "plan-1");
      // Recorded for the report: no timestamps means luseen can't tell the turn was answered.
      console.log(
        "QA probe, no timestamps:",
        JSON.stringify({ prompts: again.calls().map((call) => call.prompt), outcome: String(outcome) }),
      );
      expect(count(again.output.err, "You › Staff too")).toBe(1);
    },
    SLOW,
  );
});

/** A lead-in the PM wrote before it was stopped, optionally followed by the tool call it was running. */
async function leadInWritten(root: string, withToolCall: boolean): Promise<void> {
  await vi.waitFor(async () => {
    expect(readFileSync(await transcriptOf(root), "utf8")).toContain("Patients");
  }, SPAWN_WAIT);
  const file = await transcriptOf(root);
  appendFileSync(file, line("assistant", [{ type: "text", text: "Let me look at the specs first." }]));
  if (withToolCall)
    appendFileSync(file, line("assistant", [{ type: "tool_use", id: "r", name: "Read", input: { file_path: "a" } }]));
}

/** An ISO time `ms` from now, written with a +01:00 offset instead of Z. */
function offsetTime(ms: number): string {
  const shifted = new Date(Date.now() + ms + 60 * 60 * 1000).toISOString();
  return `${shifted.slice(0, -1)}+01:00`;
}

describe("QA run 9: TC-PLAN-074", () => {
  it(
    'TC-PLAN-074 (terminal): a turn stopped after a lead-in and a tool call is asked again without repeating "Patients", which the transcript has, and the history shows it once',
    async () => {
      const root = project();
      const { harness, stop } = await stoppedInTerminal(root);
      await leadInWritten(root, true);
      await stop();

      const again = agentHarness({ rules: [{ hang: true }], env: { HOME: harness.environment.HOME } });
      const resumed = planInTerminal(root, again, "plan-1");
      await vi.waitFor(() => {
        expect(again.calls()).toHaveLength(1);
      }, SPAWN_WAIT);
      again.controller.abort();
      await resumed;
      // FR-PLAN-014: Claude Code wrote "Patients" before the stop, so the request doesn't repeat it.
      expect(again.calls()[0]?.prompt).toBe(answerLastMessage(null));
      const history = again.output.err;
      expect(count(history, "You › Patients"), history).toBe(1);
    },
    SLOW,
  );
});

describe("QA run 9: probes around the answered rule", () => {
  it(
    "FR-PLAN-014 QA (probe): a turn stopped after only a lead-in, with no tool call, on --resume",
    async () => {
      const root = project();
      const { harness, stop } = await stoppedInTerminal(root);
      await leadInWritten(root, false);
      await stop();
      const again = agentHarness({ rules: [{ message: "Noted." }], env: { HOME: harness.environment.HOME } });
      inputMock.mockRejectedValueOnce(new Error("stop here"));
      await planInTerminal(root, again, "plan-1");
      console.log(
        "QA probe, lead-in only:",
        JSON.stringify({
          prompts: again.calls().map((call) => call.prompt),
          patientsShown: count(again.output.err, "You › Patients"),
        }),
      );
      expect(count(again.output.err, "You › Patients")).toBe(1);
    },
    SLOW,
  );

  it(
    "FR-PLAN-014 QA: entries with no time never count, so a turn answered in Claude Code without timestamps is asked again",
    async () => {
      const root = project();
      const { harness, stop } = await stoppedInTerminal(root);
      await stop();
      await resumeInClaudeCode(root);
      await answeredInClaudeCode(root, false);
      await claudeCodeExited(root);
      const again = agentHarness({ rules: [{ hang: true }], env: { HOME: harness.environment.HOME } });
      const resumed = planInTerminal(root, again, "plan-1");
      await vi.waitFor(() => {
        expect(again.calls()).toHaveLength(1);
      }, SPAWN_WAIT);
      again.controller.abort();
      await resumed;
      // FR-PLAN-014: "Patients" was written, with its time, after the turn started, so it isn't repeated.
      expect(again.calls()[0]?.prompt).toBe(answerLastMessage(null));
      console.log(
        "QA probe, no timestamps history:",
        JSON.stringify(again.output.err.split("\n").filter((l) => l.includes("›"))),
      );
    },
    SLOW,
  );

  it(
    "FR-PLAN-014 QA: a turn answered in Claude Code with +01:00 timestamps isn't asked again",
    async () => {
      const root = project();
      const { harness, stop } = await stoppedInTerminal(root);
      await stop();
      await resumeInClaudeCode(root);
      const file = await transcriptOf(root);
      const at = (ms: number, type: string, content: unknown) =>
        `${JSON.stringify({ type, timestamp: offsetTime(ms), message: { role: type, content } })}\n`;
      appendFileSync(file, at(1_000, "assistant", [{ type: "text", text: "Patients, noted." }]));
      await claudeCodeExited(root);
      const again = agentHarness({
        rules: [{ message: "Should not be called" }],
        env: { HOME: harness.environment.HOME },
      });
      inputMock.mockRejectedValueOnce(new Error("stop here"));
      await planInTerminal(root, again, "plan-1");
      expect(again.calls()).toEqual([]);
      expect((await openPlanStore(root).read("plan-1"))?.isAwaitingReply).toBe(false);
      expect(count(again.output.err, "You › Patients")).toBe(1);
    },
    SLOW,
  );
});
