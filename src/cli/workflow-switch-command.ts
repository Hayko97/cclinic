/** Turning luseen's workflow off and on: `luseen enable`, `luseen disable` and their task versions (FR-CLI-041). */
import { existsSync } from "node:fs";
import { readWorkSince, type GitOptions } from "../adapters/git/git-repository.js";
import { projectPaths } from "../adapters/storage/document-store.js";
import { readProjectSettings, writeWorkflowSwitch } from "../adapters/storage/project-settings.js";
import { openWorkflowStore } from "../adapters/storage/workflow-store.js";
import { newlyTouchedFiles, withFiles } from "../core/change-files.js";
import { SettingsFileError, UsageError } from "../core/errors.js";
import type { WorkflowSwitch } from "../core/tasks.js";
import { isOpenChange, type WorkflowState } from "../core/workflow.js";
import { switchedText, withoutSwitchOffQuestion, withPausedFiles } from "../core/workflow-switch.js";
import type { CommandContext } from "./command-context.js";
import { projectFolder } from "./tasks-command.js";

export interface ProjectSwitch {
  readonly isChanged: boolean;
  /** The change kept as it was while the workflow is off (FR-MCP-078). */
  readonly pausedChange: WorkflowState | undefined;
}

/**
 * FR-MCP-075, FR-MCP-078: sets the project's switch. Turning it off first records the open change's own files, so
 * they stay its own; turning it on counts what was made uncommitted meanwhile as belonging to no change.
 */
export async function switchProject(target: string, workflow: WorkflowSwitch, git: GitOptions): Promise<ProjectSwitch> {
  const settings = await readProjectSettings(projectPaths(target, undefined).tool);
  // FR-MCP-075: a file that can't be used means nothing is written, the change's state included.
  if (settings.values === null) throw new SettingsFileError(`${settings.problem ?? ""} Nothing was changed.`.trim());
  const store = openWorkflowStore(target);
  const open = (await store.list()).find(isOpenChange);
  const work = open === undefined ? undefined : await readWorkSince(target, open.baseCommit, git);
  if (open !== undefined && workflow === "off") {
    const others = [...(await store.list()), ...(await store.listEnded())];
    const isRecorded = work !== undefined && settings.workflow === "on";
    await store.updateOpen((state) =>
      withoutSwitchOffQuestion(
        isRecorded ? withFiles(state, newlyTouchedFiles(state, work.uncommittedFiles, others)) : state,
      ),
    );
  }
  const { isChanged } = await writeWorkflowSwitch(projectPaths(target, undefined).tool, workflow);
  if (open !== undefined && work !== undefined && workflow === "on" && isChanged)
    await store.updateOpen((state) => withPausedFiles(state, work.uncommittedFiles));
  return { isChanged, pausedChange: open };
}

/** FR-CLI-041, FR-CLI-042 */
export async function runSwitchCommand(
  workflow: WorkflowSwitch,
  options: { readonly dir?: string; readonly json?: boolean },
  context: CommandContext,
): Promise<void> {
  const target = await projectFolder(options.dir);
  if (!existsSync(projectPaths(target, undefined).out))
    throw new UsageError("luseen isn't set up in this folder. Set it up first with: luseen");
  const { isChanged, pausedChange } = await switchProject(target, workflow, { environment: context.environment });
  const paused = workflow === "off" ? pausedChange : undefined;
  const lines = [
    switchedText("this project", workflow, isChanged),
    ...(paused === undefined
      ? []
      : [
          `Change ${paused.key} is paused at the ${paused.step} step. It resumes there when the workflow is turned back on.`,
        ]),
  ];
  context.reporter.result(
    options.json === true
      ? JSON.stringify({
          status: "success",
          workflow,
          isChanged,
          pausedChange: paused === undefined ? null : { key: paused.key, step: paused.step, taskId: paused.taskId },
        })
      : lines.join("\n"),
  );
}
