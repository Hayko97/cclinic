/** Claude Code's user-level setup: its user CLAUDE.md and its user-scope MCP servers (spec: onboarding). */
import { execFile } from "node:child_process";
import { mkdir, readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { z } from "zod";
import { CLAUDE_COMMAND, CLAUDE_PROBE_MAX_OUTPUT_BYTES } from "../../core/constants/llm.js";
import {
  CLAUDE_MCP_TIMEOUT_MS,
  CLAUDE_USER_INSTRUCTIONS_FILE,
  CLAUDE_USER_SETTINGS_FILE,
  MCP_SCOPE,
} from "../../core/constants/onboarding.js";
import { MCP_SERVER_NAME } from "../../core/constants/workflow.js";
import type { McpServerEntry } from "../../core/global-instructions.js";
import { claudeConfigFolder } from "./agent-process.js";
import { claudeEnvironment } from "./claude-cli.js";

/** The part of `.claude.json` luseen reads. A server with no `command`, such as an HTTP one, isn't luseen's. */
const userSettingsSchema = z.looseObject({
  mcpServers: z
    .record(z.string(), z.looseObject({ command: z.string().optional(), args: z.array(z.string()).optional() }))
    .optional(),
});

/** `~/.claude/CLAUDE.md`, or CLAUDE.md in `CLAUDE_CONFIG_DIR`, as Claude Code reads it. */
export function userInstructionsFile(environment: NodeJS.ProcessEnv): string {
  return path.join(claudeConfigFolder(environment), CLAUDE_USER_INSTRUCTIONS_FILE);
}

/** Where Claude Code keeps user-scope MCP servers: `~/.claude.json`, or `.claude.json` in `CLAUDE_CONFIG_DIR`. */
export function userSettingsFile(environment: NodeJS.ProcessEnv): string {
  const given = environment["CLAUDE_CONFIG_DIR"];
  const folder = given !== undefined && given !== "" ? given : (environment["HOME"] ?? os.homedir());
  return path.join(folder, CLAUDE_USER_SETTINGS_FILE);
}

async function readIfExists(file: string): Promise<string | undefined> {
  try {
    return await readFile(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

export function readUserInstructions(environment: NodeJS.ProcessEnv): Promise<string | undefined> {
  return readIfExists(userInstructionsFile(environment));
}

/** Writes atomically, and through a symlink to its target, so the link stays a link (onboarding edge cases). */
export async function writeUserInstructions(environment: NodeJS.ProcessEnv, text: string): Promise<void> {
  const given = userInstructionsFile(environment);
  await mkdir(path.dirname(given), { recursive: true });
  const file = await realpath(given).catch(() => given);
  const temporary = `${file}.${process.pid}.tmp`;
  try {
    await writeFile(temporary, text);
    await rename(temporary, file);
  } finally {
    await rm(temporary, { force: true });
  }
}

/**
 * The user-scope `luseen` server, read from Claude Code's settings file. `claude mcp get` would also start the server
 * to check it, and would show a project's server first.
 */
export async function readUserMcpServer(environment: NodeJS.ProcessEnv): Promise<McpServerEntry | undefined> {
  const text = await readIfExists(userSettingsFile(environment));
  if (text === undefined) return undefined;
  let settings: unknown;
  try {
    settings = JSON.parse(text);
  } catch {
    // Claude Code rewrites this file itself; one it can't parse has no server luseen could recognise.
    return undefined;
  }
  const parsed = userSettingsSchema.safeParse(settings);
  const entry = parsed.success ? parsed.data.mcpServers?.[MCP_SERVER_NAME] : undefined;
  if (entry === undefined) return undefined;
  return { command: entry.command ?? "", args: entry.args ?? [] };
}

export interface ClaudeCommandOutcome {
  readonly isOk: boolean;
  readonly output: string;
}

function runClaude(args: readonly string[], environment: NodeJS.ProcessEnv): Promise<ClaudeCommandOutcome> {
  return new Promise((resolve) => {
    execFile(
      CLAUDE_COMMAND,
      args,
      {
        env: claudeEnvironment(environment, 0),
        timeout: CLAUDE_MCP_TIMEOUT_MS,
        maxBuffer: CLAUDE_PROBE_MAX_OUTPUT_BYTES,
        encoding: "utf8",
      },
      (error, stdout, stderr) => {
        const output = `${stdout}${stderr}`.trim();
        resolve({ isOk: error === null, output: output === "" && error !== null ? error.message : output });
      },
    );
  });
}

/** FR-ONB-004: `claude mcp add --scope user luseen -- <command> <args...>`. */
export function addUserMcpServer(entry: McpServerEntry, environment: NodeJS.ProcessEnv): Promise<ClaudeCommandOutcome> {
  return runClaude(
    ["mcp", "add", "--scope", MCP_SCOPE, MCP_SERVER_NAME, "--", entry.command, ...entry.args],
    environment,
  );
}

/** FR-ONB-004, FR-ONB-009: `claude mcp remove --scope user luseen`. */
export function removeUserMcpServer(environment: NodeJS.ProcessEnv): Promise<ClaudeCommandOutcome> {
  return runClaude(["mcp", "remove", "--scope", MCP_SCOPE, MCP_SERVER_NAME], environment);
}
