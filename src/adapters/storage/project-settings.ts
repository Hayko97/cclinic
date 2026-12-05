/** The project's `.luseen/settings.json`, which holds the workflow switch (mcp-server FR-MCP-075). */
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { SETTINGS_FILE, TOOL_FOLDER_NAME } from "../../core/constants/paths.js";
import { JSON_INDENT } from "../../core/constants/terminal.js";
import { SettingsFileError } from "../../core/errors.js";
import type { WorkflowSwitch } from "../../core/tasks.js";
import { parseProjectSettings, type ProjectSettings } from "../../core/workflow-switch.js";

/** The file as the user would name it, relative to the project. */
const SHOWN_FILE = `${TOOL_FOLDER_NAME}/${SETTINGS_FILE}`;

export async function readProjectSettings(toolFolder: string): Promise<ProjectSettings> {
  let text: string | undefined;
  try {
    text = await readFile(path.join(toolFolder, SETTINGS_FILE), "utf8");
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== "ENOENT")
      return { workflow: "on", values: null, problem: `${SHOWN_FILE} can't be read (${code ?? String(error)}).` };
  }
  return parseProjectSettings(text, SHOWN_FILE);
}

/** FR-MCP-075: sets the switch, keeping every other key; writes nothing when it's already set. */
export async function writeWorkflowSwitch(
  toolFolder: string,
  workflow: WorkflowSwitch,
): Promise<{ readonly isChanged: boolean }> {
  const settings = await readProjectSettings(toolFolder);
  if (settings.values === null) throw new SettingsFileError(`${settings.problem ?? SHOWN_FILE} Nothing was changed.`);
  if (settings.workflow === workflow) return { isChanged: false };
  const file = path.join(toolFolder, SETTINGS_FILE);
  const temporary = `${file}.${process.pid}.tmp`;
  await mkdir(toolFolder, { recursive: true });
  try {
    await writeFile(temporary, `${JSON.stringify({ ...settings.values, workflow }, null, JSON_INDENT)}\n`);
    await rename(temporary, file);
  } catch (error) {
    await rm(temporary, { force: true });
    throw error;
  }
  return { isChanged: true };
}
