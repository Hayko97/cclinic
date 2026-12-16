/** `luseen mcp` and `luseen approve`: the MCP server, and answering its questions in a terminal (spec: mcp-server). */
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { readFile, realpath } from "node:fs/promises";
import path from "node:path";
import { execFile } from "node:child_process";
import type { Readable } from "node:stream";
import { promisify } from "node:util";
import {
  listChangedFiles,
  readCurrentBranch,
  readFileAtCommit,
  readHeadCommit,
  readWorkSince,
} from "../adapters/git/git-repository.js";
import { createMcpServer, type McpConnection } from "../adapters/mcp/mcp-server.js";
import { startPreview } from "../adapters/preview/preview-runner.js";
import { projectPaths } from "../adapters/storage/document-store.js";
import { findRunHoldingTask, readRunState } from "../adapters/storage/run-store.js";
import { readEnvironmentFile } from "../adapters/storage/environment-store.js";
import { openTaskStore, type OpenMode, type TaskStore } from "../adapters/storage/task-store.js";
import { openWorkflowStore } from "../adapters/storage/workflow-store.js";
import { readProjectSettings } from "../adapters/storage/project-settings.js";
import { switchProject } from "./workflow-switch-command.js";
import { createPlanTools } from "../application/plan-tools.js";
import { approveProposal, cancelSession, releaseSessionHold } from "../application/planning-session.js";
import {
  createNotSetUpTools,
  createWorkflowTools,
  type RunSummary,
  type WorkflowTool,
} from "../application/workflow-tools.js";
import { approveBrief, describeProjectStep } from "../application/new-project.js";
import type { PlanRecords } from "../application/planning-session.js";
import {
  dryRunPreviewSchema,
  luseenCommand,
  PROJECT_SPECS_ARGS,
  projectHeldElsewhere,
  type FolderSetup,
} from "../core/onboarding.js";
import { SETUP_ESTIMATE_MAX_BUFFER_BYTES, SETUP_ESTIMATE_TIMEOUT_MS } from "../core/constants/limits.js";
import { isEmptyProject, openNewProjectSession, projectPorts } from "./new-project-ports.js";
import { luseenBin } from "./luseen-bin.js";
import { TOOL_FOLDER_NAME } from "../core/constants/paths.js";
import {
  ASK_USER_QUESTION_TOOL,
  CLAUDE_MCP_CLIENT_NAME,
  CLAUDE_SETTINGS_FILE,
  FILE_EDIT_TOOLS,
  MCP_SERVER_NAME,
  SESSION_LINK_LOCK_WAIT_MS,
  SESSION_LINK_TIMEOUT_MS,
} from "../core/constants/workflow.js";
import { hasCardHook } from "../core/mcp-config.js";
import { editedFileInputSchema, isTrackableFile, withFiles } from "../core/change-files.js";
import { readTranscriptLines } from "../adapters/transcripts/transcript-reader.js";
import { ENVIRONMENT_FILE_PATH, ENVIRONMENT_MISSING_FOR_PREVIEW } from "../core/environment.js";
import { UsageError } from "../core/errors.js";
import { isBroadTarget } from "../core/exclusion-rules.js";
import { ENV_VARS } from "../core/constants/llm.js";
import { renderOverview } from "../core/tasks.js";
import {
  answerPending,
  isStillWaiting,
  APPROVERS,
  hookInputSchema,
  answerChoices,
  cardResultSchema,
  findCardResult,
  isNotesAnswer,
  recordCardAnswer,
  linkSession,
  type Approver,
  type WorkflowState,
} from "../core/workflow.js";
import {
  isPlanToolCall,
  linkClaudeSession,
  planIdOfToolCall,
  placeName,
  PROPOSAL_ANSWERS,
  renderWaitingProposal,
  type PlanSession,
} from "../core/planning.js";
import type { CommandContext } from "./command-context.js";
import { askText, chooseFrom, isInteractive } from "./menus.js";
import { decisionPorts, documentPaths, planStoreFor } from "./planning-ports.js";
import { isProcessRunning } from "../adapters/storage/file-lock.js";
import { projectFolder, readOverview, switchTask } from "./tasks-command.js";

const runFile = promisify(execFile);

export interface McpOptions {
  readonly dir?: string;
  readonly approver: string;
  readonly run?: string;
  readonly task?: number;
  /** FR-MCP-046: serve only this planning session's tools, for a PM turn luseen drives. */
  readonly plan?: string;
}

/** FR-MCP-002: pm-agent needs to know its run and its task; it has no dollar budget (FR-MCP-036). */
function parseApprover(options: McpOptions): Approver {
  const approver = APPROVERS.find((name) => name === options.approver);
  if (approver === undefined) throw new UsageError(`--approver must be ${APPROVERS.join(" or ")}.`);
  if (approver === "pm-agent") {
    for (const [option, value] of [
      ["--run", options.run],
      ["--task", options.task],
    ] as const) {
      if (value === undefined) throw new UsageError(`--approver pm-agent needs ${option}.`);
    }
    throw new UsageError("The pm-agent approver isn't available yet. Use --approver user.");
  }
  return approver;
}

function useTasksIn(toolFolder: string) {
  return <T>(mode: OpenMode, run: (store: TaskStore | undefined) => T): T => {
    const store = openTaskStore(toolFolder, mode);
    try {
      return run(store);
    } finally {
      store?.close();
    }
  };
}

function summarizeRun(target: string) {
  return async (runId: string | undefined): Promise<RunSummary | undefined> => {
    const state = await readRunState(target, runId);
    if (state === undefined) return undefined;
    return {
      runId: state.runId,
      outcome: state.outcome,
      spentUsd: state.spentUsd,
      tasks: state.tasks.map(({ taskId, title, status, rounds, costUsd, reason }) => ({
        taskId,
        title,
        status,
        rounds,
        costUsd,
        reason,
      })),
    };
  };
}

/** This server, as the holder of the planning sessions Claude Code begins or resumes (FR-PLAN-032). */
const HOST_HOLDER = { place: "claude-code", pid: process.pid } as const;

/** FR-PLAN-044, FR-MCP-046: the planning tools, for Claude Code itself or for one session luseen drives. */
function planTools(
  target: string,
  connection: McpConnection,
  driven: PlanSession | undefined,
  context: { readonly version: string; readonly isEmptyFolder: boolean },
) {
  const ports = decisionPorts(target);
  return createPlanTools({
    ...ports,
    mode:
      driven === undefined
        ? { kind: "host", isNewProject: context.isEmptyFolder }
        : { kind: "driven", planId: driven.id, isNewProject: driven.target.kind === "new-project" },
    project: {
      ports: hostProjectPorts(target, ports.records, context.version),
      version: context.version,
      isEmptyFolder: () => isEmptyProject(target),
    },
    holder: HOST_HOLDER,
    ...documentPaths(target),
    isRunning: isProcessRunning,
    askUser: (question) => connection.askUser({ ...question, isNotesAsked: false }),
  });
}

/**
 * onboarding FR-ONB-019: Claude Code runs a new project's specs and design steps itself, as the tools' replies say, so
 * this server never runs them.
 */
function hostProjectPorts(target: string, records: PlanRecords, version: string) {
  return projectPorts(target, records, {
    writeSpecs: () => Promise.reject(new UsageError(`Run \`${luseenCommand(version, PROJECT_SPECS_ARGS)}\` first.`)),
    writeDesign: () => Promise.reject(new UsageError(`Run \`${luseenCommand(version, ["design", "--yes"])}\` first.`)),
  });
}

/**
 * onboarding FR-ONB-019: what to do next in the open new project's setup, changing nothing; a setup another place
 * (the terminal or another Claude Code conversation) is running is left to it.
 */
async function describeOpenSetup(target: string, version: string, session: PlanSession): Promise<string> {
  const { records } = decisionPorts(target);
  const holder = session.holder;
  // Held by a live terminal or other Claude Code conversation (QA: OBS-2), not by this server.
  if (holder !== null && holder.pid !== HOST_HOLDER.pid && isProcessRunning(holder.pid))
    return projectHeldElsewhere(
      session.id,
      holder.place === HOST_HOLDER.place ? ANOTHER_CLAUDE_CODE : placeName(holder.place),
    );
  return describeProjectStep(hostProjectPorts(target, records, version), session.id, version);
}

const ANOTHER_CLAUDE_CODE = "another Claude Code conversation";

/** onboarding FR-ONB-019: the step of the new project being set up after its brief, if there's one. */
async function projectSetupStep(target: string, version: string): Promise<string | undefined> {
  const session = await openNewProjectSession(decisionPorts(target).records);
  if (session === undefined || session.project === null || session.project.phase === "brief") return undefined;
  return describeOpenSetup(target, version, session);
}

/** FR-ONB-016: the estimate never reaches Anthropic's API, which would send the project's files. */
const ESTIMATE_HIDDEN_VARIABLES: readonly string[] = [
  ENV_VARS.ANTHROPIC_API_KEY,
  ENV_VARS.ANTHROPIC_AUTH_TOKEN,
  ENV_VARS.PROVIDER,
  ENV_VARS.LEGACY_PROVIDER,
];

/** FR-ONB-016: a home folder or a filesystem root is no project, so it's never scanned or set up. */
async function isBroadFolder(target: string): Promise<boolean> {
  const real = (folder: string) => realpath(folder).catch(() => folder);
  return isBroadTarget(await real(target), await real(homedir()));
}

/**
 * onboarding FR-ONB-016: what generation would read and cost here, from `luseen --dry-run --json`. It runs without an
 * API key or provider choice, so the estimate never sends the project's files anywhere before the user agrees. When it
 * can't be made, the setup question is asked without it.
 */
async function estimateSetup(target: string, environment: NodeJS.ProcessEnv): Promise<FolderSetup> {
  if (await isEmptyProject(target)) return { kind: "empty" };
  const offline = Object.fromEntries(
    Object.entries(environment).filter(([name]) => !ESTIMATE_HIDDEN_VARIABLES.includes(name)),
  );
  try {
    const { stdout } = await runFile(process.execPath, [luseenBin(), target, "--dry-run", "--json"], {
      timeout: SETUP_ESTIMATE_TIMEOUT_MS,
      maxBuffer: SETUP_ESTIMATE_MAX_BUFFER_BYTES,
      env: offline,
    });
    const preview = dryRunPreviewSchema.parse(JSON.parse(stdout));
    return {
      kind: "existing",
      files: preview.included.length,
      estimatedTokens: preview.estimatedTokens,
      estimatedCostUsd: preview.estimatedCostUsd,
    };
  } catch {
    // A dry run that fails, times out or prints something else still leaves the user's choice to make.
    return { kind: "existing", files: null };
  }
}

/** FR-MCP-046: a driven server serves one open session only. */
async function requireOpenPlan(target: string, planId: string): Promise<PlanSession> {
  const session = await planStoreFor(target).read(planId);
  if (session?.status !== "open") throw new UsageError(`There's no open planning session ${planId}.`);
  return session;
}

/** FR-PLAN-032: the sessions this server held are let go when Claude Code ends it. */
async function releaseHeldPlans(target: string): Promise<void> {
  const ports = decisionPorts(target);
  for (const session of (await ports.records.list()).sessions) {
    if (session.holder?.pid === process.pid) await releaseSessionHold(ports, session.id, HOST_HOLDER);
  }
}

/** The server for a project, with every tool and resource, not yet connected. */
export async function createProjectServer(options: McpOptions, context: CommandContext): Promise<McpConnection> {
  const target = await projectFolder(options.dir);
  const approverMode = parseApprover(options);
  const paths = projectPaths(target, undefined);
  const connection = createMcpServer({ name: MCP_SERVER_NAME, version: context.version });
  const { version } = context;
  if (options.plan !== undefined) {
    // FR-MCP-046, FR-MCP-048: a driven server serves a session of a project that is set up, or a new project's.
    const session = existsSync(paths.out) ? undefined : await planStoreFor(target).read(options.plan);
    if (!existsSync(paths.out) && (session?.status !== "open" || session.target.kind !== "new-project"))
      throw new UsageError(`There are no project documents in ${paths.out}. Run "luseen" in the project first.`);
    const driven = session ?? (await requireOpenPlan(target, options.plan));
    for (const tool of planTools(target, connection, driven, { version, isEmptyFolder: false }))
      connection.addTool(tool);
    return connection;
  }
  if (existsSync(paths.out)) {
    addProjectTools(target, approverMode, connection, context);
    return connection;
  }
  // FR-MCP-003, onboarding FR-ONB-016 to FR-ONB-021: before setup, how to set it up, and a new project's planning.
  const isBroad = await isBroadFolder(target);
  const openProjectStep = async () => {
    const session = await openNewProjectSession(decisionPorts(target).records);
    if (session === undefined) return undefined;
    return { planId: session.id, nextStep: await describeOpenSetup(target, version, session) };
  };
  // Two status calls at once after setup must offer the tools once.
  let upgraded: Promise<WorkflowTool> | undefined;
  const offered = [
    ...createNotSetUpTools({
      version,
      readSetup: () => estimateSetup(target, context.environment),
      isBroadFolder: () => Promise.resolve(isBroad),
      openProject: () => (isBroad ? Promise.resolve(undefined) : openProjectStep()),
      isSetUp: () => existsSync(paths.out),
      upgrade: async () => {
        upgraded ??= Promise.resolve().then(() => {
          for (const tool of offered) connection.removeTool(tool.name);
          return addProjectTools(target, approverMode, connection, context);
        });
        return (await upgraded).run({});
      },
    }),
    // FR-ONB-019: also while a new project's setup is open, though its brief made the folder no longer empty.
    ...(!isBroad &&
    ((await isEmptyProject(target)) || (await openNewProjectSession(decisionPorts(target).records)) !== undefined)
      ? planTools(target, connection, undefined, { version, isEmptyFolder: true })
      : []),
  ];
  for (const tool of offered) connection.addTool(tool);
  return connection;
}

/** Every tool and resource of a set-up project (FR-MCP-007); returns workflow_status. */
function addProjectTools(
  target: string,
  approverMode: Approver,
  connection: McpConnection,
  context: CommandContext,
): WorkflowTool {
  const paths = projectPaths(target, undefined);
  const git = { environment: context.environment };
  const documentsFolder = path.relative(target, paths.out).split(path.sep).join(path.posix.sep);
  const useTasks = useTasksIn(paths.tool);
  const { tools, resources } = createWorkflowTools({
    approverMode,
    states: openWorkflowStore(target),
    useTasks,
    roadmapText: () => useTasks("read", (store) => renderOverview(readOverview(store))),
    projectSetup: () => projectSetupStep(target, context.version),
    askUser: (question) => connection.askUser(question),
    currentBranch: () => readCurrentBranch(target, git),
    headCommit: () => readHeadCommit(target, git),
    readWorkSince: (baseCommit) => readWorkSince(target, baseCommit, git),
    changedFiles: () => listChangedFiles(target, git),
    runHoldingTask: (taskId) => findRunHoldingTask(target, taskId),
    readRun: summarizeRun(target),
    startPreview: async () => {
      const environment = await readEnvironmentFile(target);
      if (environment.kind === "valid") return startPreview(target, environment.file);
      return {
        isRunning: false,
        detail:
          environment.kind === "missing"
            ? ENVIRONMENT_MISSING_FOR_PREVIEW
            : `${ENVIRONMENT_FILE_PATH} isn't valid: ${environment.problems.join("; ")}`,
      };
    },
    readDocument: (relative) => readFile(path.join(paths.out, relative), "utf8").catch(() => undefined),
    readDocumentAt: (commit, relative) => readFileAtCommit(target, commit, `${documentsFolder}/${relative}`, git),
    documentsFolder,
    // Settings that can't be read mean no card hook, so the question is asked by elicitation as before.
    isCardMode: async () =>
      connection.clientName() === CLAUDE_MCP_CLIENT_NAME &&
      hasCardHook(await readFile(path.join(target, CLAUDE_SETTINGS_FILE), "utf8").catch(() => undefined)),
    // A transcript that can't be read confirms nothing, so the answer is refused and asked again (FR-MCP-062).
    readCardResult: async (transcriptPath, toolUseId) =>
      readTranscriptLines(transcriptPath)
        .then(({ lines }) => findCardResult(lines, toolUseId))
        .catch(() => undefined),
    readSettings: () => readProjectSettings(paths.tool),
    switchProject: (workflow) => switchProject(target, workflow, git),
    switchTask: (id, workflow) => switchTask(target, id, workflow),
    now: () => new Date().toISOString(),
  });
  const all = [
    ...tools,
    ...planTools(target, connection, undefined, { version: context.version, isEmptyFolder: false }),
  ];
  for (const tool of all) connection.addTool(tool);
  for (const resource of resources) connection.addResource(resource);
  const status = tools.find((tool) => tool.name === "workflow_status");
  if (status === undefined) throw new Error("workflow_status is missing from the workflow tools.");
  return status;
}

export async function runMcpCommand(options: McpOptions, context: CommandContext): Promise<void> {
  const connection = await createProjectServer(options, context);
  await connection.connect();
  context.reporter.debug("The luseen MCP server is running.");
  await connection.waitUntilClosed();
  const target = await projectFolder(options.dir);
  if (options.plan === undefined && existsSync(projectPaths(target, undefined).out)) await releaseHeldPlans(target);
}

/** FR-PLAN-069: a new project's brief waiting for the user's approval. */
function isBriefWaiting(session: PlanSession): boolean {
  return session.project?.phase === "brief" && session.project.brief !== null;
}

/** FR-PLAN-069: approves or cancels a new project's waiting brief, as brief_propose's own question does. */
async function answerBrief(target: string, session: PlanSession, context: CommandContext): Promise<void> {
  const brief = session.project?.brief;
  if (brief == null) return;
  const answer = await chooseFrom(
    `${brief.markdown.trim()}\n\nApprove the brief of planning session ${session.id}?`,
    PROPOSAL_ANSWERS.map((value) => ({ value, name: value })),
  );
  if (answer === "keep chatting") {
    context.reporter.result("The brief stays waiting. Tell the PM what to change.");
    return;
  }
  const ports = decisionPorts(target);
  if (answer === "cancel") {
    const cancelled = await cancelSession(ports, session.id, { pid: process.pid, isRunning: isProcessRunning });
    context.reporter.result(cancelled.message);
    return;
  }
  const saved = await approveBrief(hostProjectPorts(target, ports.records, context.version), session.id);
  context.reporter.result(
    `${saved}\n\nContinue in the Claude Code session that holds it, or run \`luseen plan --resume ${session.id}\`.`,
  );
}

/** FR-PLAN-045: a proposal a Claude Code session couldn't ask about, approved or cancelled here. */
async function answerProposal(target: string, session: PlanSession, context: CommandContext): Promise<void> {
  if (session.proposal === null) return;
  const answer = await chooseFrom(
    `${renderWaitingProposal(session.proposal, session.target)}\n\nApprove this proposal?`,
    PROPOSAL_ANSWERS.map((value) => ({ value, name: value })),
  );
  if (answer === "keep chatting") {
    context.reporter.result("The proposal stays waiting. Tell the PM what to change.");
    return;
  }
  const ports = decisionPorts(target);
  const decided =
    answer === "approve"
      ? await approveProposal(ports, session.id)
      : await cancelSession(ports, session.id, { pid: process.pid, isRunning: isProcessRunning });
  context.reporter.result(decided.message);
}

/** FR-MCP-029, FR-CLI-029: only a person at a terminal can answer, so an agent's shell can't. */
export async function runApproveCommand(given: string | undefined, context: CommandContext): Promise<void> {
  if (!isInteractive())
    throw new UsageError("luseen approve must be run in your own terminal, so only you can answer.");
  const target = await projectFolder(given);
  const store = openWorkflowStore(target);
  const waiting = (await store.list()).filter((state) => state.pending !== null && state.pending.answer === null);
  const open = (await planStoreFor(target).list()).sessions.filter((session) => session.status === "open");
  const proposals = open.filter((session) => session.proposal !== null);
  const briefs = open.filter(isBriefWaiting);
  if (waiting.length === 0 && proposals.length === 0 && briefs.length === 0) {
    context.reporter.result("No question is waiting for your answer.");
    return;
  }
  const choices: { value: WorkflowState | PlanSession; name: string }[] = [
    ...waiting.map((item) => ({ value: item, name: item.pending?.question.split("\n")[0] ?? item.key })),
    ...proposals.map((session) => ({
      value: session,
      name: `Approve the proposal of planning session ${session.id}?`,
    })),
    ...briefs.map((session) => ({ value: session, name: `Approve the brief of planning session ${session.id}?` })),
  ];
  const chosen =
    choices.length === 1 && choices[0] !== undefined
      ? choices[0].value
      : await chooseFrom("Which question do you want to answer?", choices);
  if ("target" in chosen) {
    await (isBriefWaiting(chosen) ? answerBrief(target, chosen, context) : answerProposal(target, chosen, context));
    return;
  }
  const state: WorkflowState = chosen;
  const pending = state.pending;
  if (pending === null) return;
  const answer = await chooseFrom(
    pending.question,
    answerChoices(pending, pending.answers).map((choice) => ({
      value: choice.answer,
      name: `${choice.label} — ${choice.description}`,
    })),
  );
  const notes = isNotesAnswer(answer) ? (await askText("Notes for the agent")).trim() : "";
  // The server may have saved this change while the user was choosing, so the answer goes on its latest state.
  const latest = (await store.list()).find((item) => item.key === state.key);
  if (latest === undefined || !isStillWaiting(latest, pending.question))
    throw new UsageError("That question changed while you were answering. Run luseen approve again.");
  const outcome = answerPending(latest, answer, notes === "" ? null : notes, new Date().toISOString());
  if ("refusal" in outcome) throw new UsageError(outcome.refusal);
  await store.save(outcome.state);
  context.reporter.result(outcome.message);
}

/**
 * The project the hook's session works on: Claude Code's project folder, else the nearest folder with
 * `.luseen`. Undefined when there's none, so nothing is written outside a luseen project.
 */
function hookProject(cwd: string, environment: NodeJS.ProcessEnv): string | undefined {
  const given = environment["CLAUDE_PROJECT_DIR"];
  if (given !== undefined && given !== "") return given;
  for (let folder = cwd; ; folder = path.dirname(folder)) {
    if (existsSync(path.join(folder, TOOL_FOLDER_NAME))) return folder;
    if (path.dirname(folder) === folder) return undefined;
  }
}

async function linkFromHook(stdin: Readable, environment: NodeJS.ProcessEnv, signal: AbortSignal): Promise<void> {
  let text = "";
  for await (const chunk of stdin) text += String(chunk);
  const input = hookInputSchema.safeParse(JSON.parse(text));
  if (!input.success) return;
  const project = hookProject(input.data.cwd, environment);
  if (project === undefined) return;
  // FR-MCP-078: while the workflow is off, no change records anything; planning sessions are linked as before.
  const isOff = (await readProjectSettings(path.join(project, TOOL_FOLDER_NAME))).workflow === "off";
  if (isOff && !isPlanToolCall(input.data.tool_name)) return;
  if (input.data.tool_name === ASK_USER_QUESTION_TOOL) {
    await recordFromCard(project, input.data, signal);
    return;
  }
  if (input.data.tool_name !== undefined && FILE_EDIT_TOOLS.includes(input.data.tool_name)) {
    await recordEditedFile(project, input.data, signal);
    return;
  }
  if (isPlanToolCall(input.data.tool_name)) {
    const planId = planIdOfToolCall(input.data.tool_name, input.data.tool_response);
    if (planId === undefined) return;
    const claude = { sessionId: input.data.session_id, transcriptPath: input.data.transcript_path };
    await planStoreFor(project).update(planId, (session) => {
      const linked = linkClaudeSession(session, claude, new Date().toISOString());
      return linked === session ? { value: undefined } : { save: linked, value: undefined };
    });
    return;
  }
  const store = openWorkflowStore(project);
  const session = { sessionId: input.data.session_id, transcriptPath: input.data.transcript_path };
  await store.updateOpen((open) => linkSession(open, session, new Date().toISOString()), signal);
}

/** FR-MCP-064 (a): adds a file a session linked to the open change edited, when it's inside the project. */
async function recordEditedFile(
  project: string,
  hook: { readonly session_id: string; readonly tool_input?: unknown },
  signal: AbortSignal,
): Promise<void> {
  const edited = editedFileInputSchema.safeParse(hook.tool_input);
  if (!edited.success) return;
  const file = path.relative(project, path.resolve(project, edited.data)).split(path.sep).join(path.posix.sep);
  if (!isTrackableFile(file)) return;
  await openWorkflowStore(project).updateOpen(
    (open) => (open.sessions.some((session) => session.sessionId === hook.session_id) ? withFiles(open, [file]) : open),
    signal,
  );
}

/** FR-MCP-061: records the user's pick on the open change's waiting card question, if the card asked it. */
async function recordFromCard(
  project: string,
  hook: { readonly session_id: string; readonly tool_use_id?: string | undefined; readonly tool_response?: unknown },
  signal: AbortSignal,
): Promise<void> {
  const result = cardResultSchema.safeParse(hook.tool_response);
  if (!result.success || hook.tool_use_id === undefined) return;
  const card = { sessionId: hook.session_id, toolUseId: hook.tool_use_id, result: result.data };
  await openWorkflowStore(project).updateOpen(
    (open) => recordCardAnswer(open, card, new Date().toISOString()) ?? open,
    signal,
  );
}

/**
 * FR-MCP-045, FR-CLI-031: links the Claude Code session that just used a luseen tool to the open change.
 * It runs inside the user's session, so it never fails, never prints and never waits long.
 */
export async function runSessionLink(stdin: Readable, environment: NodeJS.ProcessEnv): Promise<void> {
  const timeout = new Promise<void>((resolve) => {
    setTimeout(resolve, SESSION_LINK_TIMEOUT_MS).unref();
  });
  // Counted from the start, so the lock is given up before the hook's own time runs out, however slow stdin was.
  const lockDeadline = AbortSignal.timeout(SESSION_LINK_LOCK_WAIT_MS);
  await Promise.race([linkFromHook(stdin, environment, lockDeadline).catch(() => undefined), timeout]);
  stdin.destroy();
}
