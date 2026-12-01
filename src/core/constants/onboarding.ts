/** Values for `luseen install` and `luseen uninstall` (spec: onboarding). */

/** The marked section in Claude Code's user CLAUDE.md (FR-ONB-005). */
export const GLOBAL_SECTION_START = "<!-- luseen:global:start -->";
export const GLOBAL_SECTION_END = "<!-- luseen:global:end -->";
/** FR-ONB-006: the section's length limit. */
export const GLOBAL_SECTION_MAX_LINES = 60;

/** Claude Code's user files: CLAUDE.md in its config folder, and the user-scope MCP servers in `.claude.json`. */
export const CLAUDE_USER_INSTRUCTIONS_FILE = "CLAUDE.md";
export const CLAUDE_USER_SETTINGS_FILE = ".claude.json";

/** FR-ONB-004: the user-scope MCP server, run with npx so nothing depends on a global install. */
export const MCP_SCOPE = "user";
export const NPX_COMMAND = "npx";
export const NPX_YES_FLAG = "-y";
export const MCP_SUBCOMMAND = "mcp";

/** FR-ONB-002 */
export const CLAUDE_CODE_PACKAGE = "@anthropic-ai/claude-code";
export const CLAUDE_INSTALL_FIX = `npm i -g ${CLAUDE_CODE_PACKAGE}`;
export const CLAUDE_LOGIN_FIX = "claude auth login";
export const INSTALL_COMMAND = "npx luseen install";

/** A `claude mcp` command can wait on the network, so it gets longer than a probe. */
export const CLAUDE_MCP_TIMEOUT_MS = 60_000;

/** FR-ONB-007 */
export const INSTALL_NEXT_STEP =
  "Open any folder in Claude Code or the Claude desktop app, and type what you want to build.";
/** FR-ONB-009 */
export const UNINSTALL_QUESTION = "Remove luseen from Claude Code? Projects keep their own setup.";
