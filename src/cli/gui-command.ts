/** `luseen gui`: the local web GUI for a project (spec: gui). */
import { readProjectSettings } from "../adapters/storage/project-settings.js";
import { randomBytes, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { openInBrowser } from "../adapters/browser/open-browser.js";
import { commitProject } from "../adapters/git/commit-project.js";
import {
  checkOutForReview,
  createRunReviewReader,
  mergeRunBranch,
  readProjectPrefix,
} from "../adapters/git/run-review.js";
import { startPreview, stopPreview } from "../adapters/preview/preview-runner.js";
import { readEnvironmentFile } from "../adapters/storage/environment-store.js";
import { claudeConfigFolder, claudeTranscriptPath } from "../adapters/llm/agent-process.js";
import { isProcessRunning } from "../adapters/storage/file-lock.js";
import { createAssetReader, startGuiServer } from "../adapters/http/gui-server.js";
import { startProcess } from "../adapters/process/job-process.js";
import { projectPaths } from "../adapters/storage/document-store.js";
import { readPlanLimits } from "../adapters/config/limits-store.js";
import { plansFolder } from "../adapters/storage/plan-store.js";
import { acquireGuiLock, readLayout, readMcpConfig, saveLayout } from "../adapters/storage/gui-store.js";
import { checkNoRunGoing, createRunLister, readRunFiles, saveRunAnswer } from "../adapters/storage/run-store.js";
import { openTaskStore } from "../adapters/storage/task-store.js";
import { openWorkflowStore } from "../adapters/storage/workflow-store.js";
import {
  locateTranscript,
  readTranscriptLines,
  readTranscriptTail,
} from "../adapters/transcripts/transcript-reader.js";
import { problemOf, type CanvasPorts } from "../application/gui-canvas.js";
import { createJobs, type JobProcess, type Jobs } from "../application/gui-jobs.js";
import { resultOf } from "../application/gui-setup.js";
import { createPlanner, type PlannerPorts } from "../application/gui-planning.js";
import { createGuiHandler } from "../application/gui-routes.js";
import type { PreviewOutcome, ReviewPorts } from "../application/gui-review.js";
import { reviewWorktreePath, runMergeMessage } from "../core/automation.js";
import { ENVIRONMENT_FOLDER } from "../core/constants/environment.js";
import { ENVIRONMENT_FILE_PATH, REVIEW_ENVIRONMENT_MISSING, REVIEW_ENVIRONMENT_SET_UP } from "../core/environment.js";
import { GUI_DEFAULT_PORT, GUI_HOST, GUI_TOKEN_BYTES, GUI_TOKEN_QUERY } from "../core/constants/gui.js";
import { PLAN_ATTACHMENTS_FOLDER } from "../core/constants/agents.js";
import { STYLE_GUIDE_PATH } from "../core/design.js";
import { AgentSessionError, UsageError } from "../core/errors.js";
import type { JobRequest } from "../core/gui.js";
import { LIMITS } from "../core/constants/limits.js";
import { luseenBin } from "./luseen-bin.js";
import { resolveModelAndEffort } from "./generate-command.js";
import { isEmptyProject, newProjectTask, openNewProjectSession, projectPorts } from "./new-project-ports.js";
import { checkPlanning, pmSkill } from "./plan-command.js";
import { decisionPorts, documentPaths, planStoreFor, transcriptChecks, turnPorts } from "./planning-ports.js";
import type { CommandContext } from "./command-context.js";
import { projectFolder, readOverview } from "./tasks-command.js";

export interface GuiOptions {
  readonly dir?: string;
  readonly port?: number;
  readonly open: boolean;
  readonly json?: boolean;
}

export interface GuiDependencies {
  /** Starts `luseen` with these arguments in the project; replaced in tests. */
  readonly startJob?: (args: readonly string[], cwd: string) => JobProcess;
  /** Whether stdout is a terminal, so a person is there to see the browser open (FR-GUI-004). */
  readonly isTerminal?: boolean;
  /** How the canvas and transcripts are checked for changes; replaced in tests, so no real clock is used. */
  readonly every?: (ms: number, run: () => Promise<void>) => () => void;
}

function every(ms: number, run: () => Promise<void>): () => void {
  const timer = setInterval(() => void run(), ms);
  return () => {
    clearInterval(timer);
  };
}

/** Whether `luseen` has generated the project's documents (FR-GUI-014, FR-GUI-053). */
function documentsCheck(target: string): () => boolean {
  return () => existsSync(projectPaths(target, undefined).out);
}

/** FR-GUI-019, FR-GUI-037, FR-GUI-039: what the canvas is built from, and where transcripts are read. */
function canvasPorts(
  target: string,
  environment: NodeJS.ProcessEnv,
  repeat: (ms: number, run: () => Promise<void>) => () => void,
): CanvasPorts {
  let layoutChanges: Promise<unknown> = Promise.resolve();
  const listRuns = createRunLister(target);
  return {
    readSources: async () => {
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
    },
    readLayout: () => readLayout(target),
    hasDocuments: documentsCheck(target),
    isEmpty: () => isEmptyProject(target),
    newProjectTask: () => newProjectTask(target, planStoreFor(target)),
    updateLayout: (change) => {
      // One change at a time: a drag saved during Tidy up isn't overwritten by Tidy's older copy.
      const next = layoutChanges.then(async () => saveLayout(target, change(await readLayout(target))));
      layoutChanges = next.catch(() => undefined);
      return next;
    },
    locateTranscript: (session) =>
      locateTranscript(session.transcriptPath, session.id, path.join(claudeConfigFolder(environment), "projects")),
    readTranscript: readTranscriptLines,
    readTranscriptTail,
    readRunReview: createRunReviewReader(target, { environment }),
    readLimits: () => readPlanLimits(environment),
    readWorkflow: () => readProjectSettings(projectPaths(target, undefined).tool),
    now: () => new Date(),
    every: repeat,
  };
}

/** FR-GUI-097 to FR-GUI-099: a finished run's preview, from its own worktree, and its merge. */
function reviewPorts(target: string, environment: NodeJS.ProcessEnv): ReviewPorts {
  const git = { environment };
  /** The project's folder in the run's review worktree, relative to the project (QA run 1, DEF-3). */
  const projectIn = async (runId: string): Promise<string> =>
    path.posix.join(reviewWorktreePath(runId), (await readProjectPrefix(target, git)).replace(/\/$/, ""));
  const checkOut = async (run: { readonly runId: string; readonly runBranch: string }): Promise<string> => {
    await checkOutForReview(target, { runBranch: run.runBranch, worktree: reviewWorktreePath(run.runId) }, git);
    return projectIn(run.runId);
  };
  return {
    checkOut,
    preview: async (run, isSetUp): Promise<PreviewOutcome> => {
      const projectEnvironment = path.join(target, ENVIRONMENT_FOLDER);
      const reviewProject = path.join(target, await projectIn(run.runId));
      // FR-GUI-098: only an environment Set up preview just made becomes the project's, added to what's there.
      if (isSetUp && (await readEnvironmentFile(reviewProject)).kind === "valid")
        await cp(path.join(reviewProject, ENVIRONMENT_FOLDER), projectEnvironment, { recursive: true });
      const file = await readEnvironmentFile(target);
      if (file.kind === "missing") return { status: "needs-setup", detail: REVIEW_ENVIRONMENT_MISSING };
      if (file.kind === "invalid")
        return {
          status: "needs-setup",
          detail: `${ENVIRONMENT_FILE_PATH} isn't valid: ${file.problems.join("; ")}. ${REVIEW_ENVIRONMENT_SET_UP}`,
        };
      // FR-GUI-097: the older preview of this run is stopped before its files are replaced.
      if (existsSync(reviewProject)) await stopPreview(reviewProject, file.file);
      const folder = path.join(target, await checkOut(run));
      await cp(projectEnvironment, path.join(folder, ENVIRONMENT_FOLDER), { recursive: true });
      const started = await startPreview(folder, file.file);
      return { status: started.isRunning ? "started" : "failed", detail: started.detail };
    },
    merge: async (run, into) => {
      // FR-GUI-099: never while a run started anywhere is going.
      await checkNoRunGoing(target);
      return mergeRunBranch(target, { runBranch: run.runBranch, message: runMergeMessage(run), into }, git);
    },
  };
}

function waitForStop(signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) resolve();
    else
      signal.addEventListener(
        "abort",
        () => {
          resolve();
        },
        { once: true },
      );
  });
}

/**
 * FR-GUI-088, FR-GUI-089: runs a new project's step as a job, shown in Jobs, and waits for it. A failure says what
 * the command said.
 */
async function runSessionJob(jobs: Jobs, request: JobRequest, what: string): Promise<void> {
  const ended = await jobs.whenEnded(jobs.start(request).id);
  if (ended === undefined) throw new AgentSessionError(`${what} stopped: the GUI lost track of its job.`);
  if (ended.exitCode === 0) return;
  const result = resultOf(ended);
  const said =
    typeof result === "object" && result !== null && "message" in result && typeof result.message === "string"
      ? result.message
      : (ended.exitMeaning ?? `exit code ${String(ended.exitCode)}`);
  throw new AgentSessionError(`${what} stopped: ${said}`);
}

/**
 * FR-GUI-023, FR-PLAN-033: the Plan panel's planner, with the same checks, options, defaults and PM as
 * `luseen plan`. A turn's PM is stopped by its own signal (Stop) as well as by the GUI stopping.
 */
function plannerPorts(
  target: string,
  context: CommandContext,
  repeat: (ms: number, run: () => Promise<void>) => () => void,
  jobs: Jobs,
): PlannerPorts {
  const records = planStoreFor(target);
  const checks = transcriptChecks();
  // Made once, private to this user (mkdtemp gives 0700), on the first upload, and removed when the GUI stops.
  let uploadFolder: Promise<string> | undefined;
  const folder = (): Promise<string> => (uploadFolder ??= mkdtemp(path.join(os.tmpdir(), "luseen-plan-uploads-")));
  return {
    prepare: async (options, { isNewProject }) => {
      await checkPlanning(target, context, { isNewProject });
      const { model, effort } = await resolveModelAndEffort({ model: options.model, effort: options.effort }, context);
      const settings = {
        target,
        model,
        effort,
        timeoutMinutes: options.timeoutMinutes ?? LIMITS.timeoutMinutes.default,
      };
      return (signal) =>
        turnPorts(settings, records, { ...context, signal: AbortSignal.any([context.signal, signal]) });
    },
    isEmptyProject: () => isEmptyProject(target),
    project: (options) => {
      const settings = async () => resolveModelAndEffort({ model: options().model, effort: options().effort }, context);
      return projectPorts(target, records, {
        writeSpecs: async () => {
          const { model, effort } = await settings();
          await runSessionJob(jobs, { command: "project-specs", model, effort }, "Writing the specs");
        },
        writeDesign: async () => {
          const { model, effort } = await settings();
          await runSessionJob(jobs, { command: "project-design", model, effort }, "The design step");
        },
      });
    },
    records,
    decisions: decisionPorts(target, records),
    pmContext: () => ({ skill: pmSkill(target), ...documentPaths(target) }),
    newClaudeSession: () => {
      const claudeSessionId = randomUUID();
      return { claudeSessionId, transcriptPath: claudeTranscriptPath(context.environment, target, claudeSessionId) };
    },
    isRunning: isProcessRunning,
    pid: process.pid,
    now: () => new Date().toISOString(),
    transcriptExists: (transcriptPath) => existsSync(transcriptPath),
    isAnswered: checks.isAnswered,
    isWritten: checks.isWritten,
    readAttachment: async (planId, file) => {
      const folder = path.resolve(plansFolder(target), planId, PLAN_ATTACHMENTS_FOLDER);
      const resolved = path.resolve(folder, file);
      // Only a file directly in the session's attachments folder is ever read.
      if (path.dirname(resolved) !== folder) throw new UsageError("That isn't one of the session's files.");
      return readFile(resolved);
    },
    // Uploaded files wait outside the project until their message is sent, and are removed then (FR-PLAN-033).
    uploads: {
      save: async (bytes) => {
        const file = path.join(await folder(), randomUUID());
        await writeFile(file, bytes, { mode: 0o600 });
        return file;
      },
      remove: (file) => rm(file, { force: true }),
      clear: async () => {
        if (uploadFolder === undefined) return;
        await rm(await uploadFolder, { recursive: true, force: true });
        uploadFolder = undefined;
      },
    },
    transcripts: {
      locate: (transcriptPath, claudeSessionId) =>
        locateTranscript(
          transcriptPath,
          claudeSessionId,
          path.join(claudeConfigFolder(context.environment), "projects"),
        ),
      read: readTranscriptLines,
    },
    every: repeat,
  };
}

/** FR-GUI-001 to FR-GUI-007: serves the GUI on this machine until Ctrl+C or SIGTERM. */
export async function runGuiCommand(
  given: string | undefined,
  options: GuiOptions,
  context: CommandContext,
  dependencies: GuiDependencies = {},
): Promise<void> {
  const target = await projectFolder(options.dir ?? given);
  const lock = await acquireGuiLock(target);
  // Closing the terminal stops the GUI as SIGTERM does, so its jobs, which no longer get the terminal's
  // signals, are stopped too (FR-GUI-036).
  const onHangup = (): void => {
    process.kill(process.pid, "SIGTERM");
  };
  process.on("SIGHUP", onHangup);
  try {
    const startJob =
      dependencies.startJob ??
      ((args: readonly string[], cwd: string) =>
        startProcess(process.execPath, [luseenBin(), ...args], { cwd, environment: context.environment }));
    const jobs = createJobs({
      start: (args) => startJob(args, target),
      now: () => new Date(),
      later: (ms, run) => {
        const timer = setTimeout(run, ms);
        return () => {
          clearTimeout(timer);
        };
      },
    });
    // FR-GUI-003: a new token each time the GUI starts, never saved anywhere.
    const token = randomBytes(GUI_TOKEN_BYTES).toString("base64url");
    let port = 0;
    const planner = createPlanner(plannerPorts(target, context, dependencies.every ?? every, jobs));
    const handle = createGuiHandler({
      get port() {
        return port;
      },
      token,
      project: {
        name: path.basename(target),
        folder: target,
        hasDocuments: documentsCheck(target),
        readMcpConfig: () => readMcpConfig(target),
        isEmpty: () => isEmptyProject(target),
        newProject: async () => {
          const open = await openNewProjectSession(planStoreFor(target));
          return open?.project === undefined || open.project === null
            ? null
            : { planId: open.id, phase: open.project.phase };
        },
        readStyleGuide: () =>
          readFile(path.join(target, STYLE_GUIDE_PATH), "utf8").catch((error: unknown) => {
            // No style guide yet is "not found"; anything else, such as no permission, is a real error.
            if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
            throw error;
          }),
        // FR-GUI-091: never while a run started elsewhere is going.
        commitProject: async () => {
          await checkNoRunGoing(target);
          return commitProject(target, context.environment);
        },
      },
      jobs,
      readAsset: createAssetReader(),
      canvas: canvasPorts(target, context.environment, dependencies.every ?? every),
      answers: { update: (key, decide) => openWorkflowStore(target).update(key, decide), now: () => new Date() },
      readRunFiles: (runId) => readRunFiles(target, runId),
      saveRunAnswer: (runId, taskId, answer) => saveRunAnswer(target, runId, taskId, answer),
      review: reviewPorts(target, context.environment),
      planner,
    });
    const server = await startGuiServer({
      host: GUI_HOST,
      port: options.port ?? GUI_DEFAULT_PORT,
      isPortFixed: options.port !== undefined,
      handle,
    });
    port = server.port;
    try {
      await lock.setPort(port);
      const url = `http://${GUI_HOST}:${port}/?${GUI_TOKEN_QUERY}=${token}`;
      context.reporter.info(`luseen GUI for ${target}. Press Ctrl+C to stop.`);
      context.reporter.result(options.json === true ? JSON.stringify({ url, port }) : url);
      if (options.open && (dependencies.isTerminal ?? process.stdout.isTTY)) {
        await openInBrowser(url, context.environment).catch((error: unknown) => {
          const reason = error instanceof Error ? error.message : String(error);
          context.reporter.warn(`Couldn't open your browser (${reason}). Open the link above instead.`);
        });
      }
      await waitForStop(context.signal);
    } finally {
      // FR-GUI-005: the jobs are stopped first, so none is left running without the GUI. A planning session
      // still going saves nothing (FR-GUI-025).
      await Promise.all([jobs.stopAll(), planner.shutdown()]);
      await server.close();
    }
  } finally {
    process.off("SIGHUP", onHangup);
    await lock.release();
  }
}
