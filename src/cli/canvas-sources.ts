/** What the GUI's canvas and `luseen process` are built from: tasks, runs and workflow states (FR-GUI-019, FR-PANE-009). */
import { projectPaths } from "../adapters/storage/document-store.js";
import { createRunLister } from "../adapters/storage/run-store.js";
import { openTaskStore } from "../adapters/storage/task-store.js";
import { openWorkflowStore } from "../adapters/storage/workflow-store.js";
import { problemOf } from "../application/gui-canvas.js";
import type { CanvasSources } from "../core/canvas.js";
import { readOverview } from "./tasks-command.js";

/** Reads the sources each time it's called; what can't be read is a problem to show, not a failure (FR-GUI-014). */
export function canvasSourcesReader(target: string): () => Promise<CanvasSources> {
  const listRuns = createRunLister(target);
  return async () => {
    const problems: string[] = [];
    const note = (error: unknown): void => {
      problems.push(problemOf(error));
    };
    let overview = readOverview(undefined);
    try {
      const store = openTaskStore(projectPaths(target, undefined).tool, "read");
      try {
        overview = readOverview(store);
      } finally {
        store?.close();
      }
    } catch (error) {
      note(error);
    }
    const workflows = await openWorkflowStore(target).listReadable();
    for (const problem of workflows.problems) note(new Error(problem));
    const runs = await listRuns().catch((error: unknown) => {
      note(error);
      return { runs: [], problems: [] };
    });
    for (const problem of runs.problems) note(new Error(problem));
    return { overview, runs: runs.runs, workflows: workflows.states, problems };
  };
}
