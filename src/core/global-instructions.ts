/** luseen's section in Claude Code's user CLAUDE.md, and its user-scope MCP server (spec: onboarding). */
import { AGENTS_FILE } from "./constants/paths.js";
import {
  GLOBAL_SECTION_END,
  GLOBAL_SECTION_START,
  INSTALL_COMMAND,
  MCP_SUBCOMMAND,
  NPX_COMMAND,
  NPX_YES_FLAG,
} from "./constants/onboarding.js";
import { luseenCommand, luseenPackage } from "./onboarding.js";

/** FR-ONB-004: the arguments of the server's command, after `npx`. */
export function mcpServerArgs(version: string): readonly string[] {
  return [NPX_YES_FLAG, luseenPackage(version), MCP_SUBCOMMAND];
}

/** FR-ONB-006: what every Claude Code session reads before a folder has its own `AGENTS.md`. */
export function renderGlobalSection(version: string): string {
  const npx = luseenCommand(version, []);
  return `${GLOBAL_SECTION_START}
## luseen

luseen runs spec-driven development in this folder through its MCP server, \`luseen\`.

**At the start of every conversation, before acting on the first prompt, call luseen's \`workflow_status\` tool**, and act on its \`setup\` field:

- **\`ready\`:** the project is set up. Follow the lifecycle in the project's \`${AGENTS_FILE}\`. Once a project has its own \`${AGENTS_FILE}\`, it takes precedence over this section.
- **\`existing\`:** the folder has code but no specs yet. The reply is \`ask-user\` with one question card: ask it exactly as given, with your question tool (AskUserQuestion), then call \`workflow_status\` again and follow its reply.
  - After "Set it up", it tells you to run \`${npx} --yes\` in the project root with your shell, in the background when your tool allows it. Report its progress lines to the user, then call \`workflow_status\` again.
  - After "Not now", work on the prompt without luseen's lifecycle, and don't ask again in this conversation.
- **\`empty\`:** the folder has nothing to analyse. Act as luseen's PM, and start a new project:
  1. Call \`plan_begin\` with the target \`new-project\`, and follow the interview instructions it returns.
  2. Interview the user with question cards, a few questions at a time, then propose the brief with \`brief_propose\`.
  3. Follow each tool reply through the specs, the first roadmap and the design system, until the setup's summary.

**After either setup**, carry on with the user's first prompt through the project's lifecycle, without asking them to repeat it. When the first prompt only described the new project, offer to start the first open task of its roadmap.

**When luseen's tools aren't available**, tell the user once that luseen's MCP server isn't connected, and that \`${INSTALL_COMMAND}\` or \`/mcp\` in Claude Code fixes it. Then work as asked.
${GLOBAL_SECTION_END}`;
}

export type SectionChange = "added" | "updated" | "unchanged";

/**
 * FR-ONB-005: the file with the section added after one blank line, or its content replaced, keeping every other
 * byte. Undefined when the markers are damaged, so the file isn't touched.
 */
export function mergeGlobalSection(
  existing: string | undefined,
  section: string,
): { readonly text: string; readonly change: SectionChange } | undefined {
  if (existing === undefined || existing === "") return { text: `${section}\n`, change: "added" };
  const start = existing.indexOf(GLOBAL_SECTION_START);
  const end = existing.indexOf(GLOBAL_SECTION_END);
  if (start === -1 && end === -1) {
    const gap = existing.endsWith("\n\n") ? "" : existing.endsWith("\n") ? "\n" : "\n\n";
    return { text: `${existing}${gap}${section}\n`, change: "added" };
  }
  if (start === -1 || end === -1 || end < start) return undefined;
  const text = `${existing.slice(0, start)}${section}${existing.slice(end + GLOBAL_SECTION_END.length)}`;
  return { text, change: text === existing ? "unchanged" : "updated" };
}

/**
 * FR-ONB-009: the file without the section and the blank line before it, or undefined when it holds no whole
 * section.
 */
export function removeGlobalSection(existing: string): string | undefined {
  const start = existing.indexOf(GLOBAL_SECTION_START);
  const end = existing.indexOf(GLOBAL_SECTION_END);
  if (start === -1 || end === -1 || end < start) return undefined;
  const before = existing.slice(0, start);
  const after = existing.slice(end + GLOBAL_SECTION_END.length).replace(/^\n/, "");
  return `${before.endsWith("\n\n") ? before.slice(0, -1) : before}${after}`;
}

/** What Claude Code runs for a user-scope MCP server, as `.claude.json` stores it. */
export interface McpServerEntry {
  readonly command: string;
  readonly args: readonly string[];
}

export type McpServerState =
  | { readonly kind: "missing" }
  | { readonly kind: "luseen"; readonly version: string }
  | { readonly kind: "foreign"; readonly command: string };

/** FR-ONB-004: whether a `luseen` server is luseen's own `npx -y luseen@<version> mcp`, and at which version. */
export function classifyMcpServer(entry: McpServerEntry | undefined): McpServerState {
  if (entry === undefined) return { kind: "missing" };
  const [flag, pinned, subcommand, ...rest] = entry.args;
  const version = /^luseen@(.+)$/.exec(pinned ?? "")?.[1];
  const isOurs =
    entry.command === NPX_COMMAND &&
    flag === NPX_YES_FLAG &&
    subcommand === MCP_SUBCOMMAND &&
    rest.length === 0 &&
    version !== undefined;
  return isOurs ? { kind: "luseen", version } : { kind: "foreign", command: describeCommand(entry) };
}

export function describeCommand(entry: McpServerEntry): string {
  return [entry.command, ...entry.args].join(" ");
}
