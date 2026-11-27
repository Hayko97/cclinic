// FR-GUI-094 to FR-GUI-099: a finished run's branch, its Review section, the notice when a run ends, its preview
// and its merge.
import { api, confirmAction, element, followJob, notify } from "./api.js";

const state = {
  /** What Preview or Set up preview last said for each run, so a redrawn panel shows it again. */
  results: new Map(),
  /** Runs with a Preview, Set up preview or Merge going, whose buttons refuse another click. */
  busy: new Set(),
  /** Roadmaps with a live run in the last canvas; undefined before the first one. */
  liveRoadmaps: undefined,
  /** Redraws the open panel, so a result or a busy button shows. */
  redraw: () => undefined,
};

export function onReviewChange(redraw) {
  state.redraw = redraw;
}

function copy(text) {
  void navigator.clipboard?.writeText(text).then(
    () => notify("Copied."),
    () => notify("Couldn't copy. Select the text instead.", true),
  );
}

/** FR-GUI-094: a run branch, with a button that copies its name. */
export function branchLine(branch, className = "small") {
  return element(
    "span",
    { className: "run-branch" },
    element("code", { title: branch }, branch),
    element(
      "button",
      { type: "button", className: `${className} link`, "aria-label": `Copy ${branch}`, onClick: () => copy(branch) },
      "Copy",
    ),
  );
}

/** FR-GUI-095: whether the roadmap's finished run has work the current branch doesn't have yet. */
export function isReadyToReview(roadmap) {
  return roadmap.run === null && roadmap.review !== null && !roadmap.review.isMerged;
}

function setResult(runId, result) {
  state.results.set(runId, result);
  state.redraw();
}

async function busyWhile(runId, work) {
  if (state.busy.has(runId)) return;
  state.busy.add(runId);
  state.redraw();
  try {
    await work();
  } finally {
    state.busy.delete(runId);
    state.redraw();
  }
}

/** FR-GUI-097: starts the run's preview from its own worktree, and shows its links or why it didn't start. */
function preview(runId) {
  return busyWhile(runId, async () => {
    setResult(runId, { kind: "starting", text: "Starting the preview of this run's code…" });
    try {
      const { preview: outcome } = await api(`/api/runs/${runId}/preview`, { method: "POST" });
      setResult(runId, { kind: outcome.status, text: outcome.detail });
    } catch (error) {
      setResult(runId, { kind: "failed", text: error.message });
    }
  });
}

/** FR-GUI-098: the DevOps agent sets up the environment on the run's code, then the preview starts. */
function setUpPreview(runId) {
  return busyWhile(runId, async () => {
    setResult(runId, {
      kind: "starting",
      text: "Setting up the local environment on this run's code with the DevOps agent. This can take a few minutes. Jobs shows its output.",
    });
    try {
      const { job } = await api(`/api/runs/${runId}/preview-setup`, { method: "POST" });
      await followJob(job);
    } catch (error) {
      setResult(runId, { kind: "failed", text: `The environment wasn't set up: ${error.message}` });
      return;
    }
    state.busy.delete(runId);
    await preview(runId);
  });
}

async function commitProject() {
  try {
    const { message } = await api("/api/project/commit", { method: "POST" });
    notify(`${message} Press Merge again.`);
  } catch (error) {
    notify(error.message, true);
  }
}

/** FR-GUI-099: asks first, then merges the run branch into the current branch. */
async function merge(review, roadmap) {
  const into = review.currentBranch ?? "the current branch";
  const isSure = await confirmAction(
    `Merge ${review.runBranch} into ${into}? It brings ${plural(review.commits, "commit")} changing ${plural(review.fileCount, "file")} from roadmap #${roadmap.id}. Nothing is pushed.`,
    `Merge into ${into}`,
    { isDanger: false },
  );
  if (!isSure) return;
  await busyWhile(review.runId, async () => {
    try {
      const { message } = await api(`/api/runs/${review.runId}/merge`, {
        method: "POST",
        body: JSON.stringify({ into: review.currentBranch ?? "HEAD" }),
      });
      state.results.delete(review.runId);
      // The canvas stream shows it merged within a second (FR-GUI-095).
      notify(message);
    } catch (error) {
      notify(
        error.message,
        true,
        error.fix === "commit" ? { label: "Commit the project", run: () => void commitProject() } : undefined,
      );
    }
  });
}

function row(label, value) {
  return element("div", { className: "row" }, element("dt", {}, label), element("dd", {}, value));
}

function plural(count, noun) {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

function resultBox(runId) {
  const result = state.results.get(runId);
  if (result === undefined) return null;
  return element(
    "div",
    { className: `review-result is-${result.kind}`, role: "status" },
    element("pre", {}, result.text),
    result.kind === "needs-setup"
      ? element(
          "button",
          {
            type: "button",
            className: "primary",
            disabled: state.busy.has(runId),
            onClick: () => void setUpPreview(runId),
          },
          "Set up preview",
        )
      : null,
  );
}

function fileList(review) {
  const more = review.fileCount - review.files.length;
  return element(
    "details",
    { className: "review-files" },
    element("summary", {}, `Changed files (${review.fileCount})`),
    element(
      "ul",
      { className: "plain" },
      review.files.map((file) => element("li", {}, element("code", {}, file))),
      more > 0 ? element("li", { className: "muted" }, `and ${more} more`) : null,
    ),
  );
}

/** FR-GUI-095: the roadmap's finished run, what merging it brings, and Preview, Report and Merge. */
export function reviewSection(roadmap, openReport) {
  const { review } = roadmap;
  if (roadmap.run !== null || review === null) return null;
  const into = review.currentBranch ?? "HEAD (detached)";
  const isBusy = state.busy.has(review.runId);
  return element(
    "section",
    { className: `review${review.isMerged ? " is-merged" : ""}`, id: "review", tabIndex: -1 },
    element("h3", {}, review.isMerged ? "Merged" : "Ready to review"),
    element(
      "dl",
      { className: "details" },
      row(
        "Run",
        `${review.runId} · ${review.outcome ?? "ended"} · ${review.tasksDone} / ${review.tasksTotal} tasks done`,
      ),
      row("Run branch", branchLine(review.runBranch)),
      row("Your branch", element("code", {}, into)),
      review.isMerged
        ? null
        : row("Merging brings", `${plural(review.commits, "commit")} · ${plural(review.fileCount, "changed file")}`),
    ),
    review.isMerged
      ? element("p", { className: "muted" }, `Merged into ${into}.`)
      : review.fileCount === 0
        ? null
        : fileList(review),
    element(
      "div",
      { className: "actions" },
      element(
        "button",
        { type: "button", disabled: isBusy, onClick: () => void preview(review.runId) },
        state.busy.has(review.runId) && state.results.get(review.runId)?.kind === "starting" ? "Starting…" : "Preview",
      ),
      element("button", { type: "button", onClick: () => openReport(review.runId) }, "Report"),
      review.isMerged
        ? null
        : element(
            "button",
            { type: "button", className: "primary", disabled: isBusy, onClick: () => void merge(review, roadmap) },
            `Merge into ${into}`,
          ),
    ),
    resultBox(review.runId),
  );
}

/**
 * FR-GUI-096: when a roadmap's live run ends while the page is open, a notice that stays until it's closed says
 * how it went, with Review.
 */
export function watchRunEnds(canvas, openReview) {
  const live = new Set(canvas.roadmaps.filter((roadmap) => roadmap.run !== null).map((roadmap) => roadmap.id));
  const before = state.liveRoadmaps;
  state.liveRoadmaps = live;
  if (before === undefined) return;
  for (const id of before) {
    const roadmap = canvas.roadmaps.find((item) => item.id === id);
    if (roadmap === undefined || live.has(id)) continue;
    const ended = roadmap.pastRuns[0];
    const how =
      ended === undefined
        ? "ended"
        : `ended: ${ended.outcome ?? "no outcome"}, ${ended.tasksDone} done, ${ended.tasksBlocked} blocked`;
    notify(
      `Roadmap #${roadmap.id} "${roadmap.title}" run ${how}.`,
      false,
      { label: "Review", run: () => openReview(roadmap.id) },
      true,
    );
  }
}
