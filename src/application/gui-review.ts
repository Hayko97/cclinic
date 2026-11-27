/** Reviewing a finished run from the GUI: what merging brings, its preview, and its merge (spec: gui). */
import type { RunState } from "../core/automation.js";
import { reviewCandidates, type CanvasSources, type RunReviewSource, type RunSource } from "../core/canvas.js";

export interface PreviewOutcome {
  /** `needs-setup`: the project has no local environment yet (FR-GUI-098). */
  readonly status: "started" | "failed" | "needs-setup";
  readonly detail: string;
}

/** FR-GUI-095: what merging each run branch would bring, by branch, for the branches that still exist. */
export type ReadRunReview = (runBranches: readonly string[]) => Promise<ReadonlyMap<string, RunReviewSource>>;

export interface ReviewPorts {
  /**
   * FR-GUI-097: checks the run out in its review worktree and starts the project's environment there. With
   * `isSetUp`, Set up preview has just succeeded, so the environment it made becomes the project's (FR-GUI-098).
   */
  readonly preview: (run: RunState, isSetUp: boolean) => Promise<PreviewOutcome>;
  /**
   * FR-GUI-098: checks the run out in its review worktree, for its environment to be set up there. Returns the
   * project's folder in it, relative to the project.
   */
  readonly checkOut: (run: RunState) => Promise<string>;
  /** FR-GUI-099: merges the run branch into `into`, the branch the user confirmed, and returns it. */
  readonly merge: (run: RunState, into: string) => Promise<string>;
}

/** FR-GUI-095: each roadmap's review run, by run ID, with what merging it would bring. */
export async function readReviews(
  sources: CanvasSources,
  readRunReview: ReadRunReview,
): Promise<Map<string, RunReviewSource>> {
  const candidates = sources.overview.roadmaps.map((roadmap) => reviewCandidates(sources.runs, roadmap.id));
  const byBranch = await readRunReview(candidates.flat().map((run) => run.state.runBranch));
  const reviews = new Map<string, RunReviewSource>();
  for (const runs of candidates) {
    const run = runs.find((candidate) => byBranch.has(candidate.state.runBranch));
    const review = run === undefined ? undefined : byBranch.get(run.state.runBranch);
    if (run !== undefined && review !== undefined) reviews.set(run.state.runId, review);
  }
  return reviews;
}

/** FR-GUI-010: only a roadmap's review run may be previewed or merged; any other run ID is not found. */
export async function findReviewRun(
  sources: CanvasSources,
  readRunReview: ReadRunReview,
  runId: string,
): Promise<RunSource | undefined> {
  const reviews = await readReviews(sources, readRunReview);
  return reviews.has(runId) ? sources.runs.find((run) => run.state.runId === runId) : undefined;
}
