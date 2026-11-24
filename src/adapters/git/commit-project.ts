/** Commits the project when the user asks, so an automated run can start from it (spec: automated-mode, FR-AUTO-044). */
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { AUTO_COMMIT_IDENTITY, AUTO_GIT_TIMEOUT_MS } from "../../core/constants/agents.js";
import { LOCAL_FILES_HEADER, PROJECT_COMMIT_MESSAGE, TOOL_IGNORE_LINES } from "../../core/constants/git.js";
import { GITIGNORE_FILE, TEMP_FOLDER_SUFFIX, TOOL_FOLDER_NAME } from "../../core/constants/paths.js";
import { UsageError } from "../../core/errors.js";
import {
  ignoreLineFor,
  isToolLocalFile,
  localOnlyFiles,
  withIgnoreLines,
  type ProjectCommit,
} from "../../core/project-commit.js";
import { createRepository, runGit, type GitOptions, type GitOutcome } from "./git-repository.js";

/** Git refused to commit the project. Its message holds Git's reason, and the index is as it was. */
export class ProjectCommitError extends UsageError {}

export interface ProjectCommitPreview {
  readonly files: readonly string[];
  readonly keptOut: readonly string[];
  readonly needsRepository: boolean;
}

type Git = (args: readonly string[]) => Promise<GitOutcome>;

/** When Git refuses without a word, such as a hook that exits 1 silently. */
const NO_REASON = "it gave no reason. A Git hook may have stopped it without a message.";

const splitPaths = (output: string): string[] => output.split("\0").filter((item) => item !== "");

async function isInsideRepository(target: string, options: GitOptions): Promise<boolean> {
  const inside = await runGit(["rev-parse", "--is-inside-work-tree"], target, options);
  return inside.isOk && inside.stdout.trim() === "true";
}

/**
 * Changed and new files Git doesn't ignore, in the project folder only and relative to it, since Git runs there
 * (QA run 1, DEF-4: a project in a subfolder of a repository never stages the rest of it).
 */
async function pendingFiles(git: Git): Promise<{
  readonly changed: string[];
  readonly untracked: string[];
  readonly nested: string[];
}> {
  const head = await git(["rev-parse", "--verify", "--quiet", "HEAD"]);
  const changed = head.isOk
    ? await git(["diff", "HEAD", "--name-only", "-z", "--no-renames", "--relative"])
    : await git(["ls-files", "-z"]);
  const others = splitPaths((await git(["ls-files", "-z", "--others", "--exclude-standard"])).stdout);
  // Git lists another repository inside the folder, such as a worktree, as its folder with a trailing `/`. It isn't
  // the project's to commit (code review run 1).
  const nested = others.filter((item) => item.endsWith("/"));
  return { changed: splitPaths(changed.stdout), untracked: others.filter((item) => !item.endsWith("/")), nested };
}

/** Pathspecs for `git add`: the project folder, without the repositories inside it. */
const projectPathspec = (nested: readonly string[]): string[] => [
  ".",
  ...nested.map((folder) => `:(exclude)${folder}`),
];

async function readText(file: string): Promise<string> {
  try {
    return await readFile(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return "";
    throw error;
  }
}

/** The ignore file with the missing lines added, keeping its others, or undefined when none is missing. */
async function ignoreFileWith(file: string, lines: readonly string[], header?: string): Promise<string | undefined> {
  return withIgnoreLines(await readText(file), lines, header);
}

/** Adds the missing lines, and returns how to put the file back as it was. */
async function addIgnoreLines(file: string, lines: readonly string[], header?: string): Promise<() => Promise<void>> {
  const before = await readText(file);
  const updated = withIgnoreLines(before, lines, header);
  if (updated === undefined) return async () => {};
  const existed = before !== "" || (await isFile(file));
  await writeFile(file, updated);
  return async () => (existed ? writeFile(file, before) : rm(file, { force: true }));
}

async function isFile(file: string): Promise<boolean> {
  try {
    return (await stat(file)).isFile();
  } catch {
    return false;
  }
}

async function isFolder(folder: string): Promise<boolean> {
  try {
    return (await stat(folder)).isDirectory();
  } catch {
    return false;
  }
}

/**
 * FR-AUTO-043: what committing the project would commit and keep out, changing nothing. Outside a repository, Git
 * reads the folder through a temporary repository of its own, so its .gitignore files still apply.
 */
export async function previewProjectCommit(target: string, options: GitOptions): Promise<ProjectCommitPreview> {
  if (await isInsideRepository(target, options)) {
    const git: Git = (args) => runGit(args, target, options);
    return { ...(await previewWith(git, target)), needsRepository: false };
  }
  const gitDir = await mkdtemp(path.join(tmpdir(), TEMP_FOLDER_SUFFIX.slice(1)));
  try {
    const bare = await runGit(["init", "--quiet", "--bare", gitDir], target, options);
    if (!bare.isOk) throw new ProjectCommitError(`Git couldn't read the folder: ${bare.stderr.trim()}`);
    const git: Git = (args) => runGit([`--git-dir=${gitDir}`, `--work-tree=${target}`, ...args], target, options);
    return { ...(await previewWith(git, target)), needsRepository: true };
  } finally {
    await rm(gitDir, { recursive: true, force: true });
  }
}

/** Paths are relative to the project folder, where Git runs. */
async function previewWith(git: Git, target: string): Promise<Omit<ProjectCommitPreview, "needsRepository">> {
  const { changed, untracked } = await pendingFiles(git);
  const keptOut = localOnlyFiles(untracked);
  const toolFolder = path.join(target, TOOL_FOLDER_NAME);
  const ignoreFiles: string[] = [];
  const toolIgnore = path.join(toolFolder, GITIGNORE_FILE);
  if ((await isFolder(toolFolder)) && (await ignoreFileWith(toolIgnore, TOOL_IGNORE_LINES)) !== undefined)
    ignoreFiles.push(`${TOOL_FOLDER_NAME}/${GITIGNORE_FILE}`);
  if (
    (await ignoreFileWith(path.join(target, GITIGNORE_FILE), keptOut.map(ignoreLineFor), LOCAL_FILES_HEADER)) !==
    undefined
  )
    ignoreFiles.push(GITIGNORE_FILE);
  const files = [...new Set([...changed, ...untracked, ...ignoreFiles])].filter(
    (file) => !keptOut.includes(file) && !(untracked.includes(file) && isToolLocalFile(file)),
  );
  return { files, keptOut };
}

function expectOk(outcome: GitOutcome, what: string): string {
  if (!outcome.isOk) {
    const reason = outcome.stderr.trim() || outcome.stdout.trim() || NO_REASON;
    throw new ProjectCommitError(`Git couldn't ${what}: ${reason}`);
  }
  return outcome.stdout;
}

/**
 * FR-AUTO-044, FR-AUTO-045: runs `git init` when needed, keeps local-only files out of Git, stages everything else
 * and makes one commit on the current branch. It never changes Git config, pushes or touches another branch. When
 * Git refuses, the index is put back as it was.
 */
export async function commitProject(target: string, environment: NodeJS.ProcessEnv): Promise<ProjectCommit> {
  const options: GitOptions = { environment, timeoutMs: AUTO_GIT_TIMEOUT_MS };
  const hasCreatedRepository = !(await isInsideRepository(target, options));
  if (hasCreatedRepository && !(await createRepository(target, options)))
    throw new ProjectCommitError(`Git couldn't create a repository in ${target}.`);
  // Git runs in the project folder, so only the project is staged, and paths are relative to it (DEF-4).
  const git: Git = (args) => runGit(args, target, options);

  const pending = await pendingFiles(git);
  const keptOut = localOnlyFiles(pending.untracked);
  const index = expectOk(await git(["write-tree"]), "read the index").trim();
  const restores: Array<() => Promise<void>> = [];
  try {
    const toolFolder = path.join(target, TOOL_FOLDER_NAME);
    if (await isFolder(toolFolder))
      restores.push(await addIgnoreLines(path.join(toolFolder, GITIGNORE_FILE), TOOL_IGNORE_LINES));
    restores.push(
      await addIgnoreLines(path.join(target, GITIGNORE_FILE), keptOut.map(ignoreLineFor), LOCAL_FILES_HEADER),
    );
    expectOk(await git(["add", "-A", "--", ...projectPathspec(pending.nested)]), "stage the project");
    const files = splitPaths(
      expectOk(await git(["diff", "--cached", "--name-only", "-z", "--no-renames", "--relative"]), "list the files"),
    );
    if (files.length === 0) return { commit: null, files, keptOut, hasCreatedRepository, usesRunIdentity: false };
    // Reads the identity a commit would use, without guessing one from the machine as Git otherwise would.
    const hasIdentity =
      (await git(["-c", "user.useConfigOnly=true", "var", "GIT_AUTHOR_IDENT"])).isOk &&
      (await git(["-c", "user.useConfigOnly=true", "var", "GIT_COMMITTER_IDENT"])).isOk;
    const identity = hasIdentity
      ? []
      : ["-c", `user.name=${AUTO_COMMIT_IDENTITY.name}`, "-c", `user.email=${AUTO_COMMIT_IDENTITY.email}`];
    // Limited to the project folder, so files the user staged elsewhere in the repository stay staged (DEF-5).
    expectOk(
      await git([...identity, "commit", "--quiet", "-m", PROJECT_COMMIT_MESSAGE, "--", "."]),
      "commit the project",
    );
    const commit = (await git(["rev-parse", "--short", "HEAD"])).stdout.trim();
    return { commit, files, keptOut, hasCreatedRepository, usesRunIdentity: !hasIdentity };
  } catch (error) {
    // Puts back the index as it was before staging, with no HEAD needed, so nothing is left half-staged, and the
    // .gitignore files as they were (DEF-4).
    await git(["read-tree", index]);
    for (const restore of restores.reverse()) await restore();
    throw error;
  }
}
