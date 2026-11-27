import { describe, expect, it } from "vitest";
import {
  endFilesQuestion,
  isOwnWorkCommitted,
  isTrackableFile,
  newlyTouchedFiles,
  reportUncommitted,
  sharedFileNotes,
  taskForOpenChange,
  withFiles,
} from "./change-files.js";
import { beginChange, stateKey, workflowStateSchema, type WorkflowState } from "./workflow.js";

const NOW = "2026-11-27T10:00:00.000Z";

function change(overrides: Partial<WorkflowState> = {}, taskId?: number): WorkflowState {
  const state = beginChange(
    { changeType: "feature", spec: "gui", ...(taskId === undefined ? {} : { taskId }) },
    { key: stateKey(taskId ?? null, "main"), approverMode: "user", now: NOW, filesAtStart: [] },
  );
  return { ...state, ...overrides };
}

describe("files a change touched (FR-MCP-064)", () => {
  it("TC-MCP-114: a state saved before the fields existed has no files and no start list", () => {
    const { files, filesAtStart, ...older } = change();
    expect([files, filesAtStart]).toEqual([[], []]);
    const parsed = workflowStateSchema.parse(older);
    expect(parsed.files).toEqual([]);
    expect(parsed.filesAtStart).toBeNull();
  });

  it("keeps only paths inside the project that aren't luseen's workflow state", () => {
    for (const file of [
      "../outside.ts",
      "/etc/passwd",
      "C:/x.ts",
      "a\\b.ts",
      "",
      ".",
      ".luseen/workflow/x.json",
      "a/../../b",
    ])
      expect(isTrackableFile(file)).toBe(false);
    for (const file of ["src/a.ts", "./b.ts", ".luseen/sdd/specs/gui/spec.md"])
      expect(isTrackableFile(file)).toBe(true);
  });

  it("adds files sorted and once, and returns the same state when nothing is new", () => {
    const state = withFiles(change(), ["b.ts", "a.ts", "b.ts", "../x.ts"]);
    expect(state.files).toEqual(["a.ts", "b.ts"]);
    expect(withFiles(state, ["a.ts"])).toBe(state);
  });

  it("takes uncommitted files that weren't uncommitted at the start and aren't another change's", () => {
    const state = change({ filesAtStart: ["a.ts"] });
    const other = change({ key: "task-3", files: ["o.ts"], startedAt: "2026-11-26T00:00:00.000Z" });
    expect(newlyTouchedFiles(state, ["a.ts", "c.ts", "o.ts"], [other, state])).toEqual(["c.ts"]);
    expect(newlyTouchedFiles(change({ filesAtStart: null }), ["c.ts"], [])).toEqual([]);
  });

  it("FR-MCP-050: counts the work committed when none of its own files is uncommitted", () => {
    expect(isOwnWorkCommitted(change({ files: ["a.ts"] }), ["z.ts"])).toBe(true);
    expect(isOwnWorkCommitted(change({ files: ["a.ts"] }), ["a.ts"])).toBe(false);
    expect(isOwnWorkCommitted(change(), ["z.ts"])).toBe(false);
    expect(isOwnWorkCommitted(change(), [])).toBe(true);
  });
});

describe("uncommitted work by change (FR-MCP-065)", () => {
  it("TC-MCP-115: groups files by change, newest first, with each state, and lists files of no change", () => {
    const ended = change({
      status: "done",
      step: "spec",
      isCommitted: false,
      files: ["x.ts"],
      startedAt: "2026-11-24T00:00:00.000Z",
    });
    const approved = change(
      {
        step: "approval",
        files: ["a.ts", "b.ts"],
        qaRuns: [{ passed: true, failures: [], at: NOW }],
        reviews: [{ verdict: "approve", findings: { blocking: 0, shouldFix: 0, nit: 0 }, at: NOW }],
        decisions: [{ gate: "G5", answer: "approve", approver: "user", notes: null, at: NOW }],
      },
      7,
    );
    const report = reportUncommitted([ended, approved], ["a.ts", "b.ts", "x.ts", "z.ts"], (id) =>
      id === 7 ? "Add login" : undefined,
    );
    expect(report.changes.map((item) => [item.name, item.files, item.state])).toEqual([
      ["task-7", ["a.ts", "b.ts"], "approved, not committed"],
      ["branch-main", ["x.ts"], "ended at spec, not committed"],
    ]);
    expect(report.changes[0]).toMatchObject({ lastQaPassed: true, lastReviewVerdict: "approve", approval: "approve" });
    expect(report.unattributed).toEqual(["z.ts"]);
    expect(report.total).toBe(4);
    expect(report.lines).toEqual([
      "task-7 (Add login): approved, not committed, 2 files uncommitted",
      "branch-main (gui): ended at spec, not committed, 1 files uncommitted",
      "1 uncommitted files belong to no change",
    ]);
  });

  it("TC-MCP-116: lists at most 30 paths of a change, with the full count", () => {
    const files = Array.from({ length: 40 }, (_, index) => `f${String(index).padStart(2, "0")}.ts`);
    const report = reportUncommitted([change({ files })], files, () => undefined);
    expect(report.changes[0]?.files).toHaveLength(30);
    expect(report.changes[0]?.fileCount).toBe(40);
    expect(report.lines).toEqual(["branch-main (gui): open at spec, 40 files uncommitted"]);
  });

  it("names a stopped change, and leaves out a change with nothing uncommitted", () => {
    const stopped = change({ status: "stopped", step: "qa", files: ["a.ts"] });
    const clean = change({ key: "task-2", files: ["c.ts"] });
    expect(reportUncommitted([stopped, clean], ["a.ts"], () => undefined).lines).toEqual([
      "branch-main (gui): stopped at qa, 1 files uncommitted",
    ]);
  });
});

describe("ending a change with its own uncommitted files (FR-MCP-067, FR-MCP-068)", () => {
  it("asks with four answers, or three when the change has a task", () => {
    const files = Array.from({ length: 12 }, (_, index) => `f${String(index)}.ts`);
    const asked = endFilesQuestion(change({ step: "qa" }), files);
    expect(asked.question).toBe(
      `Change branch-main is still open (qa, open), with 12 uncommitted files of its own: ${files.slice(0, 10).join(", ")} … and 2 more. What should happen to them?`,
    );
    expect(asked.choices.map((choice) => choice.label)).toEqual([
      "Commit its files first",
      "Save it as a task",
      "End it, leave the files",
      "Keep it",
    ]);
    expect(endFilesQuestion(change({}, 7), files).answers).toEqual(["commit", "yes", "no"]);
  });

  it("describes the saved task with the change's state and files", () => {
    const task = taskForOpenChange(change({ step: "qa", qaRuns: [{ passed: false, failures: [], at: NOW }] }), [
      "a.ts",
      "b.ts",
    ]);
    expect(task.title).toBe("Finish the gui change left open at qa");
    expect(task.spec).toBe("gui");
    expect(task.description).toContain("QA: the last run failed, code review: none");
    expect(task.description).toContain("- a.ts\n- b.ts");
  });

  it("names a file another kept change touched too", () => {
    const state = change({ files: ["a.ts", "s.ts"] });
    const other = change({ key: "task-3", files: ["s.ts"] });
    expect(sharedFileNotes(state, ["a.ts", "s.ts"], [state, other])).toEqual([
      "s.ts also holds work of task-3: stage only this change's part, or ask the user.",
    ]);
  });
});
