/**
 * QA run 10 probes for DEF-23 and DEF-24, and later runs: the user's waiting message is shown once in the terminal's
 * resumed history and isn't repeated to the PM, through lead-ins, tool calls, resumes, a message never written, and the
 * same text sent twice in a row (roadmap-planning FR-PLAN-014, FR-PLAN-031, TC-PLAN-072, TC-PLAN-074, TC-PLAN-076).
 * Tests named with "QA" assert what the spec says.
 */
import { randomUUID } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import path from "node:path";
import { text } from "@clack/prompts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openPlanStore } from "../../src/adapters/storage/plan-store.js";
import { openTaskStore } from "../../src/adapters/storage/task-store.js";
import { runPlanCommand } from "../../src/cli/plan-command.js";
import {
  answerLastMessage,
  newPlanSession,
  PROPOSAL_NO_LONGER_FITS,
  type PlanSession,
} from "../../src/core/planning.js";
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

const line = (type: string, content: unknown) =>
  `${JSON.stringify({ type, timestamp: new Date().toISOString(), message: { role: type, content } })}\n`;

async function transcriptOf(root: string): Promise<string> {
  const session = await openPlanStore(root).read("plan-1");
  const file = session?.transcriptPath ?? "";
  expect(existsSync(file)).toBe(true);
  return file;
}

/** The user lines in the transcript that hold `prompt`. */
async function promptsWritten(root: string, prompt: string): Promise<number> {
  return readFileSync(await transcriptOf(root), "utf8")
    .split("\n")
    .filter((entry) => entry.includes('"type":"user"') && entry.includes(JSON.stringify(prompt).slice(1, -1))).length;
}

/** The user lines in the transcript whose message is exactly `text`. */
async function messagesWritten(root: string, text: string): Promise<number> {
  return readFileSync(await transcriptOf(root), "utf8")
    .split("\n")
    .filter(Boolean)
    .filter((entry) => {
      const parsed = JSON.parse(entry) as { type: string; message: { content: unknown } };
      return parsed.type === "user" && parsed.message.content === text;
    }).length;
}

/** The PM writes a lead-in (and a tool call) once Claude has written `prompt` for the `times`th time. */
async function leadInAfter(root: string, prompt: string, times = 1, withToolCall = true): Promise<void> {
  await vi.waitFor(async () => {
    expect(await promptsWritten(root, prompt)).toBeGreaterThanOrEqual(times);
  }, SPAWN_WAIT);
  const file = await transcriptOf(root);
  appendFileSync(file, line("assistant", [{ type: "text", text: "Let me look at the specs first." }]));
  if (withToolCall)
    appendFileSync(file, line("assistant", [{ type: "tool_use", id: "r", name: "Read", input: { file_path: "a" } }]));
}

const count = (text: string, part: string) => text.split(part).length - 1;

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

describe("QA run 10: the waiting message in the terminal", () => {
  for (const written of [false, true]) {
    it(
      `${written ? "FR-PLAN-031 QA" : "TC-PLAN-075 (terminal)"}: "Yes" answered, "Yes" again stopped${written ? " after Claude wrote it" : " before Claude wrote it"}, --resume stopped, --resume: the history shows "You › Yes" twice`,
      async () => {
        const root = project();
        const harness = agentHarness({
          rules: [
            { message: "Is it for patients?" },
            { message: "Noted. Should staff use it too?" },
            { hang: true, beforeTranscript: !written },
          ],
        });
        inputMock.mockResolvedValueOnce("A portal").mockResolvedValueOnce("Yes").mockResolvedValueOnce("Yes");
        const first = planInTerminal(root, harness);
        await vi.waitFor(async () => {
          expect(harness.calls()).toHaveLength(3);
          if (written) expect(await messagesWritten(root, "Yes")).toBe(2);
        }, SPAWN_WAIT);
        harness.controller.abort();
        await first;

        const again = agentHarness({ rules: [{ hang: true }], env: { HOME: harness.environment.HOME } });
        const resumed = planInTerminal(root, again, "plan-1");
        await vi.waitFor(() => {
          expect(again.calls()).toHaveLength(1);
        }, SPAWN_WAIT);
        // FR-PLAN-014: the second "Yes" is repeated only when Claude Code never wrote it.
        const resumeRequest = answerLastMessage(written ? null : "Yes");
        expect(again.calls()[0]?.prompt).toBe(resumeRequest);
        expect(count(again.output.err, "You › Yes"), again.output.err).toBe(2);
        await leadInAfter(root, resumeRequest);
        again.controller.abort();
        await resumed;

        const third = agentHarness({ rules: [{ hang: true }], env: { HOME: harness.environment.HOME } });
        const resumedAgain = planInTerminal(root, third, "plan-1");
        await vi.waitFor(() => {
          expect(third.calls()).toHaveLength(1);
        }, SPAWN_WAIT);
        third.controller.abort();
        await resumedAgain;
        // The first --resume's request is in the transcript, so the second "Yes" counts as written either way.
        expect(third.calls()[0]?.prompt).toBe(answerLastMessage(null));
        expect(count(third.output.err, "You › Yes"), third.output.err).toBe(2);
        expect(third.output.err).not.toContain("Your last turn was stopped");
      },
      SLOW,
    );
  }

  it(
    'TC-PLAN-074 QA (terminal): a lead-in and a tool call, --resume with another lead-in and tool call stopped, --resume: "You › Patients" once each time',
    async () => {
      const root = project();
      const harness = agentHarness({ rules: [{ message: "Who uses it?" }, { hang: true }] });
      inputMock.mockResolvedValueOnce("A portal").mockResolvedValueOnce("Patients");
      const first = planInTerminal(root, harness);
      await vi.waitFor(() => {
        expect(harness.calls()).toHaveLength(2);
      }, SPAWN_WAIT);
      await leadInAfter(root, "Patients");
      harness.controller.abort();
      await first;

      for (let round = 0; round < 2; round += 1) {
        const again = agentHarness({ rules: [{ hang: true }], env: { HOME: harness.environment.HOME } });
        const resumed = planInTerminal(root, again, "plan-1");
        await vi.waitFor(() => {
          expect(again.calls()).toHaveLength(1);
        }, SPAWN_WAIT);
        await leadInAfter(root, answerLastMessage(null), round + 1);
        again.controller.abort();
        await resumed;
        // FR-PLAN-014: Claude Code wrote "Patients" before the first stop, so no --resume repeats it.
        expect(again.calls()[0]?.prompt).toBe(answerLastMessage(null));
        expect(count(again.output.err, "You › Patients"), `round ${round}: ${again.output.err}`).toBe(1);
      }
    },
    SLOW,
  );
});

const says = (text: string) => line("assistant", [{ type: "text", text }]);

/** A session record with the given transcript, as an older luseen left it: waiting for "Patients", with no turn time. */
async function olderSession(root: string, home: string, lines: readonly string[]): Promise<PlanSession> {
  const claudeSessionId = randomUUID();
  const folder = path.join(home, ".claude", "projects", realpathSync(root).replace(/[^a-zA-Z0-9]/g, "-"));
  mkdirSync(folder, { recursive: true });
  const file = path.join(folder, `${claudeSessionId}.jsonl`);
  writeFileSync(file, lines.join(""));
  return openPlanStore(root).create((id) => ({
    ...newPlanSession({
      id,
      target: { kind: "new-roadmap" },
      summary: "A portal",
      holder: { place: "terminal", pid: process.pid },
      claudeSessionId,
      transcriptPath: file,
      now: new Date().toISOString(),
    }),
    holder: null,
    isAwaitingReply: true,
    unansweredMessage: "Patients",
    turnStartedAt: null,
  }));
}

describe("QA run 12: the redesigned Retry (FR-PLAN-014: repeat only what the transcript doesn't have)", () => {
  it(
    'FR-PLAN-031 QA: the terminal history shows a Retry request\'s repeated message as "You › Patients", once, and no note',
    async () => {
      const root = project();
      const harness = agentHarness({ rules: [{ message: "Who uses it?" }, { hang: true, beforeTranscript: true }] });
      inputMock.mockResolvedValueOnce("A portal").mockResolvedValueOnce("Patients");
      const first = planInTerminal(root, harness);
      await vi.waitFor(() => {
        expect(harness.calls()).toHaveLength(2);
      }, SPAWN_WAIT);
      harness.controller.abort();
      await first;
      const again = agentHarness({ rules: [{ hang: true }], env: { HOME: harness.environment.HOME } });
      const resumed = planInTerminal(root, again, "plan-1");
      await vi.waitFor(async () => {
        expect(again.calls()).toHaveLength(1);
        expect(await promptsWritten(root, answerLastMessage("Patients"))).toBe(1);
      }, SPAWN_WAIT);
      expect(count(again.output.err, "You › Patients")).toBe(1);
      again.controller.abort();
      await resumed;
      const third = agentHarness({ rules: [{ hang: true }], env: { HOME: harness.environment.HOME } });
      const resumedAgain = planInTerminal(root, third, "plan-1");
      await vi.waitFor(() => {
        expect(third.calls()).toHaveLength(1);
      }, SPAWN_WAIT);
      third.controller.abort();
      await resumedAgain;
      expect(third.calls()[0]?.prompt).toBe(answerLastMessage(null));
      const history = third.output.err;
      expect(count(history, "You › Patients"), history).toBe(1);
      expect(count(history, "You › "), history).toBe(2);
      expect(history).not.toContain("Your last turn was stopped");
      expect(history).not.toContain("Asked the PM");
    },
    SLOW,
  );

  const older = [
    {
      name: "stopped after a lead-in and a tool call",
      tail: () => [
        line("user", "Patients"),
        says("Let me look."),
        line("assistant", [{ type: "tool_use", id: "r", name: "Read", input: { file_path: "a" } }]),
      ],
      repeated: null,
    },
    { name: "stopped right after Claude wrote it", tail: () => [line("user", "Patients")], repeated: null },
    { name: "never written", tail: () => [], repeated: "Patients" },
    {
      name: "never written, after a Retry request that repeated it was written and stopped",
      tail: () => [line("user", answerLastMessage("Patients"))],
      repeated: null,
    },
  ] as const;
  for (const variant of older) {
    it(
      `${variant.repeated === null ? "TC-PLAN-076" : "FR-PLAN-014 QA"}: an older record with no turnStartedAt, "Patients" ${variant.name}: --resume shows it once`,
      async () => {
        const root = project();
        const home = makeTempFolder();
        await olderSession(root, home, [line("user", "A portal"), says("Who uses it?"), ...variant.tail()]);
        const resume = async () => {
          const terminal = agentHarness({ rules: [{ hang: true }], env: { HOME: home } });
          const resumed = planInTerminal(root, terminal, "plan-1");
          await vi.waitFor(() => {
            expect(terminal.calls()).toHaveLength(1);
          }, SPAWN_WAIT);
          // The resumed turn is written, as Claude Code does, before it's stopped.
          await vi.waitFor(async () => {
            expect(await promptsWritten(root, "Your last turn was stopped")).toBeGreaterThan(0);
          }, SPAWN_WAIT);
          terminal.controller.abort();
          await resumed;
          return { prompt: terminal.calls()[0]?.prompt, history: terminal.output.err };
        };
        const first = await resume();
        expect(first.prompt).toBe(answerLastMessage(variant.repeated));
        expect.soft(count(first.history, "You › Patients"), first.history).toBe(1);
        const second = await resume();
        expect.soft(second.prompt, "second --resume").toBe(answerLastMessage(null));
        expect.soft(count(second.history, "You › Patients"), `second --resume history: ${second.history}`).toBe(1);
      },
      SLOW,
    );
  }

  it(
    'FR-PLAN-014 QA (observation): an older record with no turnStartedAt, "Patients" written and stopped after a lead-in only',
    async () => {
      const root = project();
      const home = makeTempFolder();
      await olderSession(root, home, [
        line("user", "A portal"),
        says("Who uses it?"),
        line("user", "Patients"),
        says("Let me look."),
      ]);
      const terminal = agentHarness({ rules: [{ hang: true }], env: { HOME: home } });
      const resumed = planInTerminal(root, terminal, "plan-1");
      await vi.waitFor(() => {
        expect(terminal.calls()).toHaveLength(1);
      }, SPAWN_WAIT);
      terminal.controller.abort();
      await resumed;
      process.stderr.write(
        `QA probe, older lead-in only: prompt=${JSON.stringify(terminal.calls()[0]?.prompt)} shown=${count(terminal.output.err, "You › Patients")}\n`,
      );
    },
    SLOW,
  );
});

describe("QA run 15: around the DEF-33 and DEF-34 fixes", () => {
  const proposal = {
    roadmap: { title: "Portal", goal: "Patients book visits" },
    milestones: [
      {
        title: "Booking",
        goal: "Book a visit",
        tasks: [{ key: "a", title: "Book", description: "Book a visit", spec: null, dependsOn: [] }],
      },
    ],
    openQuestions: [],
  };
  const proposing: FakeClaudeRule = {
    message: "Here's a plan.",
    tools: [{ name: "plan_propose", input: { proposal } }],
  };

  /** In the terminal: a proposal, then "Add wallets" written and stopped. */
  async function proposedInTerminal(root: string) {
    const harness = agentHarness({ rules: [proposing, { hang: true }] });
    inputMock.mockResolvedValueOnce("A portal").mockResolvedValueOnce("Add wallets");
    const first = planInTerminal(root, harness);
    await vi.waitFor(async () => {
      expect(harness.calls()).toHaveLength(2);
      expect(await messagesWritten(root, "Add wallets")).toBe(1);
    }, SPAWN_WAIT);
    harness.controller.abort();
    await first;
    expect((await openPlanStore(root).read("plan-1"))?.proposal).not.toBeNull();
    return harness;
  }

  it(
    "TC-PLAN-078 (terminal): --resume with a fitting proposal and a stopped turn answered in Claude Code starts no turn, stops waiting and keeps the proposal",
    async () => {
      const root = project();
      const harness = await proposedInTerminal(root);
      appendFileSync(await transcriptOf(root), says("Wallets added to the plan."));
      const again = agentHarness({
        rules: [{ message: "Should not be called" }],
        env: { HOME: harness.environment.HOME },
      });
      inputMock.mockRejectedValueOnce(new Error("stop here"));
      await planInTerminal(root, again, "plan-1");
      expect(again.calls()).toEqual([]);
      const record = await openPlanStore(root).read("plan-1");
      expect(record?.isAwaitingReply).toBe(false);
      expect(record?.proposal).not.toBeNull();
      expect(again.output.err).toContain("/approve");
    },
    SLOW,
  );

  it(
    "FR-PLAN-014 QA: --resume with a fitting proposal and an unanswered stopped turn asks the PM to answer, without repeating, and keeps the proposal",
    async () => {
      const root = project();
      const harness = await proposedInTerminal(root);
      const again = agentHarness({ rules: [{ hang: true }], env: { HOME: harness.environment.HOME } });
      const resumed = planInTerminal(root, again, "plan-1");
      await vi.waitFor(() => {
        expect(again.calls()).toHaveLength(1);
      }, SPAWN_WAIT);
      again.controller.abort();
      await resumed;
      expect(again.calls()[0]?.prompt).toBe(answerLastMessage(null));
      expect(count(again.output.err, "You › Add wallets"), again.output.err).toBe(1);
      expect((await openPlanStore(root).read("plan-1"))?.proposal).not.toBeNull();
    },
    SLOW,
  );
});

describe("QA run 18: a proposal that no longer fits (TC-PLAN-079)", () => {
  const staleProposal = (dependsOn: number[], milestoneId: number) => ({
    kind: "task" as const,
    proposal: {
      task: { title: "Login", description: "Log in", spec: null, dependsOn },
      milestoneId,
      openQuestions: [],
    },
    proposedAt: new Date().toISOString(),
  });

  async function taskSession(root: string, home: string, extra: Partial<PlanSession>): Promise<PlanSession> {
    const claudeSessionId = randomUUID();
    const folder = path.join(home, ".claude", "projects", realpathSync(root).replace(/[^a-zA-Z0-9]/g, "-"));
    mkdirSync(folder, { recursive: true });
    const file = path.join(folder, `${claudeSessionId}.jsonl`);
    writeFileSync(file, [line("user", "Add login"), says("Here's the task.")].join(""));
    return openPlanStore(root).create((id) => ({
      ...newPlanSession({
        id,
        target: { kind: "task", roadmapId: 1 },
        summary: "Add login",
        holder: { place: "terminal", pid: process.pid },
        claudeSessionId,
        transcriptPath: file,
        now: new Date().toISOString(),
      }),
      holder: null,
      ...extra,
    }));
  }
  it(
    "TC-PLAN-079 QA (terminal): --resume with a stale proposal sends the note, doesn't offer /approve for it, and the proposal is gone",
    async () => {
      const root = project();
      const harness = agentHarness({ rules: [{ hang: true }] });
      const session = await taskSession(root, harness.environment.HOME ?? "", { proposal: staleProposal([], 999) });
      const resumed = planInTerminal(root, harness, session.id);
      await vi.waitFor(() => {
        expect(harness.calls()).toHaveLength(1);
      }, SPAWN_WAIT);
      expect(harness.calls()[0]?.prompt.startsWith(PROPOSAL_NO_LONGER_FITS)).toBe(true);
      expect(harness.calls()[0]?.prompt).toContain("milestoneId must be one of");
      expect(harness.output.err).not.toContain("/approve to save it");
      expect((await openPlanStore(root).read(session.id))?.proposal).toBeNull();
      harness.controller.abort();
      await resumed;
      // Resumed again, the PM isn't told twice and there's still nothing to approve.
      const again = agentHarness({ rules: [{ message: "Noted." }], env: { HOME: harness.environment.HOME } });
      inputMock.mockRejectedValueOnce(new Error("stop here"));
      const outcome = await planInTerminal(root, again, session.id);
      process.stderr.write(
        `QA probe, stale resumed twice: calls ${JSON.stringify(again.calls().map((call) => call.prompt.slice(0, 60)))}, outcome ${String(outcome).slice(0, 80)}\n`,
      );
      expect(again.calls().filter((call) => call.prompt.startsWith(PROPOSAL_NO_LONGER_FITS))).toEqual([]);
      expect(again.output.err).not.toContain("/approve to save it");
    },
    SLOW,
  );
});
