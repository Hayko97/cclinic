/** Which files each change touched, and the uncommitted work by change (mcp-server FR-MCP-064 to FR-MCP-068). */
import { z } from "zod";
import { UNCOMMITTED_LIST_LIMITS, WORKFLOW_FOLDER } from "./constants/workflow.js";
import type { TaskInput } from "./tasks.js";
import { answerChoices, isOpenChange, type Question, type WorkflowState } from "./workflow.js";

const ELLIPSIS = "…";
const PARENT = "..";

/** The file a Claude Code file tool edited, from its hook input (FR-MCP-064). */
export const editedFileInputSchema = z.union([
  z.object({ file_path: z.string().min(1) }).transform((input) => input.file_path),
  z.object({ notebook_path: z.string().min(1) }).transform((input) => input.notebook_path),
]);

/** FR-MCP-064: a path relative to the project that a change may record: inside it, and not luseen's own state. */
export function isTrackableFile(file: string): boolean {
  if (file === "" || file.startsWith("/") || /^[A-Za-z]:/.test(file) || file.includes("\\")) return false;
  const parts = file.split("/").filter((part) => part !== "" && part !== ".");
  if (parts.length === 0 || parts.includes(PARENT)) return false;
  const normal = parts.join("/");
  return normal !== WORKFLOW_FOLDER && !normal.startsWith(`${WORKFLOW_FOLDER}/`);
}

/** FR-MCP-064: the change with `files` added, sorted and without duplicates; the same state when none is new. */
export function withFiles(state: WorkflowState, files: readonly string[]): WorkflowState {
  const known = new Set(state.files);
  const added = files.filter((file) => isTrackableFile(file) && !known.has(file));
  if (added.length === 0) return state;
  return { ...state, files: [...new Set([...state.files, ...added])].sort() };
}

/**
 * FR-MCP-064 (b): uncommitted files the open change made: not uncommitted when it started, and not another kept
 * change's. A change saved before `filesAtStart` existed can't tell, so it takes none this way.
 */
export function newlyTouchedFiles(
  state: WorkflowState,
  uncommitted: readonly string[],
  others: readonly WorkflowState[],
): string[] {
  if (state.filesAtStart === null) return [];
  const atStart = new Set(state.filesAtStart);
  const othersFiles = new Set(
    others
      .filter((other) => other.key !== state.key || other.startedAt !== state.startedAt)
      .flatMap((other) => other.files),
  );
  return uncommitted.filter((file) => !atStart.has(file) && !othersFiles.has(file));
}

export function ownUncommittedFiles(state: WorkflowState, uncommitted: readonly string[]): string[] {
  const own = new Set(state.files);
  return uncommitted.filter((file) => own.has(file));
}

/**
 * FR-MCP-050: whether nothing of the change's is left uncommitted. A change with no recorded files needs a tree
 * with no uncommitted change at all, as before.
 */
export function isOwnWorkCommitted(state: WorkflowState, uncommitted: readonly string[]): boolean {
  return state.files.length === 0 ? uncommitted.length === 0 : ownUncommittedFiles(state, uncommitted).length === 0;
}

function cappedList(files: readonly string[], max: number): string {
  if (files.length <= max) return files.join(", ");
  return `${files.slice(0, max).join(", ")} ${ELLIPSIS} and ${files.length - max} more`;
}

/** FR-MCP-067: what to do with the open change's own uncommitted files before a new change starts. */
export function endFilesQuestion(state: WorkflowState, ownFiles: readonly string[]): Question {
  const answers = state.taskId === null ? ["commit", "task", "yes", "no"] : ["commit", "yes", "no"];
  const question = `Change ${state.key} is still open (${state.step}, ${state.status}), with ${ownFiles.length} uncommitted files of its own: ${cappedList(ownFiles, UNCOMMITTED_LIST_LIMITS.questionFiles)}. What should happen to them?`;
  return { question, answers, choices: answerChoices({ kind: "end-files", gate: null }, answers) };
}

function lastResults(state: WorkflowState): string {
  const qa = state.qaRuns.at(-1);
  const review = state.reviews.at(-1);
  return [
    `QA: ${qa === undefined ? "none" : qa.passed ? "the last run passed" : "the last run failed"}`,
    `code review: ${review?.verdict ?? "none"}`,
  ].join(", ");
}

/** FR-MCP-067: the task that records an open change left to finish later. */
export function taskForOpenChange(state: WorkflowState, ownFiles: readonly string[]): TaskInput {
  const listed = ownFiles.slice(0, UNCOMMITTED_LIST_LIMITS.taskFiles);
  const more = ownFiles.length - listed.length;
  return {
    title: `Finish the ${state.spec} change left open at ${state.step}`,
    description: [
      `Change ${state.key} was left open at "${state.step}" (${state.status}); ${lastResults(state)}.`,
      `Uncommitted files (${ownFiles.length}):`,
      ...listed.map((file) => `- ${file}`),
      ...(more > 0 ? [`${ELLIPSIS} and ${more} more`] : []),
    ].join("\n"),
    spec: state.spec,
  };
}

/** FR-MCP-068: notes for the files to commit that another kept change touched too. */
export function sharedFileNotes(
  state: WorkflowState,
  files: readonly string[],
  others: readonly WorkflowState[],
): string[] {
  return files.flatMap((file) => {
    const other = others.find(
      (item) => (item.key !== state.key || item.startedAt !== state.startedAt) && item.files.includes(file),
    );
    return other === undefined
      ? []
      : [`${file} also holds work of ${other.key}: stage only this change's part, or ask the user.`];
  });
}

export interface UncommittedChange {
  readonly name: string;
  readonly taskId: number | null;
  readonly taskTitle: string | null;
  readonly spec: string;
  readonly status: WorkflowState["status"];
  readonly step: WorkflowState["step"];
  readonly state: string;
  readonly reason: string | null;
  readonly lastQaPassed: boolean | null;
  readonly lastReviewVerdict: string | null;
  readonly approval: string | null;
  readonly files: readonly string[];
  readonly fileCount: number;
}

export interface UncommittedReport {
  readonly changes: readonly UncommittedChange[];
  readonly unattributed: readonly string[];
  readonly unattributedCount: number;
  readonly total: number;
  /** One line per change, then one for the files of no change, for the tool's text message. */
  readonly lines: readonly string[];
}

function changeState(state: WorkflowState): string {
  const approval = state.decisions.findLast((decision) => decision.gate === "G5")?.answer;
  if (state.status === "stopped") return `stopped at ${state.step}`;
  if (isOpenChange(state)) return approval === "approve" ? "approved, not committed" : `open at ${state.step}`;
  return approval === "approve" ? "approved, not committed" : `ended at ${state.step}, not committed`;
}

/**
 * FR-MCP-065: the uncommitted files grouped by the kept change whose files hold them, newest first, and those no
 * change holds.
 */
export function reportUncommitted(
  states: readonly WorkflowState[],
  uncommitted: readonly string[],
  taskTitle: (taskId: number) => string | undefined,
): UncommittedReport {
  const limit = UNCOMMITTED_LIST_LIMITS.reportFiles;
  const newestFirst = [...states].sort((first, second) => second.startedAt.localeCompare(first.startedAt));
  const changes = newestFirst.flatMap((state): UncommittedChange[] => {
    const files = ownUncommittedFiles(state, uncommitted);
    if (files.length === 0) return [];
    const title = state.taskId === null ? null : (taskTitle(state.taskId) ?? null);
    return [
      {
        name: state.key,
        taskId: state.taskId,
        taskTitle: title,
        spec: state.spec,
        status: state.status,
        step: state.step,
        state: changeState(state),
        reason: state.reason,
        lastQaPassed: state.qaRuns.at(-1)?.passed ?? null,
        lastReviewVerdict: state.reviews.at(-1)?.verdict ?? null,
        approval: state.decisions.findLast((decision) => decision.gate === "G5")?.answer ?? null,
        files: files.slice(0, limit),
        fileCount: files.length,
      },
    ];
  });
  const held = new Set(states.flatMap((state) => state.files));
  const unattributed = uncommitted.filter((file) => !held.has(file));
  const lines = [
    ...changes.map(
      (change) =>
        `${change.name} (${change.taskTitle ?? change.spec}): ${change.state}, ${change.fileCount} files uncommitted`,
    ),
    ...(unattributed.length === 0 ? [] : [`${unattributed.length} uncommitted files belong to no change`]),
  ];
  return {
    changes,
    unattributed: unattributed.slice(0, limit),
    unattributedCount: unattributed.length,
    total: uncommitted.length,
    lines,
  };
}
