/** Committing the project before an automated run, and what stays out of Git (spec: automated-mode, FR-AUTO-043 to FR-AUTO-045). */
import { AUTO_COMMIT_IDENTITY } from "./constants/agents.js";
import { CLAUDE_LOCAL_SETTINGS_FILE, ENV_TEMPLATE_NAMES, TOOL_IGNORE_LINES } from "./constants/git.js";
import { TOOL_FOLDER_NAME } from "./constants/paths.js";
import { baseName, isSecretPath } from "./exclusion-rules.js";

export interface ProjectCommit {
  /** The new commit's short hash, or null when there was nothing to commit. */
  readonly commit: string | null;
  readonly files: readonly string[];
  /** New files added to the project's .gitignore, so they aren't committed (FR-AUTO-045). */
  readonly keptOut: readonly string[];
  readonly hasCreatedRepository: boolean;
  /** Git had no user name or email, so the commit used luseen's run identity (FR-AUTO-044). */
  readonly usesRunIdentity: boolean;
}

/**
 * FR-AUTO-045: new files that must stay out of Git: secrets, as file-discovery finds them, and Claude Code's local
 * settings. Paths are relative to the project folder.
 */
export function localOnlyFiles(untracked: readonly string[]): string[] {
  return untracked.filter(
    (file) =>
      file === CLAUDE_LOCAL_SETTINGS_FILE ||
      (isSecretPath(file) && !ENV_TEMPLATE_NAMES.has(baseName(file).toLowerCase())),
  );
}

/**
 * QA run 1 (DEF-2): an ignore-file line that matches exactly `file`, relative to the ignore file's folder. It's
 * anchored with `/`, and the characters `.gitignore` treats as special (`#`, `!`, `*`, `?`, `[`, `\` and trailing
 * spaces) are escaped, so `#odd.pem` isn't read as a comment and `[x].pem` isn't read as a pattern.
 */
export function ignoreLineFor(file: string): string {
  const escaped = file.replace(/[\\#!*?[]/g, "\\$&").replace(/ +$/, (spaces) => "\\ ".repeat(spaces.length));
  return `/${escaped}`;
}

/** Files that `.luseen/.gitignore` keeps out once it lists TOOL_IGNORE_LINES, such as the task database. */
export function isToolLocalFile(file: string): boolean {
  const toolFolder = `${TOOL_FOLDER_NAME}/`;
  if (!file.startsWith(toolFolder)) return false;
  const inside = file.slice(toolFolder.length);
  return TOOL_IGNORE_LINES.some((line) => (line.endsWith("/") ? inside.startsWith(line) : inside === line));
}

/**
 * An ignore file's text with each missing line added, under `header` when one is given, keeping its other lines.
 * Undefined when every line is already there.
 */
export function withIgnoreLines(existing: string, lines: readonly string[], header?: string): string | undefined {
  const current = existing === "" ? [] : existing.replace(/\n$/, "").split("\n");
  const present = new Set(current.map((line) => line.trim()));
  const missing = [...new Set(lines)].filter((line) => !present.has(line));
  if (missing.length === 0) return undefined;
  if (header === undefined) return `${[...current, ...missing].join("\n")}\n`;
  const headerAt = current.findIndex((line) => line.trim() === header);
  if (headerAt === -1) {
    const gap = current.length === 0 || current.at(-1)?.trim() === "" ? [] : [""];
    return `${[...current, ...gap, header, ...missing].join("\n")}\n`;
  }
  let end = headerAt + 1;
  while (end < current.length && current[end]?.trim() !== "") end += 1;
  return `${[...current.slice(0, end), ...missing, ...current.slice(end)].join("\n")}\n`;
}

/** What committing the project did, for the terminal and the GUI (FR-AUTO-044, FR-AUTO-045, FR-GUI-091). */
export function describeProjectCommit(commit: ProjectCommit): string {
  const lines = [
    ...(commit.hasCreatedRepository ? ["Created a Git repository."] : []),
    commit.commit === null
      ? "There was nothing to commit."
      : `Committed ${commit.files.length} ${commit.files.length === 1 ? "file" : "files"} (${commit.commit}).`,
    ...(commit.keptOut.length === 0 ? [] : [`Kept out of Git, in .gitignore: ${commit.keptOut.join(", ")}.`]),
    ...(commit.usesRunIdentity
      ? [
          `Git has no user name or email, so the commit is by ${AUTO_COMMIT_IDENTITY.name} <${AUTO_COMMIT_IDENTITY.email}>. Git config wasn't changed.`,
        ]
      : []),
  ];
  return lines.join("\n");
}
