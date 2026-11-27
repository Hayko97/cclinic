/** A finished run's branch, reviewed and merged from the GUI (spec: gui, FR-GUI-095, FR-GUI-097, FR-GUI-099). */
import { rm, stat } from "node:fs/promises";
import path from "node:path";
import { AUTO_BRANCH_PREFIX, AUTO_GIT_TIMEOUT_MS } from "../../core/constants/agents.js";
import type { RunReviewSource } from "../../core/canvas.js";
import { UncommittedProjectError, UsageError } from "../../core/errors.js";
import { branchExists, readRepositoryState } from "./run-branches.js";
import { runGit, type GitOptions, type GitOutcome } from "./git-repository.js";

/** What Git keeps while a merge, rebase, cherry-pick or revert is going. */
const IN_PROGRESS_MARKERS = ["MERGE_HEAD", "CHERRY_PICK_HEAD", "REVERT_HEAD", "rebase-merge", "rebase-apply"];

const lines = (output: string): string[] => output.split("\n").filter((line) => line !== "");
const BRANCH_REF_PREFIX = "refs/heads/";

async function currentBranch(target: string, options: GitOptions): Promise<string | null> {
  const head = await runGit(["symbolic-ref", "--quiet", "--short", "HEAD"], target, options);
  return head.isOk ? head.stdout.trim() : null;
}

/**
 * FR-GUI-095: what merging each of these run branches into `HEAD` would bring, for those that exist. The canvas asks
 * every second, so each check costs two Git commands, and a branch is measured again only when it or `HEAD` moved.
 */
export function createRunReviewReader(
  target: string,
  options: GitOptions,
): (runBranches: readonly string[]) => Promise<Map<string, RunReviewSource>> {
  let measured = new Map<string, Pick<RunReviewSource, "commits" | "files">>();
  return async (runBranches) => {
    const reviews = new Map<string, RunReviewSource>();
    const head = await runGit(["rev-parse", "HEAD", "--symbolic-full-name", "HEAD"], target, options);
    const refs = await runGit(
      ["for-each-ref", "--format=%(objectname) %(refname)", `refs/heads/${AUTO_BRANCH_PREFIX}/`],
      target,
      options,
    );
    if (!head.isOk || !refs.isOk) return reviews;
    const [headCommit = "", headName = ""] = lines(head.stdout);
    const currentBranch = headName.startsWith(BRANCH_REF_PREFIX) ? headName.slice(BRANCH_REF_PREFIX.length) : null;
    const tips = new Map(
      lines(refs.stdout).map((line) => {
        const [commit = "", ref = ""] = line.split(" ");
        return [ref.slice(BRANCH_REF_PREFIX.length), commit];
      }),
    );
    const kept = new Map<string, Pick<RunReviewSource, "commits" | "files">>();
    for (const runBranch of runBranches) {
      const tip = tips.get(runBranch);
      if (tip === undefined) continue;
      const key = `${headCommit}..${tip}`;
      let found = measured.get(key);
      if (found === undefined) {
        const count = await runGit(["rev-list", "--count", key], target, options);
        const files = await runGit(["diff", "--name-only", "--no-renames", `${headCommit}...${tip}`], target, options);
        if (!count.isOk || !files.isOk) continue;
        found = { commits: Number(count.stdout.trim()), files: lines(files.stdout) };
      }
      kept.set(key, found);
      reviews.set(runBranch, { currentBranch, ...found });
    }
    measured = kept;
    return reviews;
  };
}

function gitFailure(outcome: GitOutcome, what: string): UsageError {
  return new UsageError(`Git couldn't ${what}: ${outcome.stderr.trim() || "it gave no reason."}`);
}

/** The project's folder within its repository, such as `app/`, or "" at the repository's top. */
export async function readProjectPrefix(target: string, options: GitOptions): Promise<string> {
  const prefix = await runGit(["rev-parse", "--show-prefix"], target, options);
  return prefix.isOk ? prefix.stdout.trim() : "";
}

/**
 * FR-GUI-097: the run branch's latest commit in its own detached worktree, replacing an older one, so the user's
 * own checkout is never touched. Returns the worktree's folder, which holds the whole repository.
 */
export async function checkOutForReview(
  target: string,
  input: { readonly runBranch: string; readonly worktree: string },
  options: GitOptions,
): Promise<string> {
  const folder = path.join(target, input.worktree);
  const slow = { ...options, timeoutMs: AUTO_GIT_TIMEOUT_MS };
  if (await isPresent(folder)) {
    const removed = await runGit(["worktree", "remove", "--force", folder], target, slow);
    // A folder Git no longer knows as a worktree is removed by hand.
    if (!removed.isOk) await rm(folder, { recursive: true, force: true });
  }
  await runGit(["worktree", "prune"], target, options);
  const added = await runGit(["worktree", "add", "--detach", folder, input.runBranch], target, slow);
  if (!added.isOk) throw gitFailure(added, `check out ${input.runBranch} for the preview`);
  return folder;
}

async function isPresent(file: string): Promise<boolean> {
  return stat(file).then(
    () => true,
    () => false,
  );
}

async function operationInProgress(target: string, options: GitOptions): Promise<string | undefined> {
  for (const marker of IN_PROGRESS_MARKERS) {
    const found = await runGit(["rev-parse", "--git-path", marker], target, options);
    if (found.isOk && (await isPresent(path.resolve(target, found.stdout.trim())))) return marker;
  }
  return undefined;
}

/** FR-GUI-099: why merging into the current branch isn't safe now, or undefined when it is. */
async function mergeRefusal(target: string, options: GitOptions): Promise<UsageError | undefined> {
  const branch = await currentBranch(target, options);
  if (branch === null)
    return new UsageError("HEAD is detached. Switch to the branch to merge into, such as main, then merge again.");
  if (branch.startsWith(`${AUTO_BRANCH_PREFIX}/`))
    return new UsageError(`${branch} is one of luseen's run branches. Switch to your own branch, then merge again.`);
  const marker = await operationInProgress(target, options);
  if (marker !== undefined)
    return new UsageError(
      `A Git operation is in progress (${marker}). Finish or abort it in the terminal, then merge again.`,
    );
  if ((await readRepositoryState(target, options)).hasTrackedChanges)
    return new UncommittedProjectError(
      `${branch} has uncommitted changes. Commit the project, or commit or stash them yourself, then merge again.`,
    );
  return undefined;
}

/**
 * FR-GUI-099: merges the run branch into the current branch without fast-forward. A refused or conflicting merge
 * leaves the branch, index and files as they were. Returns the branch merged into.
 */
export async function mergeRunBranch(
  target: string,
  input: { readonly runBranch: string; readonly message: string; readonly into: string },
  options: GitOptions,
): Promise<string> {
  const refusal = await mergeRefusal(target, options);
  if (refusal !== undefined) throw refusal;
  // The user confirmed merging into this branch; a switch since then is refused, not merged into (code review run 1).
  const branchNow = await currentBranch(target, options);
  if (branchNow !== input.into)
    throw new UsageError(
      `You confirmed merging into ${input.into}, but ${branchNow ?? "a detached HEAD"} is checked out now. Nothing was merged. Look at the Review section again, then merge.`,
    );
  if (!(await branchExists(target, input.runBranch, options)))
    throw new UsageError(`${input.runBranch} doesn't exist any more.`);
  const ahead = await runGit(["rev-list", "--count", `HEAD..${input.runBranch}`], target, options);
  if (ahead.isOk && ahead.stdout.trim() === "0")
    throw new UsageError(`${input.runBranch} is already merged. There's nothing left to merge.`);
  const slow = { ...options, timeoutMs: AUTO_GIT_TIMEOUT_MS };
  const merged = await runGit(["merge", "--no-ff", "--no-edit", "-m", input.message, input.runBranch], target, slow);
  const branch = (await currentBranch(target, options)) ?? "HEAD";
  if (merged.isOk) return branch;
  const conflicts = lines((await runGit(["diff", "--name-only", "--diff-filter=U"], target, options)).stdout);
  // Only this merge is aborted: a merge someone else started meanwhile is theirs (QA run 1, DEF-1).
  const mergeHead = await runGit(["rev-parse", "--verify", "--quiet", "MERGE_HEAD"], target, options);
  const tip = await runGit(["rev-parse", "--verify", "--quiet", input.runBranch], target, options);
  if (mergeHead.isOk && tip.isOk && mergeHead.stdout.trim() === tip.stdout.trim())
    await runGit(["merge", "--abort"], target, options);
  if (conflicts.length > 0)
    throw new UsageError(
      `Merging ${input.runBranch} into ${branch} conflicts in: ${conflicts.join(", ")}. Nothing was merged. Merge it in the terminal and resolve these files.`,
    );
  throw gitFailure(merged, `merge ${input.runBranch} into ${branch}`);
}
