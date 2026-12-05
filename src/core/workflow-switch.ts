/** Turning luseen's workflow off and on, for the project and for one task (mcp-server FR-MCP-075 to FR-MCP-081). */
import { z } from "zod";
import { WORKFLOW_SWITCHES, type WorkflowSwitch } from "./tasks.js";
import type { WorkflowState } from "./workflow.js";

/** The project's switch as read from `.luseen/settings.json`, and why the file can't be used, if it can't. */
export interface ProjectSettings {
  readonly workflow: WorkflowSwitch;
  /** Every key in the file, kept when the switch is written; null when the file can't be used. */
  readonly values: Readonly<Record<string, unknown>> | null;
  readonly problem: string | null;
}

const settingsSchema = z.record(z.string(), z.unknown());

/** FR-MCP-075: a missing file or key is `on`; a file that can't be used counts as `on`, with its problem. */
export function parseProjectSettings(text: string | undefined, file: string): ProjectSettings {
  if (text === undefined) return { workflow: "on", values: {}, problem: null };
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { workflow: "on", values: null, problem: `${file} isn't valid JSON.` };
  }
  const values = settingsSchema.safeParse(parsed);
  if (!values.success) return { workflow: "on", values: null, problem: `${file} isn't a JSON object.` };
  const workflow = values.data["workflow"];
  if (workflow === undefined) return { workflow: "on", values: values.data, problem: null };
  const known = WORKFLOW_SWITCHES.find((item) => item === workflow);
  if (known === undefined)
    return { workflow: "on", values: null, problem: `${file} has a "workflow" that isn't "on" or "off".` };
  return { workflow: known, values: values.data, problem: null };
}

export const ENABLE_HINT = "Turn it back on with `luseen enable`, the GUI's Workflow switch, or workflow_switch.";

/** FR-MCP-076: what workflow_status tells the agent while the project's workflow is off. */
export const PROJECT_OFF_MESSAGE = `luseen's workflow is off for this project. Work on the prompt directly: no spec, QA, review, preview, approval or commit steps, and no luseen question cards. ${ENABLE_HINT}`;

/** FR-MCP-077: the refusal of a workflow tool while the project's workflow is off. */
export const PROJECT_OFF_REFUSAL = `luseen's workflow is off for this project, so nothing changed. ${ENABLE_HINT}`;

/** FR-MCP-079: what task_start and workflow_begin say for a task whose workflow is off. */
export function taskOffMessage(taskId: number): string {
  return `The workflow is off for task ${taskId}: do the work directly, with no spec, QA, review, preview or approval steps, then call task_done with its ID.`;
}

/** FR-MCP-080: task_done for a task whose workflow is on, while the project's is on too. */
export function taskDoneRefusal(taskId: number): string {
  return `Task ${taskId} has the workflow on, so it becomes done only through its change, when the change is approved (G5). Nothing changed.`;
}

/** FR-MCP-081, FR-TASK-032: a task can't be turned off while a change or an automated run works on it. */
export function taskSwitchRefusal(
  taskId: number,
  openChange: { readonly key: string; readonly taskId: number | null } | undefined,
  runId: string | undefined,
): string | undefined {
  if (openChange !== undefined && openChange.taskId === taskId)
    return `Task ${taskId} is in the open change ${openChange.key}, so its workflow can't be turned off. End the change first, such as with workflow_reset.`;
  if (runId !== undefined)
    return `Task ${taskId} is being worked on by automated run ${runId}, so its workflow can't be turned off.`;
  return undefined;
}

/** FR-MCP-081, FR-CLI-041, FR-TASK-032: the reply for a switch set to `workflow`, or already at it. */
export function switchedText(what: string, workflow: WorkflowSwitch, isChanged: boolean): string {
  return isChanged ? `The workflow is ${workflow} for ${what}.` : `The workflow was already ${workflow} for ${what}.`;
}

/**
 * FR-MCP-078: when the workflow is turned back on, files made uncommitted while it was off belong to no change, so
 * they count as already uncommitted when the change started.
 */
export function withPausedFiles(state: WorkflowState, uncommitted: readonly string[]): WorkflowState {
  if (state.filesAtStart === null) return state;
  const own = new Set(state.files);
  const atStart = new Set(state.filesAtStart);
  const added = uncommitted.filter((file) => !own.has(file) && !atStart.has(file));
  return added.length === 0 ? state : { ...state, filesAtStart: [...state.filesAtStart, ...added] };
}

/** FR-MCP-081: the saved question for turning a switch off names its target, so an answer counts only for it. */
export function switchTarget(taskId: number | undefined): string {
  return taskId === undefined ? "project" : `task:${taskId}`;
}

/** Once the project's workflow is off, a saved question about turning a switch off no longer applies. */
export function withoutSwitchOffQuestion(state: WorkflowState): WorkflowState {
  return state.pending?.kind === "switch-off" ? { ...state, pending: null } : state;
}
