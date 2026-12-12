/** `luseen process`: the project's process as one snapshot, for the process pane (spec: process-pane FR-PANE-009). */
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import {
  readCommitSince,
  readCurrentBranch,
  readFileAtCommit,
  type GitOptions,
} from "../adapters/git/git-repository.js";
import { projectPaths } from "../adapters/storage/document-store.js";
import { openPlanStore } from "../adapters/storage/plan-store.js";
import { readProjectSettings } from "../adapters/storage/project-settings.js";
import { openWorkflowStore } from "../adapters/storage/workflow-store.js";
import { AUTO_FOLDER, RUN_REPORT_FILE } from "../core/constants/agents.js";
import { REVIEWS_FOLDER, SPEC_FILES, SPECS_FOLDER_NAME } from "../core/constants/paths.js";
import { UsageError } from "../core/errors.js";
import { buildProcess, factsKey, renderProcessText, type ChangeFacts } from "../core/process.js";
import { diffRequirements, type WorkflowState } from "../core/workflow.js";
import { canvasSourcesReader } from "./canvas-sources.js";
import type { CommandContext } from "./command-context.js";
import { projectFolder } from "./tasks-command.js";

/** FR-PANE-014: what Git and the review folder say about a change. */
async function readFacts(
  target: string,
  state: WorkflowState,
  documentsFolder: string,
  git: GitOptions,
): Promise<ChangeFacts> {
  const specFile = `${documentsFolder}/${SPECS_FOLDER_NAME}/${state.spec}/${SPEC_FILES.SPEC}`;
  const before =
    state.baseCommit === null ? undefined : await readFileAtCommit(target, state.baseCommit, specFile, git);
  const current = await readFile(path.join(target, specFile), "utf8").catch(() => undefined);
  return {
    requirementChanges: before === undefined ? null : diffRequirements(before ?? undefined, current),
    hasReviewDoc: existsSync(path.join(target, REVIEWS_FOLDER, state.spec, "review.md")),
    commit:
      state.isCommitted === true && state.baseCommit !== null
        ? await readCommitSince(target, state.baseCommit, state.files, git)
        : null,
  };
}

export async function runProcessCommand(
  options: { readonly dir?: string; readonly json?: boolean },
  context: CommandContext,
): Promise<void> {
  const target = await projectFolder(options.dir);
  const paths = projectPaths(target, undefined);
  if (!existsSync(paths.out)) throw new UsageError("luseen isn't set up in this folder. Set it up first with: luseen");
  const git = { environment: context.environment };
  const documentsFolder = path.relative(target, paths.out).split(path.sep).join(path.posix.sep);
  const store = openWorkflowStore(target);
  const read = await canvasSourcesReader(target)();
  // FR-PANE-010: changes kept while their files are uncommitted are shown too, the GUI's canvas aside.
  const canvas = { ...read, workflows: [...read.workflows, ...(await store.listEnded())] };
  const keys = [...new Set(canvas.workflows.map((state) => state.key))];
  const [events, facts, plans, settings, currentBranch] = await Promise.all([
    Promise.all(keys.map(async (key) => [key, await store.readEvents(key)] as const)),
    Promise.all(
      canvas.workflows.map(
        async (state) => [factsKey(state), await readFacts(target, state, documentsFolder, git)] as const,
      ),
    ),
    openPlanStore(target).list(),
    readProjectSettings(paths.tool),
    readCurrentBranch(target, git),
  ]);
  const snapshot = buildProcess(
    {
      canvas: { ...canvas, problems: [...canvas.problems, ...plans.problems] },
      events: new Map(events),
      facts: new Map(facts),
      plans: plans.sessions,
      runReports: new Set(
        canvas.runs
          .map((run) => run.state.runId)
          .filter((runId) => existsSync(path.join(target, AUTO_FOLDER, runId, RUN_REPORT_FILE))),
      ),
      currentBranch: currentBranch ?? null,
      workflow: settings.workflow,
      documentsFolder,
    },
    new Date(),
  );
  context.reporter.result(options.json === true ? JSON.stringify(snapshot) : renderProcessText(snapshot));
}
