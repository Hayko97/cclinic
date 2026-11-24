/** Values for the local environment step (spec: local-environment). */
import { SECRET_NAMES } from "./discovery.js";
import { TOOL_FOLDER_NAME } from "./paths.js";

export const LOCAL_ENV_SKILL_NAME = "local-env";
export const ENVIRONMENT_FOLDER = `${TOOL_FOLDER_NAME}/environment`;
export const ENVIRONMENT_FILE = "environment.json";
export const ENVIRONMENT_FILE_VERSION = 1;
export const ENVIRONMENT_ALIAS_MAX_LENGTH = 63;
export const ENVIRONMENT_PART_TYPES = ["web", "ios", "android", "desktop", "cli", "library"] as const;

export const ENVIRONMENT_TIMEOUT_MS = 900_000;
export const ENVIRONMENT_MAX_BUDGET_USD = 2;

export const ENVIRONMENT_AGENT_TOOLS: readonly string[] = ["Read", "Glob", "Grep", "Write", "Edit", "Bash"];

/** The devops agent, in the plugin and in `.claude/agents/` (FR-ENV-035, FR-ENV-036). */
export const DEVOPS_AGENT_NAME = "devops";
export const DEVOPS_AGENT_TOOLS: readonly string[] = [
  "Read",
  "Glob",
  "Grep",
  "Write",
  "Edit",
  "Bash",
  "WebSearch",
  "WebFetch",
];

export const BUILD_COMMANDS: readonly string[] = [
  "cd",
  "echo",
  "sleep",
  "docker",
  "curl",
  "lsof",
  "ls",
  "node",
  "npm",
  "npx",
  "pnpm",
  "yarn",
  "bun",
  "python3",
  "pip3",
  "uv",
  "poetry",
  "cargo",
  "go",
  "make",
  "mvn",
  "gradle",
  "./gradlew",
  "dotnet",
  "bundle",
  "composer",
  "swift",
  "xcodebuild",
  "xcrun",
  "adb",
  "emulator",
  "flutter",
];

/** Writes are limited to the environment folder, so a project's own files, including Docker files, can't be edited. */
export const ENVIRONMENT_AGENT_ALLOWED_TOOLS: readonly string[] = [
  "Read",
  "Glob",
  "Grep",
  `Write(./${ENVIRONMENT_FOLDER}/**)`,
  `Edit(./${ENVIRONMENT_FOLDER}/**)`,
  ...BUILD_COMMANDS.map((command) => `Bash(${command} *)`),
];

export const SECRET_FILES: readonly string[] = [
  ".env",
  ".env.local",
  ".env.development",
  ".env.staging",
  ".env.production",
  ".env.test",
  ...SECRET_NAMES,
];

/** Claude Code runs read-only commands such as `git status` without an allow rule, so these need explicit denial. */
export const ENVIRONMENT_AGENT_DENIED_TOOLS: readonly string[] = [
  "Bash(git *)",
  "Bash(sudo *)",
  "Bash(* .env*)",
  ...SECRET_FILES.map((file) => `Read(**/${file})`),
];
