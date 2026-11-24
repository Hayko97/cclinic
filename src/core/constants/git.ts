/** Values for Git setup and history (FR-GIT-024). */
import {
  LEGACY_TOOL_FOLDER_NAME,
  MANAGED_INSTRUCTION_FILES,
  PRODUCT_NAME,
  SKILL_FOLDERS,
  TASKS_DB_FILES,
  TOOL_FOLDER_NAME,
} from "./paths.js";
import { MCP_CONFIG_FILE } from "./workflow.js";

export const GIT_COMMAND = "git";
export const GIT_FOLDER = ".git";
export const DEFAULT_BRANCH = "main";
export const PREFERRED_REMOTE = "origin";
export const GIT_TIMEOUT_MS = 15_000;
export const GIT_MAX_OUTPUT_BYTES = 67_108_864;

export const HISTORY_WINDOW_DAYS = 14;
export const MS_PER_DAY = 86_400_000;
export const MAX_HISTORY_COMMITS = 300;
export const MAX_HISTORY_CHARS = 100_000;

/** Commits touching only these are luseen's own output, so they aren't project changes (FR-GIT-014). */
export const HISTORY_EXCLUDED_PATHS: readonly string[] = [
  TOOL_FOLDER_NAME,
  LEGACY_TOOL_FOLDER_NAME,
  ...SKILL_FOLDERS.map((folder) => folder.slice(0, folder.indexOf("/"))),
  ...MANAGED_INSTRUCTION_FILES,
  MCP_CONFIG_FILE,
];

/** Stops a scanned repository's settings from running programs (FR-GIT-023). */
export const GIT_SAFE_ARGS: readonly string[] = [
  "--no-pager",
  "-c",
  "core.fsmonitor=false",
  "-c",
  "core.quotepath=false",
  "-c",
  "log.showSignature=false",
];

/** Set by Git hooks and similar. They would redirect commands away from the target. */
export const GIT_ENV_TO_REMOVE: readonly string[] = [
  "GIT_DIR",
  "GIT_WORK_TREE",
  "GIT_INDEX_FILE",
  "GIT_OBJECT_DIRECTORY",
  "GIT_EXTERNAL_DIFF",
];

export const REMOTE_PROVIDER_LINKS: readonly string[] = [
  "https://github.com/new",
  "https://gitlab.com/projects/new",
  "https://bitbucket.org/repo/create",
];

export const GIT_INSTALL_LINK = "https://git-scm.com/downloads";

/** `git status --porcelain` puts two status letters and a space before each path. */
export const PORCELAIN_PATH_START = 3;

/** FR-AUTO-044: the one commit luseen makes on the user's branch, when asked to commit the project. */
export const PROJECT_COMMIT_MESSAGE = "chore: commit the project for an automated run";
/** FR-AUTO-045: the line in the project's .gitignore above the files luseen keeps out of Git. */
export const LOCAL_FILES_HEADER = `# Local files, kept out of Git by ${PRODUCT_NAME}`;
/** FR-AUTO-045: the lines `.luseen/.gitignore` holds: the task database, its SQLite side files and review docs. */
export const TOOL_IGNORE_LINES: readonly string[] = [...TASKS_DB_FILES, "reviews/"];
/** Claude Code's personal settings for a project, which aren't shared. */
export const CLAUDE_LOCAL_SETTINGS_FILE = ".claude/settings.local.json";
/** Example files that file-discovery skips as secrets, but that hold no secret and are meant to be committed. */
export const ENV_TEMPLATE_NAMES: ReadonlySet<string> = new Set([".env.example", ".env.sample", ".env.template"]);
