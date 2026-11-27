/** Answers each request to the local GUI: access first, then the route (spec: gui). */
import { GUI_MAX_UPLOAD_BODY_BYTES, HTTP_STATUS } from "../core/constants/gui.js";
import { UncommittedProjectError, UsageError } from "../core/errors.js";
import { describeProjectCommit, type ProjectCommit } from "../core/project-commit.js";
import {
  blockingCommit,
  checkAccess,
  jobRequestSchema,
  matchRoute,
  planDecisionSchema,
  planDesignSchema,
  SESSION_JOBS,
  STYLE_GUIDE_HEADERS,
  planAnswersSchema,
  planMessageSchema,
  planOpenSchema,
  planRequestSchema,
  planUploadCheckSchema,
  planUploadSchema,
  runAnswerRequestSchema,
  runMergeRequestSchema,
  SECURITY_HEADERS,
  tokenCookie,
  type GuiRequest,
  type GuiResponse,
} from "../core/gui.js";
import {
  findSession,
  readCanvas,
  readSessionTranscript,
  saveCanvasLayout,
  streamCanvas,
  streamTranscript,
  tidyCanvasFrame,
  type CanvasPorts,
} from "./gui-canvas.js";
import { ENVIRONMENT_CONSENT_MESSAGE } from "../core/environment.js";
import { mcpInfo, type McpFile } from "../core/gui-setup.js";
import { AUTO_LIMITS } from "../core/constants/agents.js";
import { LIMITS } from "../core/constants/limits.js";
import { PROVIDER_CHOICES } from "../core/constants/llm.js";
import { ENVIRONMENT_MAX_BUDGET_USD } from "../core/constants/environment.js";
import type { RunFiles } from "../core/automation.js";
import { answerChange, type AnswerPorts } from "./gui-answers.js";
import { attachmentProblem } from "../core/planning.js";
import type { Planner } from "./gui-planning.js";
import type { Jobs } from "./gui-jobs.js";
import { askAuto } from "./gui-auto.js";
import { askGenerate } from "./gui-setup.js";
import { findReviewRun, type ReviewPorts } from "./gui-review.js";

export interface GuiProject {
  readonly name: string;
  readonly folder: string;
  readonly hasDocuments: () => boolean;
  /** FR-GUI-018: the project's `.mcp.json`, if any. */
  readonly readMcpConfig: () => Promise<McpFile>;
  /** FR-GUI-085: an empty folder, which starts a new project, and the phase of a new project's open session. */
  readonly isEmpty: () => Promise<boolean>;
  readonly newProject: () => Promise<{ readonly planId: string; readonly phase: string } | null>;
  /** FR-GUI-089: the design system's style guide, or undefined when there's none. */
  readonly readStyleGuide: () => Promise<string | undefined>;
  /** FR-GUI-091: commits the project as `luseen auto --commit` does, with no Claude usage. */
  readonly commitProject: () => Promise<ProjectCommit>;
}

export interface GuiPorts {
  readonly port: number;
  readonly token: string;
  readonly project: GuiProject;
  readonly jobs: Jobs;
  /** One of the GUI's own bundled files, by name (FR-GUI-010). */
  readonly readAsset: (name: string) => Promise<string>;
  readonly canvas: CanvasPorts;
  /** FR-GUI-038: the changes' saved states, to answer a waiting question. */
  readonly answers: AnswerPorts;
  /** FR-GUI-023, FR-PLAN-033: the planning session open in the Plan panel. */
  readonly planner: Planner;
  /** FR-GUI-032: a run's report and logs, or undefined when there's no such run. */
  readonly readRunFiles: (runId: string) => Promise<RunFiles | undefined>;
  /** FR-GUI-092: saves the answer to a task's question in a run, refused when the task isn't asking. */
  readonly saveRunAnswer: (runId: string, taskId: number, answer: string) => Promise<void>;
  /** FR-GUI-097 to FR-GUI-099: a finished run's preview, its environment's setup and its merge. */
  readonly review: ReviewPorts;
}

const CONTENT_TYPES: Readonly<Record<string, string>> = {
  html: "text/html; charset=utf-8",
  js: "text/javascript; charset=utf-8",
  css: "text/css; charset=utf-8",
};
const JSON_TYPE = "application/json; charset=utf-8";

function json(status: number, data: unknown, headers: Readonly<Record<string, string>> = {}): GuiResponse {
  return {
    kind: "body",
    status,
    headers: { ...SECURITY_HEADERS, "content-type": JSON_TYPE, ...headers },
    body: JSON.stringify(data),
  };
}

async function file(
  ports: GuiPorts,
  name: string,
  headers: Readonly<Record<string, string>> = {},
): Promise<GuiResponse> {
  const type = CONTENT_TYPES[name.slice(name.lastIndexOf(".") + 1)] ?? "text/plain; charset=utf-8";
  return {
    kind: "body",
    status: HTTP_STATUS.ok,
    headers: { ...SECURITY_HEADERS, "content-type": type, ...headers },
    body: await ports.readAsset(name),
  };
}

const NOT_FOUND = { error: "Not found." };

/** The first issue's own message, such as a value the CLI would refuse, in its words (FR-GUI-015). */
function firstMessage(issues: readonly { readonly message: string }[]): string {
  return issues[0]?.message ?? "That request isn't valid.";
}

/** Runs `answer`, replying with what the CLI or the session refused, in its words, as a conflict. */
async function refusedAsConflict(
  answer: () =>
    { readonly status: number; readonly data: unknown } | Promise<{ readonly status: number; readonly data: unknown }>,
): Promise<GuiResponse> {
  try {
    const { status, data } = await answer();
    return json(status, data);
  } catch (error) {
    if (error instanceof UsageError) return json(HTTP_STATUS.conflict, { error: error.message });
    throw error;
  }
}

/** FR-PLAN-033: a change to the Plan panel, answered with the panel as it is then, or what was refused. */
function planChange(ports: GuiPorts, change: () => void | Promise<void>): Promise<GuiResponse> {
  return refusedAsConflict(async () => {
    await change();
    return { status: HTTP_STATUS.ok, data: { plan: await ports.planner.view() } };
  });
}

/**
 * FR-GUI-031: stops the auto run the GUI started, as Ctrl+C does. A run started elsewhere is left alone, and the
 * reply names the process to stop. Only one auto job runs at a time, so the running one is the live run.
 */
async function stopRun(ports: GuiPorts): Promise<GuiResponse> {
  const job = ports.jobs.list().find((item) => item.kind === "auto" && item.isRunning);
  if (job !== undefined) {
    ports.jobs.cancel(job.id);
    return json(HTTP_STATUS.accepted, { cancelling: job.id });
  }
  const live = (await ports.canvas.readSources()).runs.find((run) => run.isLive);
  if (live === undefined) return json(HTTP_STATUS.conflict, { error: "No automated run is going." });
  const process = live.pid === null ? "its process" : `process ${live.pid}`;
  return json(HTTP_STATUS.conflict, {
    error: `Run ${live.state.runId} wasn't started from this GUI. Stop it with Ctrl+C in its terminal, or stop ${process}.`,
  });
}

type ReviewAction = "run-preview" | "run-preview-setup" | "run-merge";

/**
 * FR-GUI-097 to FR-GUI-099: Preview, Set up preview and Merge, only on a roadmap's review run (FR-GUI-010). None
 * runs beside a job that changes the project's files, or beside another of them, so two merges never meet.
 */
interface ReviewState {
  /** A Preview, Set up preview or Merge is going. Commit the project and new jobs wait for it too. */
  isBusy: boolean;
  /** Runs whose Set up preview succeeded, so their next Preview adopts the environment it made (FR-GUI-098). */
  readonly setUp: Set<string>;
}

const REVIEW_BUSY = "A preview or merge is already in progress. Try again when it ends.";

async function reviewRun(
  ports: GuiPorts,
  action: ReviewAction,
  runId: string,
  request: GuiRequest,
  busy: ReviewState,
): Promise<GuiResponse> {
  const { readRunReview } = ports.canvas;
  const run =
    readRunReview === undefined
      ? undefined
      : await findReviewRun(await ports.canvas.readSources(), readRunReview, runId);
  if (run === undefined) return json(HTTP_STATUS.notFound, NOT_FOUND);
  const blocker = blockingCommit(ports.jobs.list());
  if (blocker !== undefined)
    return json(HTTP_STATUS.conflict, { error: `Wait until ${blocker.command} (${blocker.id}) ends.` });
  const merge = action === "run-merge" ? runMergeRequestSchema.safeParse(await request.readBody()) : undefined;
  if (merge?.success === false) return json(HTTP_STATUS.badRequest, { error: firstMessage(merge.error.issues) });
  if (busy.isBusy) return json(HTTP_STATUS.conflict, { error: REVIEW_BUSY });
  busy.isBusy = true;
  try {
    switch (action) {
      case "run-preview": {
        const isSetUp = busy.setUp.delete(runId);
        return json(HTTP_STATUS.ok, { preview: await ports.review.preview(run.state, isSetUp) });
      }
      case "run-preview-setup": {
        const folder = await ports.review.checkOut(run.state);
        const job = ports.jobs.start({ command: "review-environment", folder });
        busy.setUp.delete(runId);
        // Marked before the page hears the job ended, since both hear it from the same event.
        const watch = ports.jobs.subscribe(job.id, (event) => {
          if (event.type !== "end") return;
          if (event.job.exitCode === 0) busy.setUp.add(runId);
          watch?.stop();
        });
        if (watch !== undefined && !watch.job.isRunning && watch.job.exitCode === 0) busy.setUp.add(runId);
        return json(HTTP_STATUS.created, { job });
      }
      case "run-merge": {
        const branch = await ports.review.merge(run.state, merge?.success === true ? merge.data.into : "");
        return json(HTTP_STATUS.ok, { message: `Merged ${run.state.runBranch} into ${branch}.` });
      }
    }
  } catch (error) {
    // FR-GUI-099: uncommitted changes are fixed by committing the project, so the page can offer it.
    if (error instanceof UncommittedProjectError)
      return json(HTTP_STATUS.conflict, { error: error.message, fix: error.fix });
    if (error instanceof UsageError) return json(HTTP_STATUS.conflict, { error: error.message });
    throw error;
  } finally {
    busy.isBusy = false;
  }
}

export function createGuiHandler(ports: GuiPorts): (request: GuiRequest) => Promise<GuiResponse> {
  const reviewing: ReviewState = { isBusy: false, setUp: new Set() };
  return async (request) => {
    const access = checkAccess(request, ports);
    // FR-GUI-008: a refused request learns nothing about the project.
    if (access.kind === "denied")
      return json(access.status, {
        error:
          access.status === HTTP_STATUS.unauthorized ? "Open the GUI with the link luseen gui printed." : "Forbidden.",
      });
    const route = matchRoute(request.method, request.path);
    if (route === undefined) return json(HTTP_STATUS.notFound, NOT_FOUND);
    switch (route.name) {
      case "page":
        return file(
          ports,
          "index.html",
          access.isFirstLoad ? { "set-cookie": tokenCookie(ports.port, ports.token) } : {},
        );
      case "asset":
        return file(ports, route.file);
      case "project":
        return json(HTTP_STATUS.ok, {
          name: ports.project.name,
          folder: ports.project.folder,
          hasDocuments: ports.project.hasDocuments(),
        });
      case "jobs":
        return json(HTTP_STATUS.ok, { jobs: ports.jobs.list() });
      case "setup":
        // FR-GUI-014, FR-GUI-017, FR-GUI-018: what Setup shows besides its jobs.
        return json(HTTP_STATUS.ok, {
          hasDocuments: ports.project.hasDocuments(),
          isEmpty: await ports.project.isEmpty(),
          newProject: await ports.project.newProject(),
          environmentConsent: ENVIRONMENT_CONSENT_MESSAGE,
          mcp: mcpInfo(await ports.project.readMcpConfig()),
          // The CLI's own defaults and choices, so the page never keeps a copy that goes stale.
          defaults: {
            limits: Object.fromEntries(Object.entries(LIMITS).map(([name, limit]) => [name, limit.default])),
            environmentBudgetUsd: ENVIRONMENT_MAX_BUDGET_USD,
            // FR-GUI-027: Run with AI's developers default.
            autoDevelopers: AUTO_LIMITS.developers.default,
            // FR-AUTO-056: Run with AI's attempts per task default.
            autoAttempts: AUTO_LIMITS.attempts.default,
            providers: PROVIDER_CHOICES,
          },
        });
      case "start-job": {
        // Code review run 1: nothing starts beside a merge or a preview that's replacing files.
        if (reviewing.isBusy) return json(HTTP_STATUS.conflict, { error: REVIEW_BUSY });
        const parsed = jobRequestSchema.safeParse(await request.readBody());
        if (!parsed.success) {
          // FR-GUI-015: an option value the CLI would refuse is named in the CLI's own words.
          const refused = parsed.error.issues.find((issue) => issue.code === "custom");
          return json(HTTP_STATUS.badRequest, {
            error: refused?.message ?? "That isn't a command the GUI can run.",
            issues: parsed.error.issues,
          });
        }
        // FR-GUI-088: a new project's own jobs start only from its planning session.
        if (SESSION_JOBS.has(parsed.data.command))
          return json(HTTP_STATUS.badRequest, { error: "That isn't a command the GUI can run." });
        try {
          // FR-GUI-016: unanswered, generate gets the CLI's questions back, and no generate job starts.
          if (parsed.data.command === "generate" && !parsed.data.confirmed)
            return json(HTTP_STATUS.ok, await askGenerate(ports.jobs, parsed.data.options));
          // FR-GUI-027: unconfirmed, a run gets its plan back, and nothing starts.
          if (parsed.data.command === "auto" && !parsed.data.confirmed)
            return json(HTTP_STATUS.ok, { plan: await askAuto(ports.jobs, parsed.data.options) });
          return json(HTTP_STATUS.created, { job: ports.jobs.start(parsed.data) });
        } catch (error) {
          // FR-GUI-028: a refusal that committing the project fixes says so, so the dialog can offer it.
          if (error instanceof UncommittedProjectError)
            return json(HTTP_STATUS.conflict, { error: error.message, fix: error.fix });
          if (error instanceof UsageError) return json(HTTP_STATUS.conflict, { error: error.message });
          throw error;
        }
      }
      case "job": {
        const job = ports.jobs.get(route.id);
        return job === undefined ? json(HTTP_STATUS.notFound, NOT_FOUND) : json(HTTP_STATUS.ok, { job });
      }
      case "job-events": {
        if (ports.jobs.get(route.id) === undefined) return json(HTTP_STATUS.notFound, NOT_FOUND);
        return {
          kind: "events",
          headers: SECURITY_HEADERS,
          open: (send, finish) => {
            const subscription = ports.jobs.subscribe(route.id, (event) => {
              send(event.type, event);
              if (event.type === "end") finish();
            });
            if (subscription === undefined) return () => undefined;
            send("job", { job: subscription.job });
            // A finished job has nothing more to send.
            if (!subscription.job.isRunning) finish();
            return subscription.stop;
          },
        };
      }
      case "canvas":
        return json(HTTP_STATUS.ok, await readCanvas(ports.canvas));
      case "canvas-events":
        return { kind: "events", headers: SECURITY_HEADERS, open: (send) => streamCanvas(ports.canvas, send) };
      case "save-layout": {
        const layout = await saveCanvasLayout(ports.canvas, await request.readBody());
        return layout === undefined
          ? json(HTTP_STATUS.badRequest, { error: "That isn't a canvas layout." })
          : json(HTTP_STATUS.ok, { layout });
      }
      case "tidy-layout": {
        const tidied = await tidyCanvasFrame(ports.canvas, await request.readBody());
        if (tidied.status === "done") return json(HTTP_STATUS.ok, { layout: tidied.layout });
        return tidied.status === "unknown"
          ? json(HTTP_STATUS.notFound, NOT_FOUND)
          : json(HTTP_STATUS.badRequest, { error: "That isn't a frame on the canvas." });
      }
      case "session": {
        const session = await findSession(ports.canvas, route.id);
        if (session === undefined) return json(HTTP_STATUS.notFound, NOT_FOUND);
        return json(HTTP_STATUS.ok, { session, transcript: await readSessionTranscript(ports.canvas, session) });
      }
      case "session-events": {
        const session = await findSession(ports.canvas, route.id);
        if (session === undefined) return json(HTTP_STATUS.notFound, NOT_FOUND);
        return {
          kind: "events",
          headers: SECURITY_HEADERS,
          open: (send) => streamTranscript(ports.canvas, session, send),
        };
      }
      case "answer": {
        let result: Awaited<ReturnType<typeof answerChange>>;
        try {
          result = await answerChange(ports.answers, route.key, await request.readBody());
        } catch (error) {
          // A workflow state that can't be read is named, with how to fix it, as `luseen approve` names it.
          if (error instanceof UsageError) return json(HTTP_STATUS.conflict, { error: error.message });
          throw error;
        }
        switch (result.status) {
          case "answered":
            return json(HTTP_STATUS.ok, { message: result.message });
          case "unknown":
            return json(HTTP_STATUS.notFound, NOT_FOUND);
          case "invalid":
            return json(HTTP_STATUS.badRequest, { error: result.message });
          case "changed":
            return json(HTTP_STATUS.conflict, { error: result.message });
        }
      }
      case "run-files": {
        try {
          const files = await ports.readRunFiles(route.id);
          return files === undefined ? json(HTTP_STATUS.notFound, NOT_FOUND) : json(HTTP_STATUS.ok, files);
        } catch (error) {
          if (error instanceof UsageError) return json(HTTP_STATUS.conflict, { error: error.message });
          throw error;
        }
      }
      case "run-answer": {
        const parsed = runAnswerRequestSchema.safeParse(await request.readBody());
        if (!parsed.success) return json(HTTP_STATUS.badRequest, { error: firstMessage(parsed.error.issues) });
        const { answer } = parsed.data;
        return refusedAsConflict(async () => {
          await ports.saveRunAnswer(route.runId, route.taskId, answer);
          return { status: HTTP_STATUS.ok, data: { message: `Sent your answer to task #${route.taskId}.` } };
        });
      }
      case "stop-run":
        return stopRun(ports);
      case "run-preview":
      case "run-preview-setup":
      case "run-merge":
        return reviewRun(ports, route.name, route.runId, request, reviewing);
      case "commit-project": {
        if (reviewing.isBusy) return json(HTTP_STATUS.conflict, { error: REVIEW_BUSY });
        const blocker = blockingCommit(ports.jobs.list());
        if (blocker !== undefined)
          return json(HTTP_STATUS.conflict, {
            error: `Can't commit the project while ${blocker.command} (${blocker.id}) is running.`,
          });
        return refusedAsConflict(async () => {
          const commit = await ports.project.commitProject();
          return { status: HTTP_STATUS.ok, data: { commit, message: describeProjectCommit(commit) } };
        });
      }
      case "plan":
        return json(HTTP_STATUS.ok, { plan: await ports.planner.view() });
      case "plan-events":
        return {
          kind: "events",
          headers: SECURITY_HEADERS,
          open: (send) => ports.planner.stream(send),
        };
      case "plan-start": {
        // FR-GUI-023: a value `luseen plan` would refuse is named in its own words.
        const parsed = planRequestSchema.safeParse(await request.readBody());
        if (!parsed.success) return json(HTTP_STATUS.badRequest, { error: firstMessage(parsed.error.issues) });
        const plan = parsed.data;
        return refusedAsConflict(async () => {
          await ports.planner.start(plan);
          return { status: HTTP_STATUS.created, data: { plan: await ports.planner.view() } };
        });
      }
      case "plan-open": {
        const parsed = planOpenSchema.safeParse(await request.readBody());
        if (!parsed.success) return json(HTTP_STATUS.badRequest, { error: firstMessage(parsed.error.issues) });
        const { planId, ...options } = parsed.data;
        return planChange(ports, () => ports.planner.open(planId, options));
      }
      case "plan-new":
        return planChange(ports, () => ports.planner.newSession());
      case "plan-message": {
        const parsed = planMessageSchema.safeParse(await request.readBody());
        if (!parsed.success) return json(HTTP_STATUS.badRequest, { error: firstMessage(parsed.error.issues) });
        const message = parsed.data;
        return planChange(ports, () => ports.planner.send(message));
      }
      case "plan-propose":
        return planChange(ports, () => ports.planner.proposeNow());
      case "plan-picks":
      case "plan-answers": {
        const parsed = planAnswersSchema.safeParse(await request.readBody());
        if (!parsed.success) return json(HTTP_STATUS.badRequest, { error: firstMessage(parsed.error.issues) });
        const { answers } = parsed.data;
        return planChange(ports, () =>
          route.name === "plan-picks" ? ports.planner.pick(answers) : ports.planner.answer(answers),
        );
      }
      case "plan-stop":
        return planChange(ports, () => {
          ports.planner.stop();
        });
      case "plan-retry":
        return planChange(ports, () => ports.planner.retry());
      case "plan-approve":
      case "plan-cancel": {
        const parsed = planDecisionSchema.safeParse(await request.readBody());
        if (!parsed.success) return json(HTTP_STATUS.badRequest, { error: firstMessage(parsed.error.issues) });
        const { planId } = parsed.data;
        return refusedAsConflict(async () => {
          const message =
            route.name === "plan-approve" ? await ports.planner.approve(planId) : await ports.planner.cancel(planId);
          return { status: HTTP_STATUS.ok, data: { message, plan: await ports.planner.view() } };
        });
      }
      case "plan-design": {
        const parsed = planDesignSchema.safeParse(await request.readBody());
        if (!parsed.success) return json(HTTP_STATUS.badRequest, { error: firstMessage(parsed.error.issues) });
        return refusedAsConflict(async () => ({
          status: HTTP_STATUS.ok,
          data: {
            message: await ports.planner.continueWithoutDesign(parsed.data.planId),
            plan: await ports.planner.view(),
          },
        }));
      }
      case "style-guide": {
        const page = await ports.project.readStyleGuide();
        if (page === undefined) return json(HTTP_STATUS.notFound, NOT_FOUND);
        return { kind: "body", status: HTTP_STATUS.ok, headers: STYLE_GUIDE_HEADERS, body: page };
      }
      case "plan-upload": {
        const parsed = planUploadSchema.safeParse(await request.readBody(GUI_MAX_UPLOAD_BODY_BYTES));
        if (!parsed.success) return json(HTTP_STATUS.badRequest, { error: firstMessage(parsed.error.issues) });
        const { name, contentBase64, pageId } = parsed.data;
        return refusedAsConflict(async () => ({
          status: HTTP_STATUS.created,
          data: { upload: await ports.planner.upload(name, contentBase64, pageId) },
        }));
      }
      case "plan-upload-check": {
        const parsed = planUploadCheckSchema.safeParse(await request.readBody());
        if (!parsed.success) return json(HTTP_STATUS.badRequest, { error: firstMessage(parsed.error.issues) });
        return json(HTTP_STATUS.ok, { problem: attachmentProblem(parsed.data) ?? null });
      }
      case "plan-attachment": {
        const found = await ports.planner.attachment(route.planId, route.file);
        if (found === undefined) return json(HTTP_STATUS.notFound, NOT_FOUND);
        return {
          kind: "body",
          status: HTTP_STATUS.ok,
          headers: { ...SECURITY_HEADERS, "content-type": found.contentType },
          body: found.bytes,
        };
      }
      case "plan-remove-upload":
        await ports.planner.removeUpload(route.id);
        return json(HTTP_STATUS.ok, { removed: route.id });
      case "cancel-job": {
        const outcome = ports.jobs.cancel(route.id);
        if (outcome === "unknown") return json(HTTP_STATUS.notFound, NOT_FOUND);
        return outcome === "ended"
          ? json(HTTP_STATUS.conflict, { error: `${route.id} has already ended.` })
          : json(HTTP_STATUS.accepted, { cancelling: route.id });
      }
    }
  };
}
