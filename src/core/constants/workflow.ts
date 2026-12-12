/** Values for the MCP server and the change workflow it runs (spec: mcp-server). */
import { LEGACY_NAME, PRODUCT_NAME, REVIEWS_FOLDER, TASKS_DB_FILES, TOOL_FOLDER_NAME } from "./paths.js";

export const WORKFLOW_FOLDER = `${TOOL_FOLDER_NAME}/workflow`;
export const WORKFLOW_STATE_VERSION = 1;
export const WORKFLOW_PREVIEW_LOG_PREFIX = "preview-";
/** FR-MCP-050: luseen's own files, which don't count as a change's uncommitted work (automated-mode FR-AUTO-045). */
export const UNCOMMITTED_WORK_EXCLUDED_PATHS: readonly string[] = [
  WORKFLOW_FOLDER,
  ...TASKS_DB_FILES.map((file) => `${TOOL_FOLDER_NAME}/${file}`),
  REVIEWS_FOLDER,
];

/** FR-MCP-020, FR-MCP-022: QA runs and code reviews per change, before it stops. */
/** FR-MCP-071: `YYYY-MM-DD`, the start of an ISO timestamp. */
export const ISO_DATE_LENGTH = 10;
export const WORKFLOW_LIMITS = { qaRuns: 3, codeReviews: 3 } as const;

/** A start command still running after this is a long-running server, and is left running. */
export const PREVIEW_SETTLE_MS = 15_000;
/** How long an approval question waits for the user, who may be reading a spec or trying a preview (FR-MCP-028). */
export const APPROVAL_TIMEOUT_MS = 3_600_000;
export const PREVIEW_OUTPUT_MAX_CHARS = 4_000;

export const MCP_SERVER_NAME = PRODUCT_NAME;
export const MCP_CONFIG_FILE = ".mcp.json";
export const MCP_COMMAND = "mcp";
/** FR-MCP-004: the entry Claude Code reads from `.mcp.json`. */
export const MCP_SERVER_ENTRY = { command: "npx", args: [PRODUCT_NAME, MCP_COMMAND] } as const;
/** FR-MCP-044: Claude Code's project settings, where the hook that links sessions to changes goes. */
export const CLAUDE_SETTINGS_FILE = ".claude/settings.json";
export const SESSION_LINK_COMMAND = "session-link";
/** Claude Code's question card tool, whose answers the hook records (FR-MCP-059 to FR-MCP-061). */
export const ASK_USER_QUESTION_TOOL = "AskUserQuestion";
/** FR-MCP-059: the MCP client name Claude Code sends, checked with Claude Code 2.1.332. */
export const CLAUDE_MCP_CLIENT_NAME = "claude-code";
/** FR-MCP-064: Claude Code's file tools, whose edits the hook adds to the open change's files. */
export const FILE_EDIT_TOOLS: readonly string[] = ["Edit", "Write", "MultiEdit", "NotebookEdit"];
export const SESSION_LINK_HOOK = {
  matcher: [`mcp__${MCP_SERVER_NAME}__.*`, ASK_USER_QUESTION_TOOL, ...FILE_EDIT_TOOLS].join("|"),
  hooks: [{ type: "command", command: `npx ${PRODUCT_NAME} ${SESSION_LINK_COMMAND}` }],
} as const;
/** FR-MCP-060: the entries luseen wrote before card answers and before file edits, replaced while unchanged. */
export const PREVIOUS_SESSION_LINK_HOOKS = [
  {
    matcher: `mcp__${MCP_SERVER_NAME}__.*`,
    hooks: [{ type: "command", command: `npx ${PRODUCT_NAME} ${SESSION_LINK_COMMAND}` }],
  },
  {
    matcher: `mcp__${MCP_SERVER_NAME}__.*|${ASK_USER_QUESTION_TOOL}`,
    hooks: [{ type: "command", command: `npx ${PRODUCT_NAME} ${SESSION_LINK_COMMAND}` }],
  },
] as const;
/** FR-MCP-066: where ended changes are kept while their files are uncommitted, inside the workflow folder. */
export const ENDED_CHANGES_FOLDER = "ended";
/** FR-MCP-065, FR-MCP-067: how many paths the uncommitted-work report, a saved task and the end question list. */
export const UNCOMMITTED_LIST_LIMITS = { reportFiles: 30, taskFiles: 30, questionFiles: 10 } as const;
/** FR-MCP-063: keeps agents' file tools out of the workflow state. */
export const WORKFLOW_DENY_RULE = `Edit(${WORKFLOW_FOLDER}/**)`;
/** FR-CLI-034: what cclinic installed, replaced by the entries above when unchanged. */
export const LEGACY_MCP_SERVER_NAME = LEGACY_NAME;
export const LEGACY_MCP_SERVER_ENTRY = { command: "npx", args: [LEGACY_NAME, "mcp"] } as const;
export const LEGACY_SESSION_LINK_HOOK = {
  matcher: `mcp__${LEGACY_NAME}__.*`,
  hooks: [{ type: "command", command: `npx ${LEGACY_NAME} ${SESSION_LINK_COMMAND}` }],
} as const;
/** FR-MCP-045: the hook gives up after this, so it never holds up the user's session. */
export const SESSION_LINK_TIMEOUT_MS = 5_000;
/** One writer of the workflow state at a time (FR-MCP-045). */
export const STATE_LOCK_FILE = ".state.lock";
/** A save takes milliseconds, so a lock held this long was left by a process that hung or whose ID is reused. */
export const STATE_LOCK_STALE_MS = 60_000;
/** The hook stops waiting for the lock this long before its own timeout, so it can let go before it exits. */
export const SESSION_LINK_LOCK_WAIT_MS = 4_000;
/** FR-MCP-005: Codex reads servers from each developer's own config, so luseen prints this instead. */
export const CODEX_MCP_CONFIG = `[mcp_servers.${MCP_SERVER_NAME}]
command = "${MCP_SERVER_ENTRY.command}"
args = [${MCP_SERVER_ENTRY.args.map((arg) => `"${arg}"`).join(", ")}]`;

export const RESOURCE_URIS = {
  specs: "luseen://specs",
  spec: "luseen://specs/{name}",
  roadmap: "luseen://roadmap",
} as const;

/** FR-MCP-053, FR-MCP-054, FR-MCP-056, FR-MCP-058: how much an approval question shows. */
export const APPROVAL_QUESTION_LIMITS = {
  summaryChars: 1_500,
  requirementLines: 10,
  requirementChars: 80,
  fileLines: 15,
  questionChars: 4_000,
} as const;
/** FR-PANE-021: the findings a code review may record as text, besides their counts. */
export const REVIEW_ITEM_LIMITS = { maxItems: 50, maxTextChars: 500 } as const;
/** FR-PANE-019: each change's events, one JSON line each, inside the workflow folder. */
export const EVENTS_FOLDER = "events";
export const EVENTS_EXTENSION = ".jsonl";
/** FR-PANE-020: an events file stays under this; past it, its oldest half is dropped. */
export const EVENTS_MAX_BYTES = 1_048_576;
/** FR-PANE-019: an asked question is kept this short in an event. */
export const EVENT_TEXT_MAX_CHARS = 200;
