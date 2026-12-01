/** `luseen install` and `luseen uninstall`: luseen for every Claude Code session on this machine (spec: onboarding). */
import os from "node:os";
import { configFile, readSavedSettings, saveSettings } from "../adapters/config/user-config.js";
import { runGit } from "../adapters/git/git-repository.js";
import {
  addUserMcpServer,
  readUserInstructions,
  readUserMcpServer,
  removeUserMcpServer,
  userInstructionsFile,
  userSettingsFile,
  writeUserInstructions,
} from "../adapters/llm/claude-code-setup.js";
import { probeClaude } from "../adapters/llm/select-provider.js";
import { GIT_INSTALL_LINK } from "../core/constants/git.js";
import { MINIMUM_NODE } from "../core/constants/limits.js";
import {
  CLAUDE_INSTALL_FIX,
  CLAUDE_LOGIN_FIX,
  INSTALL_NEXT_STEP,
  NPX_COMMAND,
  UNINSTALL_QUESTION,
} from "../core/constants/onboarding.js";
import { ClaudeCommandError, UsageError } from "../core/errors.js";
import {
  classifyMcpServer,
  describeCommand,
  mcpServerArgs,
  mergeGlobalSection,
  removeGlobalSection,
  renderGlobalSection,
  type McpServerEntry,
  type SectionChange,
} from "../core/global-instructions.js";
import {
  DEFAULT_EFFORT,
  DEFAULT_MODEL,
  labelForEffort,
  labelForModel,
  type Effort,
  type ModelChoice,
} from "../core/models.js";
import { isSupportedNode } from "../core/node-version.js";
import type { CommandContext } from "./command-context.js";
import { askToConfirm, chooseEffort, chooseModel, isInteractive } from "./menus.js";
import { requireEffort, requireModel } from "./options.js";
import { createRail, type Rail } from "./rail.js";

export interface InstallOptions {
  readonly yes?: boolean;
  readonly json?: boolean;
  readonly quiet?: boolean;
  readonly model?: string;
  readonly effort?: string;
}

/** What the checks read from the machine; the Node.js version is passed in so a test can give an old one. */
export interface InstallMachine {
  readonly nodeVersion: string;
}

type McpServerChange = "added" | "updated" | "unchanged" | "foreign";

/** FR-ONB-002: stops before anything changes, naming the check and its fix. A missing Git only warns. */
async function checkMachine(machine: InstallMachine, context: CommandContext): Promise<string> {
  const { environment, reporter } = context;
  const minimum = `${MINIMUM_NODE.major}.${MINIMUM_NODE.minor}`;
  reporter.info("Checking Node.js, Claude Code and Git...");
  if (!isSupportedNode(machine.nodeVersion)) {
    throw new UsageError(
      `luseen needs Node.js ${minimum} or newer, and this is ${machine.nodeVersion}. Update Node.js.`,
    );
  }
  const claude = await probeClaude(environment);
  if (!claude.isInstalled) {
    throw new UsageError(
      `Claude Code isn't installed: "claude" isn't on the PATH. Install it with: ${CLAUDE_INSTALL_FIX}`,
    );
  }
  if (!claude.isLoggedIn) {
    throw new UsageError(`Claude Code isn't logged in. Log in with: ${CLAUDE_LOGIN_FIX}`);
  }
  // `git --version` reads no folder, so the home folder is only a place to run it from (FR-ONB-001).
  const git = await runGit(["--version"], os.homedir(), { environment });
  if (!git.isOk)
    reporter.warn(`Git isn't installed, so projects can't use their history. Install it from ${GIT_INSTALL_LINK}.`);
  return `Node.js ${machine.nodeVersion}, Claude Code ${claude.version}${git.isOk ? ", Git" : ""}`;
}

interface ModelSetting {
  readonly model: ModelChoice;
  readonly effort: Effort;
  readonly isSaved: boolean;
}

/** FR-ONB-003: the flags' values, the saved default, the menus, or the built-in default, saved as `luseen model` does. */
async function settleModel(
  options: InstallOptions,
  flags: { readonly model?: ModelChoice; readonly effort?: Effort },
  context: CommandContext,
): Promise<ModelSetting> {
  const { environment, reporter } = context;
  const saved = await readSavedSettings(environment);
  for (const warning of saved.warnings) reporter.warn(warning);
  const hasSaved = saved.model !== undefined || saved.effort !== undefined;
  const mayAsk = isInteractive() && options.yes !== true && options.json !== true;
  let model = flags.model ?? saved.model ?? DEFAULT_MODEL;
  let effort = flags.effort ?? saved.effort ?? DEFAULT_EFFORT;
  if (flags.model === undefined && flags.effort === undefined && !hasSaved && mayAsk) {
    model = await chooseModel(DEFAULT_MODEL);
    effort = await chooseEffort(DEFAULT_EFFORT);
  }
  const isSaved = saved.model !== model || saved.effort !== effort;
  if (isSaved) await saveSettings(environment, { model, effort });
  return { model, effort, isSaved };
}

/** FR-ONB-004: the user-scope server runs this luseen with npx; a server luseen didn't add is left alone. */
async function settleMcpServer(context: CommandContext): Promise<McpServerChange> {
  const { environment, reporter, version } = context;
  const wanted: McpServerEntry = { command: NPX_COMMAND, args: mcpServerArgs(version) };
  reporter.info(`Adding the luseen MCP server to Claude Code: ${describeCommand(wanted)}...`);
  const found = classifyMcpServer(await readUserMcpServer(environment));
  if (found.kind === "foreign") {
    reporter.warn(
      `Claude Code already has a user-scope MCP server named luseen that runs "${found.command}", so it was left unchanged. Remove it with "claude mcp remove --scope user luseen", then run luseen install again.`,
    );
    return "foreign";
  }
  if (found.kind === "luseen" && found.version === version) return "unchanged";
  if (found.kind === "luseen") await claudeMcp("remove", () => removeUserMcpServer(environment));
  await claudeMcp("add", () => addUserMcpServer(wanted, environment));
  return found.kind === "luseen" ? "updated" : "added";
}

async function claudeMcp(
  what: string,
  run: () => Promise<{ readonly isOk: boolean; readonly output: string }>,
): Promise<void> {
  const outcome = await run();
  if (!outcome.isOk) throw new ClaudeCommandError(`"claude mcp ${what}" failed: ${outcome.output}`);
}

/** FR-ONB-005: the marked section in Claude Code's user CLAUDE.md, written only when it changes. */
async function settleGlobalSection(context: CommandContext): Promise<SectionChange> {
  const { environment, reporter, version } = context;
  const file = userInstructionsFile(environment);
  reporter.info(`Writing luseen's section to ${file}...`);
  const merged = mergeGlobalSection(await readUserInstructions(environment), renderGlobalSection(version));
  if (merged === undefined) {
    throw new UsageError(
      `${file} has only one of luseen's section markers. Remove the line with "luseen:global", then run luseen install again.`,
    );
  }
  if (merged.change !== "unchanged") await writeUserInstructions(environment, merged.text);
  return merged.change;
}

const SECTION_TEXT: Record<SectionChange, string> = {
  added: "added",
  updated: "updated (replaced with this version's text)",
  unchanged: "unchanged",
};

const SERVER_TEXT: Record<McpServerChange, string> = {
  added: "added",
  updated: "updated to this version",
  unchanged: "unchanged",
  foreign: "left unchanged: it isn't luseen's",
};

/** FR-ONB-001: the checks, the model, the MCP server, the global section, then the summary (FR-ONB-007). */
export async function runInstall(
  options: InstallOptions,
  context: CommandContext,
  machine: InstallMachine = { nodeVersion: process.versions.node },
): Promise<void> {
  // Wrong values are refused before anything else, so they change nothing.
  const flags = {
    ...(options.model === undefined ? {} : { model: requireModel(options.model, "--model") }),
    ...(options.effort === undefined ? {} : { effort: requireEffort(options.effort, "--effort") }),
  };
  const rail = createRail(context, options);
  const step: CommandContext = { ...context, reporter: rail.reporter };
  rail.start("Install for Claude Code");
  await rail.step(
    "Checking your machine",
    () => checkMachine(machine, step),
    (found) => `Checked: ${found}`,
  );
  const setting = await settleModel(options, flags, step);
  const modelText = `${labelForModel(setting.model)} at ${labelForEffort(setting.effort)} reasoning`;
  rail.done(`Default model: ${modelText}${setting.isSaved ? "" : " (saved before)"}`);
  const mcpServer = await rail.step(
    "Adding the luseen MCP server to Claude Code",
    () => settleMcpServer(step),
    (change) => `MCP server: ${SERVER_TEXT[change]}`,
  );
  const globalSection = await rail.step(
    "Writing luseen's instructions for Claude Code",
    () => settleGlobalSection(step),
    (change) => `Global instructions: ${SECTION_TEXT[change]}`,
  );
  const path = userInstructionsFile(context.environment);
  if (options.json === true) {
    rail.reporter.result(
      JSON.stringify({
        status: "installed",
        model: setting.model,
        effort: setting.effort,
        mcpServer,
        globalSection,
        path,
      }),
    );
    return;
  }
  rail.reporter.result(
    [
      rail.reporter.bold("luseen is installed for Claude Code."),
      `  Model:          ${modelText}, ${setting.isSaved ? "saved" : "unchanged"} (${configFile(context.environment)})`,
      `  MCP server:     ${SERVER_TEXT[mcpServer]} (${userSettingsFile(context.environment)})`,
      `  Instructions:   ${SECTION_TEXT[globalSection]} (${path})`,
      ...(rail.isActive ? [] : ["", `Next: ${INSTALL_NEXT_STEP}`]),
    ].join("\n"),
  );
  rail.end(`Next: ${INSTALL_NEXT_STEP}`);
}

export interface UninstallOptions {
  readonly yes?: boolean;
  readonly json?: boolean;
  readonly quiet?: boolean;
}

type Removal = "removed" | "absent";

async function removeSection(context: CommandContext): Promise<Removal> {
  const existing = await readUserInstructions(context.environment);
  const kept = existing === undefined ? undefined : removeGlobalSection(existing);
  if (kept === undefined) return "absent";
  await writeUserInstructions(context.environment, kept);
  return "removed";
}

async function removeServer(context: CommandContext): Promise<Removal | "foreign"> {
  const found = classifyMcpServer(await readUserMcpServer(context.environment));
  if (found.kind === "missing") return "absent";
  if (found.kind === "foreign") {
    context.reporter.warn(
      `The user-scope MCP server named luseen runs "${found.command}", which isn't luseen's, so it was kept.`,
    );
    return "foreign";
  }
  await claudeMcp("remove", () => removeUserMcpServer(context.environment));
  return "removed";
}

async function confirmUninstall(options: UninstallOptions, rail: Rail): Promise<boolean> {
  if (options.yes === true) return true;
  if (options.json === true) {
    throw new UsageError("luseen uninstall --json can't ask for confirmation. Add --yes to remove luseen.");
  }
  if (!isInteractive()) {
    throw new UsageError("Confirmation needs an interactive terminal. Use --yes to remove luseen without asking.");
  }
  if (await askToConfirm(UNINSTALL_QUESTION)) return true;
  rail.reporter.result("Nothing was removed.");
  rail.end("Nothing changed.");
  return false;
}

/** FR-ONB-009: removes only what the install added, and changes no project. */
export async function runUninstall(options: UninstallOptions, context: CommandContext): Promise<void> {
  const rail = createRail(context, options);
  const step: CommandContext = { ...context, reporter: rail.reporter };
  rail.start("Remove from Claude Code");
  if (!(await confirmUninstall(options, rail))) return;
  const globalSection = await rail.step(
    "Removing luseen's instructions",
    () => removeSection(step),
    (removal) => `Global instructions: ${removal}`,
  );
  const mcpServer = await rail.step(
    "Removing the luseen MCP server",
    () => removeServer(step),
    (removal) => `MCP server: ${removal === "foreign" ? "kept, it isn't luseen's" : removal}`,
  );
  const isNothing = globalSection === "absent" && mcpServer !== "removed";
  const path = userInstructionsFile(context.environment);
  if (options.json === true) {
    rail.reporter.result(
      JSON.stringify({ status: isNothing ? "not-installed" : "uninstalled", globalSection, mcpServer, path }),
    );
    return;
  }
  const lines = isNothing
    ? ["Nothing to remove: luseen isn't installed for Claude Code."]
    : [
        "Removed luseen from Claude Code. Projects keep their own setup.",
        `  Instructions: ${globalSection} (${path})`,
        `  MCP server:   ${mcpServer === "foreign" ? "kept, it isn't luseen's" : mcpServer} (${userSettingsFile(context.environment)})`,
      ];
  rail.reporter.result(lines.join("\n"));
  rail.end(isNothing ? "Nothing changed." : "Done.");
}
