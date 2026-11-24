import { describe, expect, it } from "vitest";
import {
  answerLastMessage,
  newPlanSession,
  NUDGE_MESSAGE,
  PROPOSAL_NO_LONGER_FITS,
  PROPOSE_NOW_MESSAGE,
  type PlanSession,
} from "../core/planning.js";
import {
  answersToSend,
  newTurnCount,
  pickAnswers,
  resumeMessage,
  runTurn,
  type DecisionPorts,
  type PlanRecords,
  type TurnPorts,
} from "./planning-session.js";

const NOW = "2026-11-15T10:00:00.000Z";

function memoryRecords(first: PlanSession): PlanRecords {
  const sessions = new Map([[first.id, first]]);
  return {
    list: () => Promise.resolve({ sessions: [...sessions.values()], problems: [] }),
    read: (id) => Promise.resolve(sessions.get(id)),
    create: (make) => {
      const made = make(`plan-${sessions.size + 1}`);
      sessions.set(made.id, made);
      return Promise.resolve(made);
    },
    update: (id, decide) => {
      const current = sessions.get(id);
      if (current === undefined) throw new Error(`no ${id}`);
      const { save, value } = decide(current);
      if (save !== undefined) sessions.set(id, save);
      return Promise.resolve(value);
    },
    deleteAttachments: () => Promise.resolve(),
  };
}

/** A task proposal for milestone 999 of roadmap 1, which doesn't exist, so it no longer fits. */
function staleSession(): PlanSession {
  return {
    ...newPlanSession({
      id: "plan-1",
      target: { kind: "task", roadmapId: 1 },
      summary: "Login task",
      holder: { place: "gui", pid: 1 },
      claudeSessionId: "claude-1",
      transcriptPath: "/transcript.jsonl",
      now: NOW,
    }),
    proposal: {
      kind: "task",
      proposal: {
        task: { title: "Login", description: "Log in", spec: null, dependsOn: [] },
        milestoneId: 999,
        openQuestions: [],
      },
      proposedAt: NOW,
    },
  };
}

function ports(records: PlanRecords): DecisionPorts & TurnPorts {
  return {
    records,
    readContext: () => ({ overview: { roadmaps: [], unassigned: [] }, tasks: [] }),
    save: () => "saved",
    now: () => NOW,
    callPm: () => Promise.resolve("Fixed."),
    isStarted: () => Promise.resolve(true),
    isAnswered: () => Promise.resolve(false),
    isWritten: () => Promise.resolve(true),
  };
}

const FIRST = { skill: "pm", overview: { roadmaps: [], unassigned: [] }, overviewPath: "o.md", specsListPath: "s.md" };

describe("a proposal that no longer fits", () => {
  it("TC-PLAN-079: is taken away only by the turn that tells the PM, so a resume dropped before sending loses nothing", async () => {
    const records = memoryRecords(staleSession());
    const both = ports(records);
    // An open overtaken by a newer choice works out the note but never sends it.
    const dropped = await resumeMessage(both, "plan-1", FIRST);
    expect(dropped?.startsWith(PROPOSAL_NO_LONGER_FITS)).toBe(true);
    expect((await records.read("plan-1"))?.proposal).not.toBeNull();
    // Opened again, the PM is still told.
    const sent = await resumeMessage(both, "plan-1", FIRST);
    expect(sent).toBe(dropped);
    await runTurn(both, "plan-1", sent ?? "", newTurnCount());
    expect((await records.read("plan-1"))?.proposal).toBeNull();
  });
});

describe("waiting questions", () => {
  const asked = (): PlanSession => ({
    ...staleSession(),
    proposal: null,
    questions: {
      questions: [
        {
          header: "Platform",
          question: "Where?",
          multiSelect: false,
          options: [
            { label: "Web", description: "" },
            { label: "Mobile", description: "" },
          ],
        },
      ],
      answers: [null],
      askedAt: NOW,
    },
  });

  it("QA (FR-PLAN-063): luseen's own requests to reply or fix the proposal keep them; the user's messages clear them", async () => {
    for (const note of [NUDGE_MESSAGE, answerLastMessage(null), `${PROPOSAL_NO_LONGER_FITS}\n- gone`]) {
      const records = memoryRecords(asked());
      await runTurn(ports(records), "plan-1", note, newTurnCount());
      expect((await records.read("plan-1"))?.questions, note.slice(0, 30)).not.toBeNull();
    }
    for (const message of ["Platform: Web", "Let's talk", PROPOSE_NOW_MESSAGE]) {
      const records = memoryRecords(asked());
      await runTurn(ports(records), "plan-1", message, newTurnCount());
      expect((await records.read("plan-1"))?.questions, message).toBeNull();
    }
  });

  it("TC-PLAN-068: picks are kept per question; a wrong count or a wrong option is refused; answers need every question", async () => {
    const records = memoryRecords(asked());
    const both = ports(records);
    await pickAnswers(both, "plan-1", [{ options: ["Web"] }]);
    expect((await records.read("plan-1"))?.questions?.answers).toEqual([{ options: ["Web"] }]);
    await expect(pickAnswers(both, "plan-1", [])).rejects.toThrow("each of the 1 questions");
    await expect(pickAnswers(both, "plan-1", [{ options: ["Tablet"] }])).rejects.toThrow("isn't one of its options");
    expect(await answersToSend(both, "plan-1", [{ options: ["Mobile"] }])).toBe("Platform: Mobile");
    await expect(answersToSend(both, "plan-1", [null])).rejects.toThrow("choose an answer");
  });
});
