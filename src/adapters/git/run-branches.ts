/** Branches and worktrees for automated runs. The user's own branch, index and files are never touched (FR-AUTO-012). */
import { appendFile, mkdir, readFile, stat } from "node:fs/promises";
import path from "node:path";
import {
  AUTO_BRANCH_PREFIX,
  AUTO_COMMIT_IDENTITY,
  AUTO_FOLDER,
  AUTO_GIT_TIMEOUT_MS,
  RUN_WORKTREES_FOLDER,
} from "../../core/constants/agents.js";
import { TASKS_DB_FILES, TOOL_FOLDER_NAME } from "../../core/constants/paths.js";
import {
  broughtInRunOf,
  pickEarlierRuns,
  taskIdOfMerge,
  type BroughtInRun,
  type EarlierRun,
  type EarlierRunCandidate,
} from "../../core/automation.js";
import { LuseenError } from "../../core/errors.js";
import { localOnlyFiles } from "../../core/project-commit.js";

import { runGit, type GitOptions, type GitOutcome } from "./git-repository.js";

export class RunGitError extends LuseenError {}

export interface RepositoryState {
  readonly isRepository: boolean;
  readonly hasCommit: boolean;
  readonly hasTrackedChanges: boolean;
}

export async function readRepositoryState(target: string, options: GitOptions): Promise<RepositoryState> {
  const inside = await runGit(["rev-parse", "--is-inside-work-tree"], target, options);
  if (!inside.isOk || inside.stdout.trim() !== "true") {
    return { isRepository: false, hasCommit: false, hasTrackedChanges: false };
  }
  const head = await runGit(["rev-parse", "--verify", "--quiet", "HEAD"], target, options);
  // New files are allowed, staged or not, because worktrees start from HEAD without them. The task
  // database is allowed too: luseen updates it during every run (FR-AUTO-003, FR-AUTO-009).
  const changed = head.isOk
    ? await runGit(
        [
          "diff",
          "HEAD",
          "--name-only",
          "--diff-filter=a",
          "--",
          ".",
          ...TASKS_DB_FILES.map((file) => `:(exclude)${TOOL_FOLDER_NAME}/${file}`),
        ],
        target,
        options,
      )
    : undefined;
  return { isRepository: true, hasCommit: head.isOk, hasTrackedChanges: (changed?.stdout.trim() ?? "") !== "" };
}

export async function branchExists(target: string, branch: string, options: GitOptions): Promise<boolean> {
  return (await runGit(["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`], target, options)).isOk;
}

/** Paths that HEAD doesn't contain, since agents work from HEAD in their worktrees. */
export async function missingFromHead(
  target: string,
  paths: readonly string[],
  options: GitOptions,
): Promise<string[]> {
  const missing: string[] = [];
  for (const item of paths) {
    if (!(await runGit(["cat-file", "-e", `HEAD:${item}`], target, options)).isOk) missing.push(item);
  }
  return missing;
}

function expectOk(outcome: GitOutcome, what: string): string {
  if (!outcome.isOk) throw new RunGitError(`Git couldn't ${what}: ${outcome.stderr.trim() || "unknown error"}`);
  return outcome.stdout;
}

/** Keeps worktrees and run files out of `git status` in the user's own working tree. */
export async function excludeRunFolder(target: string, options: GitOptions): Promise<void> {
  const common = expectOk(
    await runGit(["rev-parse", "--git-common-dir"], target, options),
    "find the repository",
  ).trim();
  const exclude = path.join(path.resolve(target, common), "info", "exclude");
  const line = `/${AUTO_FOLDER}/`;
  const existing = await readFile(exclude, "utf8").catch(() => "");
  if (existing.split("\n").includes(line)) return;
  await mkdir(path.dirname(exclude), { recursive: true });
  await appendFile(exclude, `${existing === "" || existing.endsWith("\n") ? "" : "\n"}${line}\n`);
}

/** The run ID of a run branch `luseen/auto/<run-id>/run`, or undefined for any other branch. */
function runIdOfBranch(branch: string): string | undefined {
  const match = new RegExp(`^${AUTO_BRANCH_PREFIX}/([^/]+)/run$`).exec(branch);
  return match?.[1];
}

/**
 * FR-AUTO-053: earlier runs' branches with tasks merged into them that HEAD doesn't have, oldest first. A branch
 * already in HEAD, or with no task merged, is left out.
 */
export async function findEarlierRuns(target: string, options: GitOptions): Promise<EarlierRun[]> {
  const listed = await runGit(
    ["for-each-ref", "--format=%(refname:short)", `refs/heads/${AUTO_BRANCH_PREFIX}/`],
    target,
    options,
  );
  const candidates: EarlierRunCandidate[] = [];
  for (const branch of listed.stdout.split("\n").filter(Boolean).sort()) {
    const runId = runIdOfBranch(branch);
    if (runId === undefined) continue;
    if ((await runGit(["merge-base", "--is-ancestor", branch, "HEAD"], target, options)).isOk) continue;
    // Only the run's own merges and bring-ins: a run that brought in another isn't credited with its merges (QA, DEF-4).
    const subjects = (
      await runGit(["log", "--first-parent", "--merges", "--format=%s", `HEAD..${branch}`], target, options)
    ).stdout.split("\n");
    const ownTaskIds = [...new Set(subjects.map(taskIdOfMerge).filter((id): id is number => id !== undefined))].sort(
      (a, b) => a - b,
    );
    const broughtIn = subjects.map(broughtInRunOf).filter((run): run is BroughtInRun => run !== undefined);
    candidates.push({ runId, branch, ownTaskIds, broughtIn });
  }
  // FR-AUTO-058: each earlier run's work comes in once, through the newest run that already brought it in.
  return pickEarlierRuns(candidates);
}

/** The start or end conflict marker Git leaves in a text file, `<<<<<<< ` or `>>>>>>> ` with its label. */
const CONFLICT_MARKER = /^(<{7}|>{7}) /m;

export interface RunRepository {
  readonly runBranch: string;
  createTaskWorktree(taskBranch: string): Promise<string>;
  diff(worktree: string, paths?: readonly string[]): Promise<string>;
  commitAll(worktree: string, message: string): Promise<boolean>;
  mergeIntoRun(
    taskBranch: string,
    message: string,
  ): Promise<{ isMerged: true } | { isMerged: false; conflicts: string[] }>;
  removeWorktree(worktree: string): Promise<void>;
  /**
   * FR-AUTO-054: a worktree on a new branch from the run branch, with `branch` merged into it but not committed, and
   * the files that conflict left with their conflict markers.
   */
  startIntegration(branch: string, integrationBranch: string): Promise<{ worktree: string; conflicts: string[] }>;
  /** Commits the resolved merge, or returns the files that still conflict. */
  finishIntegration(worktree: string, conflicts: readonly string[], message: string): Promise<string[]>;
  close(): Promise<void>;
}

/** Creates the run branch from HEAD, with its own worktree for merging (FR-AUTO-010). */
export async function openRunRepository(input: {
  target: string;
  runFolder: string;
  runBranch: string;
  environment: NodeJS.ProcessEnv;
}): Promise<RunRepository> {
  const options: GitOptions = { environment: input.environment, timeoutMs: AUTO_GIT_TIMEOUT_MS };
  const git = (args: readonly string[], cwd = input.target) => runGit(args, cwd, options);
  await excludeRunFolder(input.target, options);
  const worktrees = path.join(input.runFolder, RUN_WORKTREES_FOLDER);
  const runWorktree = path.join(worktrees, "run");
  await mkdir(worktrees, { recursive: true });
  expectOk(await git(["worktree", "add", "-b", input.runBranch, runWorktree, "HEAD"]), "create the run branch");

  const hasIdentity = (await git(["config", "user.email"])).stdout.trim() !== "";
  const identity = hasIdentity
    ? []
    : ["-c", `user.name=${AUTO_COMMIT_IDENTITY.name}`, "-c", `user.email=${AUTO_COMMIT_IDENTITY.email}`];

  // FR-AUTO-042: Git doesn't support worktree commands running at once in one repository, so tasks that start or
  // finish together take turns, as merges do (FR-AUTO-013).
  let worktreeTurn: Promise<unknown> = Promise.resolve();
  const oneAtATime = <T>(step: () => Promise<T>): Promise<T> => {
    const result = worktreeTurn.then(step);
    worktreeTurn = result.catch(() => undefined);
    return result;
  };

  const removeWorktree = (worktree: string): Promise<void> =>
    oneAtATime(async () => {
      await git(["worktree", "remove", "--force", worktree]);
      await git(["worktree", "prune"]);
    });

  /**
   * Stages the task's changes, keeping new secret files out, such as a `.env` an agent wrote, so they're never
   * committed to a run's branches or shown to an agent in a diff (FR-AUTO-045). Without rename detection, so a `.env`
   * made by moving a tracked template still counts as new (QA run 4, DEF-1).
   */
  const stage = async (worktree: string): Promise<void> => {
    expectOk(await git(["add", "-A"], worktree), "stage the task's changes");
    const added = (
      await git(["diff", "--cached", "--name-only", "-z", "--no-renames", "--diff-filter=A"], worktree)
    ).stdout
      .split("\0")
      .filter(Boolean);
    const secrets = localOnlyFiles(added);
    if (secrets.length > 0)
      expectOk(await git(["rm", "--cached", "--quiet", "--", ...secrets], worktree), "keep secret files out");
  };

  /** FR-AUTO-054: each integration's conflicting files as they were when the merge started, null when missing. */
  const integrationStarts = new Map<string, Map<string, string | null>>();
  /** A conflicting file's bytes and when it was last written, or null when it's missing. */
  const contentOf = async (worktree: string, file: string): Promise<string | null> => {
    const full = path.join(worktree, file);
    try {
      const [text, info] = await Promise.all([readFile(full, "latin1"), stat(full)]);
      return `${info.mtimeMs}\0${text}`;
    } catch {
      return null;
    }
  };

  return {
    runBranch: input.runBranch,

    createTaskWorktree: async (taskBranch) => {
      const worktree = path.join(worktrees, taskBranch.slice(taskBranch.lastIndexOf("/") + 1));
      const added = await oneAtATime(() => git(["worktree", "add", "-b", taskBranch, worktree, input.runBranch]));
      expectOk(added, `create ${taskBranch}`);
      return worktree;
    },

    diff: async (worktree, paths = []) => {
      await stage(worktree);
      return expectOk(await git(["diff", "--cached", "--", ...paths], worktree), "read the task's changes");
    },

    // Hooks are skipped: the project's own commit rules apply when the user merges the run branch.
    commitAll: async (worktree, message) => {
      await stage(worktree);
      if ((await git(["diff", "--cached", "--quiet"], worktree)).isOk) return false;
      expectOk(await git([...identity, "commit", "--no-verify", "-m", message], worktree), "commit the task");
      return true;
    },

    mergeIntoRun: async (taskBranch, message) => {
      const merged = await git(
        [...identity, "merge", "--no-ff", "--no-verify", "-m", message, taskBranch],
        runWorktree,
      );
      if (merged.isOk) return { isMerged: true };
      const conflicts = (await git(["diff", "--name-only", "--diff-filter=U"], runWorktree)).stdout
        .split("\n")
        .filter(Boolean);
      await git(["merge", "--abort"], runWorktree);
      return { isMerged: false, conflicts: conflicts.length === 0 ? [merged.stderr.trim()] : conflicts };
    },

    removeWorktree,

    startIntegration: async (branch, integrationBranch) => {
      const worktree = path.join(worktrees, integrationBranch.slice(integrationBranch.lastIndexOf("/") + 1));
      const added = await oneAtATime(() =>
        git(["worktree", "add", "-b", integrationBranch, worktree, input.runBranch]),
      );
      expectOk(added, `create ${integrationBranch}`);
      await git([...identity, "merge", "--no-commit", "--no-ff", "--no-verify", branch], worktree);
      const conflicts = (await git(["diff", "--name-only", "--diff-filter=U"], worktree)).stdout
        .split("\n")
        .filter(Boolean);
      integrationStarts.set(
        worktree,
        new Map(await Promise.all(conflicts.map(async (file) => [file, await contentOf(worktree, file)] as const))),
      );
      return { worktree, conflicts };
    },

    finishIntegration: async (worktree, conflicts, message) => {
      const atStart = integrationStarts.get(worktree) ?? new Map<string, string | null>();
      const unresolved: string[] = [];
      for (const file of conflicts) {
        const now = await contentOf(worktree, file);
        // A file still with markers, or one nobody wrote, such as a binary or deleted-on-one-side conflict, would
        // silently keep one side (QA, DEF-3). Writing the same bytes again counts, so this run's side can be kept.
        if ((now !== null && CONFLICT_MARKER.test(now)) || now === atStart.get(file)) unresolved.push(file);
      }
      if (unresolved.length > 0) return unresolved;
      integrationStarts.delete(worktree);
      await stage(worktree);
      expectOk(await git([...identity, "commit", "--no-verify", "-m", message], worktree), "commit the merge");
      return [];
    },

    close: () => removeWorktree(runWorktree),
  };
}
