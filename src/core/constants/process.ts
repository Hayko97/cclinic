/** Values for `luseen process` and the process pane (spec: process-pane). */
export const PROCESS_SNAPSHOT_VERSION = 1;
export const PROCESS_COMMAND = "process";
/** FR-PANE-017: the newest events the timeline lists. */
export const TIMELINE_MAX_EVENTS = 200;
/** FR-PANE-018: the largest snapshot, as JSON. */
export const SNAPSHOT_MAX_BYTES = 524_288;
/** FR-PANE-018: what is left out at a time while a snapshot is too large. */
export const SNAPSHOT_TRIM_EVENTS = 20;
/** FR-PANE-002: the pane's plugin, next to `luseen` in the same marketplace. */
export const PANE_PLUGIN_NAME = "luseen-pane";
export const PANE_PLUGIN_FOLDER = `plugins/${PANE_PLUGIN_NAME}`;
export const PANE_PLUGIN_DESCRIPTION =
  "A live pane beside the chat that shows how luseen's agents work on each change, roadmap and planning session";
/** The pane's sources in this repository, which the build copies into its plugin. */
export const PANE_SOURCE_FOLDER = "pane";
export const PANE_SOURCE_FILES = [
  "README.md",
  "hooks/hooks.json",
  "hooks/register.tsx",
  "hooks/register.test.tsx",
  "types/index.d.ts",
];
/** The pane's sources name luseen's version as this, which the build replaces (FR-PANE-005). */
export const PANE_VERSION_PLACEHOLDER = "0.0.0-luseen-version";
/** The pane's README names the marketplace's repository as this, which the build replaces with package.json's. */
export const PANE_REPOSITORY_PLACEHOLDER = "luseen-repository-slug";
/** FR-PANE-009: column widths of `luseen process` without --json. */
export const TEXT_COLUMNS = { step: 12, state: 11, role: 9 } as const;
