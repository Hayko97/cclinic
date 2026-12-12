/** The MCP server's tools and resources: the change workflow and the tasks (spec: mcp-server). */
import { qaHandoffEvent, type ChangeEvent } from "../core/change-events.js";
import { REVIEWS_FOLDER, SPEC_FILES, SPECS_FOLDER_NAME } from "../core/constants/paths.js";
import { NOT_SET_UP_MESSAGE } from "../core/constants/plugin.js";
import {
  BROAD_FOLDER_MESSAGE,
  EMPTY_FOLDER_MESSAGE,
  notSetUpStatusInputSchema,
  SETUP_CARD_MESSAGE,
  SETUP_READY,
  setupAnswerMessage,
  setupCard,
  type FolderSetup,
} from "../core/onboarding.js";
import { ISO_DATE_LENGTH, RESOURCE_URIS } from "../core/constants/workflow.js";
import {
  endFilesQuestion,
  isOwnWorkCommitted,
  newlyTouchedFiles,
  ownUncommittedFiles,
  reportUncommitted,
  sharedFileNotes,
  taskForOpenChange,
  withFiles,
} from "../core/change-files.js";
import { LuseenError, UsageError } from "../core/errors.js";
import {
  specNameSchema,
  taskInputSchema,
  type Task,
  type TaskInput,
  type TaskQa,
  type TaskStatus,
  type WorkflowSwitch,
} from "../core/tasks.js";
import {
  PROJECT_OFF_MESSAGE,
  PROJECT_OFF_REFUSAL,
  switchedText,
  taskDoneRefusal,
  taskSwitchRefusal,
  taskOffMessage,
  switchTarget,
  withoutSwitchOffQuestion,
  type ProjectSettings,
} from "../core/workflow-switch.js";
import {
  advanceInputSchema,
  answerChoices,
  applyAnswer,
  type ChangeQa,
  autoStatusInputSchema,
  beginChange,
  beginInputSchema,
  checkAdvance,
  checkPreview,
  checkSkip,
  CONFIRM_ANSWERS,
  describeChange,
  diffRequirements,
  endCommittedChange,
  endSavedAsTask,
  isCardAnswerConfirmed,
  questionCard,
  endForNewChange,
  endQuestion,
  enterStep,
  gateQuestion,
  isNotesAnswer,
  isOpenChange,
  linkAddedTask,
  qaOffRefusal,
  qaQuestion,
  qaReportInputSchema,
  refinedTask,
  recordBlockReason,
  recordPreview,
  recordQaRun,
  recordReview,
  resetInputSchema,
  resetToSpec,
  endStoppedChange,
  resumeChange,
  reviewReportInputSchema,
  skipInputSchema,
  skipStep,
  stateKey,
  stillOpenRefusal,
  summarizeState,
  taskBlockInputSchema,
  taskIdInputSchema,
  tasksListInputSchema,
  taskToAdd,
  withChangeQa,
  withPending,
  workflowSwitchInputSchema,
  type AnswerChoice,
  type Approver,
  type AskedGate,
  type CardResult,
  type GateFacts,
  type InputSchema,
  type Outcome,
  type PendingQuestion,
  type Question,
  type RequirementChange,
  type WorkflowState,
} from "../core/workflow.js";

export interface WorkflowTool {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: InputSchema;
  run(input: unknown): Promise<{ readonly text: string; readonly isError: boolean }>;
}

export interface WorkflowResource {
  readonly name: string;
  readonly uri: string;
  readonly description: string;
  read(variables: Readonly<Record<string, string>>): Promise<string>;
}

export type UserReply =
  | { readonly kind: "answered"; readonly answer: string; readonly notes: string | null }
  | { readonly kind: "declined" }
  | { readonly kind: "unsupported" };

/** The task store's methods the tools use. */
export interface TaskRecords {
  listTasks(includeDone: boolean): readonly Task[];
  getTask(id: number): Task | undefined;
  addTask(input: TaskInput): Task;
  setStatus(id: number, status: TaskStatus): Task;
  refineTask(id: number, refined: { readonly description: string; readonly spec: string }): Task;
  /** FR-MCP-084 */
  setQa(id: number, qa: TaskQa): Task;
}

export interface RunSummary {
  readonly runId: string;
  readonly outcome: string | null;
  readonly spentUsd: number;
  readonly tasks: readonly {
    readonly taskId: number;
    readonly title: string;
    readonly status: string;
    readonly rounds: unknown;
    readonly costUsd: number;
    readonly reason: string | null;
  }[];
}

/**
 * What Git shows since a change started: HEAD's short hash when it's a later commit, and the files not committed,
 * relative to the project.
 */
export interface WorkSince {
  readonly laterCommit: string | null;
  readonly uncommittedFiles: readonly string[];
}

/** Everything the tools need from outside. */
export interface WorkflowPorts {
  readonly approverMode: Approver;
  readonly states: {
    list(): Promise<readonly WorkflowState[]>;
    save(state: WorkflowState): Promise<void>;
    /** FR-MCP-066: ended changes kept while their files are uncommitted. */
    listEnded(): Promise<readonly WorkflowState[]>;
    keepEnded(key: string): Promise<void>;
    removeEnded(state: WorkflowState): Promise<void>;
    /** FR-PANE-019: records an event that changes no state; without it, none is recorded. */
    recordEvent?(key: string, event: ChangeEvent): Promise<void>;
  };
  useTasks<T>(mode: "read" | "update" | "create", run: (tasks: TaskRecords | undefined) => T): T;
  roadmapText(): string;
  /** onboarding FR-ONB-019: the next step of a new project being set up from Claude Code, if one is. */
  projectSetup?(): Promise<string | undefined>;
  askUser(question: {
    readonly question: string;
    readonly answers: readonly string[];
    readonly choices: readonly AnswerChoice[];
    readonly isNotesAsked: boolean;
  }): Promise<UserReply>;
  currentBranch(): Promise<string | undefined>;
  /** FR-MCP-049: null outside a repository or before the first commit. */
  headCommit(): Promise<string | null>;
  /** FR-MCP-050, FR-MCP-051: undefined when Git fails. */
  readWorkSince(baseCommit: string | null): Promise<WorkSince | undefined>;
  /** Every file Git shows as changed, for a change saved before FR-MCP-064. */
  changedFiles(): Promise<readonly string[]>;
  runHoldingTask(taskId: number): Promise<string | undefined>;
  readRun(runId: string | undefined): Promise<RunSummary | undefined>;
  startPreview(): Promise<{ readonly isRunning: boolean; readonly detail: string }>;
  readDocument(relativePath: string): Promise<string | undefined>;
  /** FR-MCP-054: a project document as it was at `commit`; null when it didn't exist then, undefined when Git fails. */
  readDocumentAt(commit: string, relativePath: string): Promise<string | null | undefined>;
  /** The project documents' folder, relative to the project, as the user would open it. */
  readonly documentsFolder: string;
  /** FR-MCP-059: whether questions are asked as Claude Code question cards. */
  isCardMode(): Promise<boolean>;
  /** FR-MCP-062: the `AskUserQuestion` result with `toolUseId` in a Claude Code transcript, if any. */
  readCardResult(transcriptPath: string, toolUseId: string): Promise<CardResult | undefined>;
  /** FR-MCP-075: the project's workflow switch. */
  readSettings(): Promise<ProjectSettings>;
  /** FR-MCP-075, FR-MCP-078: sets the project's switch. */
  switchProject(workflow: WorkflowSwitch): Promise<{ readonly isChanged: boolean }>;
  /** FR-MCP-081: sets a task's switch; a refusal is a UsageError. */
  switchTask(id: number, workflow: WorkflowSwitch): Promise<{ readonly task: Task; readonly isChanged: boolean }>;
  now(): string;
}

type Reply = Awaited<ReturnType<WorkflowTool["run"]>>;

const NO_BRANCH = "no-branch";
const APPROVE_COMMAND = "luseen approve";
const CARD_MESSAGE =
  "Ask the user with AskUserQuestion, passing exactly this card, then call this tool again. Never answer for the user.";
const CARD_NOT_CONFIRMED =
  "The card's answer couldn't be confirmed in the Claude Code transcript, so nothing changed. Ask with the card again.";
const NO_INPUT = advanceInputSchema.pick({});
/** These settle the open change themselves, which records its files (FR-MCP-064). */
const SETTLING_TOOLS: readonly string[] = ["workflow_status", "workflow_begin"];
/** FR-MCP-083: tools that would move or question the change, so they ask a waiting QA question first. */
const QA_WAITING_TOOLS: readonly string[] = [
  "workflow_advance",
  "workflow_skip",
  "workflow_reset",
  "workflow_resume",
  "qa_handoff",
  "qa_report",
  "review_report",
  "preview_start",
];
/** FR-MCP-077: refused while the project's workflow is off. */
const GATED_TOOLS: readonly string[] = [
  "workflow_begin",
  "workflow_advance",
  "workflow_skip",
  "workflow_reset",
  "workflow_resume",
  "qa_handoff",
  "qa_report",
  "review_report",
  "preview_start",
];
const SWITCH_IN_TERMINAL =
  "Your tool can't ask the user this. Ask them to run `luseen disable` (or `luseen tasks disable <id>` for a task) in their own terminal, or to use the GUI's Workflow switch. Never run it yourself.";

const WORKFLOW_STATUS_TOOL = "workflow_status";
const WORKFLOW_STATUS_DESCRIPTION =
  "Call first in every session. Returns the open change: its step, task, spec, QA runs and code reviews used, preview, decisions and skips; and the uncommitted files, by the change or task they belong to.";

function ok(message: string, extra: Record<string, unknown> = {}): Reply {
  return { text: JSON.stringify({ status: "ok", message, ...extra }), isError: false };
}

function refused(message: string): Reply {
  return { text: JSON.stringify({ status: "refused", message }), isError: true };
}

function json(value: Record<string, unknown>): Reply {
  return { text: JSON.stringify({ status: "success", ...value }), isError: false };
}

export function createWorkflowTools(ports: WorkflowPorts): {
  readonly tools: readonly WorkflowTool[];
  readonly resources: readonly WorkflowResource[];
} {
  const findOpen = async (): Promise<WorkflowState | undefined> => (await ports.states.list()).find(isOpenChange);

  const keptChanges = async (): Promise<readonly WorkflowState[]> => [
    ...(await ports.states.list()),
    ...(await ports.states.listEnded()),
  ];

  /** FR-MCP-064 (b): adds to the open change the uncommitted files it made since it started. */
  const trackFiles = async (state: WorkflowState, work: WorkSince): Promise<WorkflowState> => {
    const others = await keptChanges();
    const tracked = withFiles(state, newlyTouchedFiles(state, work.uncommittedFiles, others));
    if (tracked !== state) await ports.states.save(tracked);
    return tracked;
  };

  /** FR-MCP-064 (b) on any other tool call while a change is open. Git or save problems never fail the call. */
  const trackOpenFiles = async (): Promise<void> => {
    const state = await findOpen();
    if (state === undefined) return;
    const work = await ports.readWorkSince(state.baseCommit);
    if (work !== undefined) await trackFiles(state, work);
  };

  /**
   * FR-MCP-050: ends each open change whose work was committed outside the workflow, and returns the one still
   * open, with the files that have uncommitted changes.
   */
  const settleOpen = async (): Promise<
    { readonly state: WorkflowState; readonly uncommittedFiles: readonly string[] } | undefined
  > => {
    const found = await findOpen();
    if (found === undefined) return undefined;
    const work = await ports.readWorkSince(found.baseCommit);
    if (work === undefined) return { state: found, uncommittedFiles: [] };
    // Checked on the files recorded so far, so a file made after the commit doesn't keep the change open.
    const commit =
      found.baseCommit !== null && isOwnWorkCommitted(found, work.uncommittedFiles) ? work.laterCommit : null;
    if (commit === null) return { state: await trackFiles(found, work), uncommittedFiles: work.uncommittedFiles };
    await ports.states.save(endCommittedChange(found, commit, ports.now()));
    return settleOpen();
  };

  /** FR-MCP-065, FR-MCP-066: the uncommitted work by change, after dropping kept changes with nothing left. */
  const uncommittedWork = async () => {
    const work = await ports.readWorkSince(null);
    if (work === undefined) return null;
    const ended = await ports.states.listEnded();
    const finished = ended.filter((state) => ownUncommittedFiles(state, work.uncommittedFiles).length === 0);
    for (const state of finished) await ports.states.removeEnded(state);
    const kept = [...(await ports.states.list()), ...ended.filter((state) => !finished.includes(state))];
    return reportUncommitted(kept, work.uncommittedFiles, (taskId) =>
      ports.useTasks("read", (tasks) => tasks?.getTask(taskId)?.title),
    );
  };

  /** FR-MCP-051, FR-MCP-067: asks the user what to do with the open change. True when it ended. */
  const endForBegin = async (open: { readonly state: WorkflowState; readonly uncommittedFiles: readonly string[] }) => {
    const { state } = open;
    if (ports.approverMode !== "user") return refused(stillOpenRefusal(state));
    const ownFiles = ownUncommittedFiles(state, open.uncommittedFiles);
    if (ownFiles.length > 0) return endWithFiles(state, ownFiles);
    const isAgreed = await confirm(
      state,
      { kind: "end", gate: null, step: null, reason: null },
      endQuestion(state, open.uncommittedFiles.length),
    );
    if (typeof isAgreed !== "boolean" && !isAgreed.isError) return isAgreed;
    if (isAgreed !== true) return refused(stillOpenRefusal(state));
    await endWithoutCommit(endForNewChange(state, ports.now()));
    return true;
  };

  /** FR-MCP-067: commit the open change's own files first, save it as a task, leave them, or keep it. */
  const endWithFiles = async (state: WorkflowState, ownFiles: readonly string[]): Promise<true | Reply> => {
    const answered = await choose(
      state,
      { kind: "end-files", gate: null, step: null, reason: null },
      endFilesQuestion(state, ownFiles),
    );
    if (typeof answered !== "string") return answered;
    if (answered === "yes") {
      await endWithoutCommit(endForNewChange(state, ports.now()));
      return true;
    }
    if (answered === "commit")
      return refused(
        `Commit change ${state.key}'s files first, with its requirement IDs, staging only these by path: ${ownFiles.join(", ")}. Then call workflow_begin again.`,
      );
    if (answered !== "task") return refused(stillOpenRefusal(state));
    let task: Task | string;
    try {
      task = changeTask(() =>
        ports.useTasks("create", (tasks) => {
          if (tasks === undefined) throw new UsageError("The task database couldn't be opened.");
          return tasks.addTask(taskForOpenChange(state, ownFiles));
        }),
      );
    } catch (error) {
      // Any failure to open or write the database leaves the change as it was (QA run 1, DEF-1).
      task = error instanceof Error ? error.message : String(error);
    }
    if (typeof task === "string") return refused(`The task couldn't be saved, so nothing changed: ${task}`);
    await ports.states.save(endSavedAsTask(state, task.id, ports.now()));
    return true;
  };

  const withOpen = async (run: (state: WorkflowState) => Promise<Reply>): Promise<Reply> => {
    const state = await findOpen();
    if (state === undefined) return refused("No change is open. Start one with workflow_begin.");
    return run(state);
  };

  const save = async (outcome: Outcome, extra: Record<string, unknown> = {}): Promise<Reply> => {
    if ("refusal" in outcome) return refused(outcome.refusal);
    await ports.states.save(outcome.state);
    return ok(outcome.message, extra);
  };

  /**
   * Asks the user, or, when the host can't, saves the question for `luseen approve` (FR-MCP-028, FR-MCP-029).
   * An answer given that way is picked up the next time the agent asks.
   */
  const askUser = async (
    state: WorkflowState,
    question: Omit<PendingQuestion, "question" | "answers" | "answer" | "notes">,
    asked: Question,
  ): Promise<{ readonly answer: string; readonly notes: string | null } | Reply> => {
    const waiting = state.pending;
    if (
      waiting?.answer !== null &&
      waiting?.answer !== undefined &&
      waiting.kind === question.kind &&
      waiting.gate === question.gate &&
      waiting.step === question.step &&
      // FR-MCP-081: a switch's answer counts only for the project or the task it was asked about.
      (question.kind !== "switch-off" || waiting.reason === question.reason)
    ) {
      if (waiting.cardAnswer === undefined || waiting.cardAnswer === null)
        return { answer: waiting.answer, notes: waiting.notes };
      return confirmCardAnswer(state, waiting, waiting.cardAnswer);
    }
    const pending = { ...question, question: asked.question, answers: [...asked.answers], answer: null, notes: null };
    if (ports.approverMode === "user" && (await ports.isCardMode())) {
      await ports.states.save(withPending(state, { ...pending, isCard: true }, ports.now()));
      return {
        text: JSON.stringify({
          status: "ask-user",
          card: questionCard(question, asked),
          message: CARD_MESSAGE,
        }),
        isError: false,
      };
    }
    const reply = await ports.askUser({ ...asked, isNotesAsked: asked.answers.some(isNotesAnswer) });
    if (reply.kind === "answered") return { answer: reply.answer, notes: reply.notes };
    if (reply.kind === "declined")
      return refused("The user didn't answer, so nothing changed. Ask again when they're ready.");
    await ports.states.save(withPending(state, pending, ports.now()));
    return {
      text: JSON.stringify({
        status: "waiting-for-approval",
        question: asked.question,
        answers: asked.answers,
        choices: asked.choices,
        message: `Your tool can't show this question. Ask the user to answer it by running "${APPROVE_COMMAND}" in their own terminal, then call this tool again. Never run it yourself.`,
      }),
      isError: false,
    };
  };

  /** FR-MCP-062: a card's answer counts only once its session's transcript shows the same pick. */
  const confirmCardAnswer = async (
    state: WorkflowState,
    waiting: PendingQuestion,
    card: { readonly toolUseId: string; readonly sessionId: string },
  ): Promise<{ readonly answer: string; readonly notes: string | null } | Reply> => {
    const session = state.sessions.find((item) => item.sessionId === card.sessionId);
    const result =
      session === undefined ? undefined : await ports.readCardResult(session.transcriptPath, card.toolUseId);
    if (waiting.answer !== null && isCardAnswerConfirmed(waiting, result))
      return { answer: waiting.answer, notes: waiting.notes };
    await ports.states.save(
      withPending(state, { ...waiting, answer: null, notes: null, cardAnswer: null }, ports.now()),
    );
    return refused(CARD_NOT_CONFIRMED);
  };

  const isReply = (value: object): value is Reply => "isError" in value;

  /** Asks a question with fixed answers, and clears it once answered. The answer, or the reply to give. */
  const choose = async (
    state: WorkflowState,
    pending: Omit<PendingQuestion, "question" | "answers" | "answer" | "notes">,
    asked: Question,
  ): Promise<string | Reply> => {
    const answered = await askUser(state, pending, asked);
    if (isReply(answered)) return answered;
    const waiting = state.pending;
    if (waiting?.kind === pending.kind && waiting.step === pending.step && waiting.gate === pending.gate)
      await ports.states.save({ ...state, pending: null });
    return answered.answer;
  };

  const confirm = async (
    state: WorkflowState,
    pending: Omit<PendingQuestion, "question" | "answers" | "answer" | "notes">,
    question: string,
  ): Promise<boolean | Reply> => {
    const answered = await choose(state, pending, {
      question,
      answers: CONFIRM_ANSWERS,
      choices: answerChoices(pending, CONFIRM_ANSWERS),
    });
    return typeof answered === "string" ? answered === "yes" : answered;
  };

  const missingSpecFiles = async (spec: string): Promise<readonly string[]> => {
    const files = Object.values(SPEC_FILES);
    const found = await Promise.all(files.map((file) => ports.readDocument(`specs/${spec}/${file}`)));
    return files.filter((_, index) => found[index] === undefined);
  };

  /** FR-MCP-054: what changed in the spec's requirements since the change started. */
  const requirementChanges = async (state: WorkflowState): Promise<readonly RequirementChange[] | null> => {
    if (state.baseCommit === null) return null;
    const specFile = `${SPECS_FOLDER_NAME}/${state.spec}/${SPEC_FILES.SPEC}`;
    const before = await ports.readDocumentAt(state.baseCommit, specFile);
    if (before === undefined) return null;
    return diffRequirements(before ?? undefined, await ports.readDocument(specFile));
  };

  /** FR-MCP-056: the change's own uncommitted files, or every changed file for a change saved before FR-MCP-064. */
  const commitFiles = async (
    state: WorkflowState,
  ): Promise<Pick<GateFacts, "changedFiles" | "isOwnFiles" | "otherUncommittedFiles">> => {
    const work = state.filesAtStart === null ? undefined : await ports.readWorkSince(state.baseCommit);
    if (work === undefined)
      return { changedFiles: await ports.changedFiles(), isOwnFiles: false, otherUncommittedFiles: 0 };
    const own = ownUncommittedFiles(state, work.uncommittedFiles);
    return { changedFiles: own, isOwnFiles: true, otherUncommittedFiles: work.uncommittedFiles.length - own.length };
  };

  const gateFacts = async (state: WorkflowState, gate: AskedGate, summary: string | undefined): Promise<GateFacts> => {
    const specFolder = `${ports.documentsFolder}/${SPECS_FOLDER_NAME}/${state.spec}`;
    const files =
      gate === "G6" ? await commitFiles(state) : { changedFiles: [], isOwnFiles: false, otherUncommittedFiles: 0 };
    return {
      summary,
      requirementChanges: gate === "G1" ? await requirementChanges(state) : [],
      specPaths: [
        ...Object.values(SPEC_FILES).map((file) => `${specFolder}/${file}`),
        ...(state.isReviewDocWritten ? [`${REVIEWS_FOLDER}/${state.spec}/review.md`] : []),
      ],
      ...files,
    };
  };

  /** FR-MCP-068: the files to commit after a yes at G6, and those another kept change touched too. */
  const commitReply = async (
    state: WorkflowState,
  ): Promise<{ readonly files?: readonly string[]; readonly sharedFiles?: readonly string[] }> => {
    const files = await commitFiles(state);
    if (!files.isOwnFiles) return {};
    const notes = sharedFileNotes(state, files.changedFiles, await keptChanges());
    return { files: files.changedFiles, sharedFiles: notes };
  };

  /** FR-MCP-073: a task the workflow added stays on the board, open, when its change ends with nothing committed. */
  const reopenAddedTask = (state: WorkflowState): void => {
    const taskId = state.taskId;
    if (!state.isTaskAdded || taskId === null) return;
    // The change has ended either way; a task that can't be reopened, even with a locked database, is left as it is.
    trackTask(() =>
      ports.useTasks("update", (tasks) => {
        const task = requireTasks(tasks, taskId).getTask(taskId);
        if (task === undefined || task.status !== "in-progress") throw new UsageError(`Task ${taskId} stays as it is.`);
        return requireTasks(tasks, taskId).setStatus(taskId, "open");
      }),
    );
  };

  const endWithoutCommit = async (ended: WorkflowState): Promise<void> => {
    await ports.states.save(ended);
    reopenAddedTask(ended);
  };

  /**
   * FR-MCP-069 to FR-MCP-071: approved work is kept as a task: added when the change has none, or refined when it has.
   * Returns the change as saved, or what went wrong, after the approval itself was saved.
   */
  const trackApprovedWork = async (
    decided: WorkflowState,
    before: WorkflowState,
    gate: AskedGate,
    answer: string,
    summary: string | undefined,
  ): Promise<WorkflowState | string> => {
    const toAdd = taskToAdd(before, gate, answer, summary);
    if (toAdd !== undefined) {
      const added = trackTask(() =>
        ports.useTasks("create", (tasks) => {
          if (tasks === undefined) throw new UsageError("The task database couldn't be opened.");
          return tasks.addTask(toAdd);
        }),
      );
      if (typeof added === "string") return `The work couldn't be saved as a task: ${added}`;
      // Linked at once, so a later failure never makes the next approval add a second task.
      await ports.states.save(linkAddedTask(decided, added.id));
      const status = gate === "G1" ? "in-progress" : "done";
      const started = trackTask(() =>
        ports.useTasks("update", (tasks) => requireTasks(tasks, added.id).setStatus(added.id, status)),
      );
      return typeof started === "string"
        ? `Saved as task ${added.id}, but it couldn't be marked ${status}: ${started}`
        : `Saved as task ${added.id}.`;
    }
    const taskId = before.taskId;
    if (gate !== "G1" || answer !== "approve" || before.approverMode !== "user" || taskId === null) return decided;
    const refined = trackTask(() =>
      ports.useTasks("update", (tasks) => {
        const task = requireTasks(tasks, taskId).getTask(taskId);
        if (task === undefined) throw new UsageError(`Task ${taskId} doesn't exist.`);
        const change = refinedTask(task, { spec: before.spec, summary, date: ports.now().slice(0, ISO_DATE_LENGTH) });
        return change === undefined ? task : requireTasks(tasks, taskId).refineTask(taskId, change);
      }),
    );
    return typeof refined === "string" ? `Task ${taskId} couldn't be refined: ${refined}` : decided;
  };

  const advance = (to: WorkflowState["step"], summary: string | undefined) =>
    withOpen(async (state) => {
      const check = checkAdvance(state, to, to === "implement" ? await missingSpecFiles(state.spec) : []);
      if ("refusal" in check) return refused(check.refusal);
      if (!check.isAnswerNeeded || check.gate === undefined) return save(enterStep(state, to, ports.now()));
      const gate = check.gate as AskedGate;
      const answered = await askUser(
        state,
        { kind: "gate", gate, step: null, reason: null },
        gateQuestion(state, gate, await gateFacts(state, gate, summary)),
      );
      if (isReply(answered)) return answered;
      const outcome = applyAnswer(state, gate, answered.answer, {
        approver: ports.approverMode,
        notes: answered.notes,
        now: ports.now(),
      });
      const commit = gate === "G6" && answered.answer === "yes" ? await commitReply(state) : {};
      const staged =
        commit.files === undefined || !("state" in outcome)
          ? outcome
          : { ...outcome, message: `${outcome.message} Stage only these files, by path: ${commit.files.join(", ")}.` };
      const reply = await save(staged, { answer: answered.answer, ...commit });
      if (reply.isError || !("state" in staged)) return reply;
      const tracked = await trackApprovedWork(staged.state, state, gate, answered.answer, summary);
      if (typeof tracked === "string")
        return ok(`${staged.message} ${tracked}`, { answer: answered.answer, ...commit });
      // A task is done only once its change is approved, and the approval is saved first (FR-MCP-013, FR-MCP-024).
      if (gate !== "G5" || answered.answer !== "approve" || tracked.taskId === null) return reply;
      const taskId = tracked.taskId;
      const marked = changeTask(() =>
        ports.useTasks("update", (tasks) => requireTasks(tasks, taskId).setStatus(taskId, "done")),
      );
      return typeof marked === "string"
        ? ok(`The approval is recorded, but task ${taskId} couldn't be marked done: ${marked}`, {
            answer: answered.answer,
          })
        : reply;
    });

  /** FR-MCP-081: what to reply without asking the user, when turning off can't happen or changes nothing. */
  const switchOffBlocked = async (taskId: number | undefined): Promise<Reply | undefined> => {
    if (taskId === undefined) {
      const settings = await ports.readSettings();
      if (settings.values === null) return refused(`${settings.problem ?? ""} Nothing was changed.`.trim());
      if (settings.workflow === "on") return undefined;
      // A saved question about turning a switch off no longer applies once the project is off.
      const open = await findOpen();
      if (open?.pending?.kind === "switch-off") await ports.states.save(withoutSwitchOffQuestion(open));
      return ok(switchedText("this project", "off", false), { workflow: "off", isChanged: false });
    }
    const task = ports.useTasks("read", (tasks) => tasks?.getTask(taskId));
    if (task === undefined) return refused(`Task ${taskId} doesn't exist.`);
    const refusal = taskSwitchRefusal(taskId, await findOpen(), await ports.runHoldingTask(taskId));
    if (refusal !== undefined) return refused(refusal);
    return task.workflow === "off"
      ? ok(switchedText(`task ${taskId}`, "off", false), { workflow: "off", isChanged: false, task })
      : undefined;
  };

  /**
   * FR-MCP-081: asks the user before turning a switch off. With a change open and the workflow on, it's that change's
   * card, saved with its target so an answer counts only for it; otherwise the host asks it directly. True on yes,
   * false on no, or the reply to give.
   */
  const askSwitchOff = async (question: string, taskId: number | undefined): Promise<boolean | Reply> => {
    const open = await findOpen();
    const pending = { kind: "switch-off", gate: null, step: null, reason: switchTarget(taskId) } as const;
    if (open !== undefined && (await ports.readSettings()).workflow === "on") return confirm(open, pending, question);
    const reply = await ports.askUser({
      question,
      answers: CONFIRM_ANSWERS,
      choices: answerChoices(pending, CONFIRM_ANSWERS),
      isNotesAsked: false,
    });
    if (reply.kind === "answered") return reply.answer === "yes";
    if (reply.kind === "declined") return refused("The user didn't answer, so nothing changed.");
    return refused(SWITCH_IN_TERMINAL);
  };

  /** FR-MCP-083: the task's title, or the change's. */
  const qaSubject = (state: WorkflowState): string => {
    const taskId = state.taskId;
    const task = taskId === null ? undefined : ports.useTasks("read", (tasks) => tasks?.getTask(taskId));
    return task?.title ?? state.title ?? `spec "${state.spec}"`;
  };

  /** FR-MCP-083, FR-MCP-084: the change's QA from the user's answer; a declined or unasked question keeps it on. */
  const askChangeQa = async (state: WorkflowState): Promise<Reply> => {
    const pending = { kind: "qa", gate: null, step: null, reason: null } as const;
    const asked = {
      question: qaQuestion(qaSubject(state)),
      answers: CONFIRM_ANSWERS,
      choices: answerChoices(pending, CONFIRM_ANSWERS),
    };
    let answer: string | undefined;
    if (await ports.isCardMode()) {
      const answered = await askUser(state, pending, asked);
      if (isReply(answered)) return answered;
      answer = answered.answer;
    } else {
      const reply = await ports.askUser({ ...asked, isNotesAsked: false });
      if (reply.kind === "answered") answer = reply.answer;
    }
    const cleared = { ...state, pending: null };
    if (answer === undefined) return startWithQa(cleared, "on", false);
    return startWithQa(cleared, answer === "no" ? "off" : "on", true);
  };

  /** FR-MCP-084: the change takes its QA, and an answer goes on its task too, so the task isn't asked again. */
  const startWithQa = async (state: WorkflowState, qa: ChangeQa, isAnswered: boolean): Promise<Reply> => {
    const started = withChangeQa(state, qa, ports.now());
    await ports.states.save(started);
    const taskId = started.taskId;
    const saved =
      taskId === null || !isAnswered
        ? undefined
        : trackTask(() => ports.useTasks("update", (tasks) => requireTasks(tasks, taskId).setQa(taskId, qa)));
    const taskNote = typeof saved === "string" ? ` The task's QA switch couldn't be saved: ${saved}` : "";
    return ok(`Started ${describeChange(started)}. Automated QA is ${qa} for this change.${taskNote}`, {
      change: summarizeState(started),
    });
  };

  /**
   * FR-MCP-088: a QA switch changed on the open change's task applies to the change at the next tool call, while the
   * change is at spec, implement or qa. What to tell the agent, if anything changed.
   */
  const applyTaskQa = async (): Promise<string | undefined> => {
    const state = await findOpen();
    const taskId = state?.taskId ?? null;
    if (state === undefined || taskId === null || state.approverMode !== "user" || state.pending?.kind === "qa")
      return undefined;
    const qa = ports.useTasks("read", (tasks) => tasks?.getTask(taskId))?.qa;
    if (qa === undefined || qa === "ask") return undefined;
    const switched = withChangeQa(state, qa, ports.now());
    if (switched === state) return undefined;
    await ports.states.save(switched);
    return `Automated QA was turned ${qa} for change ${state.key}, from task ${taskId}'s QA switch.`;
  };

  const toolList: WorkflowTool[] = [
    {
      name: WORKFLOW_STATUS_TOOL,
      description: WORKFLOW_STATUS_DESCRIPTION,
      inputSchema: NO_INPUT,
      run: async () => {
        const settings = await ports.readSettings();
        const problem = settings.problem === null ? {} : { settingsProblem: settings.problem };
        const problemText = settings.problem === null ? "" : `\n${settings.problem} It counts as on.`;
        if (settings.workflow === "off") {
          const paused = await findOpen();
          const pausedText =
            paused === undefined ? "" : `\nPaused until it's turned back on: ${describeChange(paused)}.`;
          return ok(`${PROJECT_OFF_MESSAGE}${pausedText}`, {
            workflow: "off",
            change: paused === undefined ? null : summarizeState(paused),
            setup: SETUP_READY,
          });
        }
        const state = (await settleOpen())?.state;
        const uncommitted = await uncommittedWork();
        const report =
          uncommitted === null || uncommitted.lines.length === 0
            ? ""
            : `\nUncommitted work:\n${uncommitted.lines.join("\n")}`;
        const extra = {
          uncommitted:
            uncommitted === null
              ? null
              : {
                  changes: uncommitted.changes,
                  unattributed: uncommitted.unattributed,
                  unattributedCount: uncommitted.unattributedCount,
                  total: uncommitted.total,
                },
        };
        const projectSetup = (await ports.projectSetup?.()) ?? null;
        const setup = {
          workflow: "on",
          setup: SETUP_READY,
          ...(projectSetup === null ? {} : { projectSetup }),
          ...problem,
          ...extra,
        };
        if (state === undefined)
          return ok(`No change is open. Start one with workflow_begin.${report}${problemText}`, {
            change: null,
            ...setup,
          });
        return ok(`The open change is ${describeChange(state)}.${report}${problemText}`, {
          change: summarizeState(state),
          ...setup,
        });
      },
    },
    {
      name: "workflow_begin",
      description:
        "Starts a change. changeType is feature, bug or no-behaviour (a refactor, formatting, a typo or a dependency update, which skips the spec gate). Give the spec it belongs to, and the task ID when it's a task; without a task, give a short title naming the change, which becomes its task once the user approves it.",
      inputSchema: beginInputSchema,
      run: async (input) => {
        const parsed = beginInputSchema.parse(input);
        let task: Task | undefined;
        if (parsed.taskId !== undefined) {
          const taskId = parsed.taskId;
          task = ports.useTasks("read", (tasks) => tasks?.getTask(taskId));
          if (task === undefined) return refused(`Task ${taskId} doesn't exist.`);
          if (task.workflow === "off") return refused(taskOffMessage(taskId));
        }
        const open = await settleOpen();
        // FR-MCP-083: called again for the change that just started, to record its QA answer.
        if (open?.state.pending?.kind === "qa") return askChangeQa(open.state);
        if (open !== undefined) {
          const ended = await endForBegin(open);
          if (ended !== true) return ended;
        }
        const key = stateKey(parsed.taskId ?? null, (await ports.currentBranch()) ?? NO_BRANCH);
        await ports.states.keepEnded(key);
        const state = beginChange(parsed, {
          key,
          approverMode: ports.approverMode,
          now: ports.now(),
          baseCommit: await ports.headCommit(),
          filesAtStart: (await ports.readWorkSince(null))?.uncommittedFiles ?? null,
        });
        await ports.states.save(state);
        // FR-MCP-089: automated runs always run QA.
        if (ports.approverMode !== "user")
          return ok(`Started ${describeChange(state)}.`, { change: summarizeState(state) });
        return task === undefined || task.qa === "ask" ? askChangeQa(state) : startWithQa(state, task.qa, false);
      },
    },
    {
      name: "workflow_advance",
      description:
        "Moves the change to the next step: implement, qa, review, preview, approval, commit or done. Refused if its gate hasn't passed. At the spec, approval and commit gates, the user is asked; never answer for them. At those gates, pass a summary of what the user approves: for implement, the spec change in one sentence and its open questions; for commit, what was built, each requirement with pass or fail, and the manual test steps; for done, the commit message.",
      inputSchema: advanceInputSchema,
      run: (input) => {
        const { to, summary } = advanceInputSchema.parse(input);
        return advance(to, summary);
      },
    },
    {
      name: "workflow_skip",
      description:
        "Asks the user to skip the spec, qa, review or preview step. Use only when the user asked to skip it.",
      inputSchema: skipInputSchema,
      run: (input) =>
        withOpen(async (state) => {
          const { step, reason } = skipInputSchema.parse(input);
          if (ports.approverMode !== "user") return refused("Steps can't be skipped in automated mode.");
          const problem = checkSkip(state, step);
          if (problem !== undefined) return refused(problem);
          const isAgreed = await confirm(
            state,
            { kind: "skip", gate: null, step, reason },
            `Skip the "${step}" step? The agent's reason: ${reason}`,
          );
          if (typeof isAgreed !== "boolean") return isAgreed;
          if (!isAgreed) return ok(`The user said no, so "${step}" isn't skipped.`);
          return save(skipStep((await findOpen()) ?? state, step, reason, ports.now()));
        }),
    },
    {
      name: "workflow_reset",
      description:
        "Sends the change back to the spec step, when the spec turns out wrong. The spec then needs approving again.",
      inputSchema: resetInputSchema,
      run: (input) =>
        withOpen(async (state) => save(resetToSpec(state, resetInputSchema.parse(input).reason, ports.now()))),
    },
    {
      name: "workflow_resume",
      description: "When the change stopped at the QA or review limit, asks the user whether to continue.",
      inputSchema: NO_INPUT,
      run: () =>
        withOpen(async (state) => {
          if (state.status !== "stopped") return refused("Only a stopped change can be resumed.");
          const isAgreed = await confirm(
            state,
            { kind: "resume", gate: null, step: null, reason: null },
            `The change stopped: ${state.reason ?? ""} Continue, with the QA and review counts started again?`,
          );
          if (typeof isAgreed !== "boolean") return isAgreed;
          const latest = (await findOpen()) ?? state;
          if (isAgreed) return save(resumeChange(latest, ports.now()));
          const ended = endStoppedChange(latest, ports.now());
          const reply = await save(ended);
          if (!reply.isError && "state" in ended) reopenAddedTask(ended.state);
          return reply;
        }),
    },
    {
      name: "tasks_list",
      description: "Lists open, in-progress and blocked tasks in roadmap order, or every task with includeDone.",
      inputSchema: tasksListInputSchema,
      run: (input) => {
        const { includeDone } = tasksListInputSchema.parse(input);
        return Promise.resolve(
          json({ tasks: ports.useTasks("read", (tasks) => tasks?.listTasks(includeDone === true) ?? []) }),
        );
      },
    },
    {
      name: "task_get",
      description: "Returns every detail of one task.",
      inputSchema: taskIdInputSchema,
      run: (input) => {
        const { id } = taskIdInputSchema.parse(input);
        const task = ports.useTasks("read", (tasks) => tasks?.getTask(id));
        return Promise.resolve(task === undefined ? refused(`Task ${id} doesn't exist.`) : json({ task }));
      },
    },
    {
      name: "task_next",
      description: "Returns the first open or blocked task, in roadmap order, whose dependencies are all done.",
      inputSchema: NO_INPUT,
      run: () => {
        const all = ports.useTasks("read", (tasks) => tasks?.listTasks(true) ?? []);
        const done = new Set(all.filter((task) => task.status === "done").map((task) => task.id));
        const next = all.find(
          (task) => (task.status === "open" || task.status === "blocked") && task.dependsOn.every((id) => done.has(id)),
        );
        return Promise.resolve(json({ task: next ?? null }));
      },
    },
    {
      name: "task_start",
      description:
        "Marks a task in progress, when work on it starts. When the task's workflow is off, it says so: do the work directly, then call task_done.",
      inputSchema: taskIdInputSchema,
      run: async (input) => {
        const { id } = taskIdInputSchema.parse(input);
        const runId = await ports.runHoldingTask(id);
        if (runId !== undefined) return refused(`Task ${id} is being worked on by automated run ${runId}.`);
        const task = changeTask(() =>
          ports.useTasks("update", (tasks) => requireTasks(tasks, id).setStatus(id, "in-progress")),
        );
        if (typeof task === "string") return refused(task);
        return json({ task, ...(task.workflow === "off" ? { message: taskOffMessage(id) } : {}) });
      },
    },
    {
      name: "task_block",
      description: "Marks a task blocked, with the reason.",
      inputSchema: taskBlockInputSchema,
      run: async (input) => {
        const { id, reason } = taskBlockInputSchema.parse(input);
        const reply = tasksCall(() =>
          ports.useTasks("update", (tasks) => requireTasks(tasks, id).setStatus(id, "blocked")),
        );
        const open = await findOpen();
        if (!reply.isError && open !== undefined)
          await ports.states.save(recordBlockReason(open, id, reason, ports.now()));
        return reply;
      },
    },
    {
      name: "task_add",
      description: "Adds one task with no milestone. Roadmaps and their tasks are planned with luseen plan instead.",
      inputSchema: taskInputSchema,
      run: (input) => {
        const parsed = taskInputSchema.parse(input);
        return Promise.resolve(
          tasksCall(() =>
            ports.useTasks("create", (tasks) => {
              if (tasks === undefined) throw new UsageError("The task database couldn't be opened.");
              return tasks.addTask(parsed);
            }),
          ),
        );
      },
    },
    {
      name: "task_done",
      description:
        "Marks a task done, only when its workflow or the project's is off. A task with the workflow on is done through its change.",
      inputSchema: taskIdInputSchema,
      run: async (input) => {
        const { id } = taskIdInputSchema.parse(input);
        if (ports.approverMode !== "user") return refused("task_done isn't available in automated mode.");
        const task = ports.useTasks("read", (tasks) => tasks?.getTask(id));
        if (task === undefined) return refused(`Task ${id} doesn't exist.`);
        const isOff = task.workflow === "off" || (await ports.readSettings()).workflow === "off";
        if (!isOff || (await findOpen())?.taskId === id) return refused(taskDoneRefusal(id));
        return tasksCall(() => ports.useTasks("update", (tasks) => requireTasks(tasks, id).setStatus(id, "done")));
      },
    },
    {
      name: "workflow_switch",
      description:
        "Turns luseen's workflow on or off for the project, or for one task with taskId. Turning it off asks the user first. Use only when the user asks.",
      inputSchema: workflowSwitchInputSchema,
      run: async (input) => {
        const { enabled, taskId } = workflowSwitchInputSchema.parse(input);
        const workflow = enabled ? "on" : "off";
        const what = taskId === undefined ? "this project" : `task ${taskId}`;
        if (!enabled) {
          if (ports.approverMode !== "user") return refused("The workflow can't be turned off in automated mode.");
          const blocked = await switchOffBlocked(taskId);
          if (blocked !== undefined) return blocked;
          const agreed = await askSwitchOff(`Turn luseen's workflow off for ${what}?`, taskId);
          if (agreed !== true)
            return agreed === false ? ok(`The user said no, so the workflow stays on for ${what}.`) : agreed;
        }
        try {
          if (taskId === undefined) {
            const { isChanged } = await ports.switchProject(workflow);
            return ok(switchedText(what, workflow, isChanged), { workflow, isChanged });
          }
          const { task, isChanged } = await ports.switchTask(taskId, workflow);
          return ok(switchedText(what, workflow, isChanged), { workflow, isChanged, task });
        } catch (error) {
          if (error instanceof LuseenError) return refused(error.message);
          throw error;
        }
      },
    },
    {
      name: "qa_handoff",
      description: "Returns what a separate QA agent needs: the spec's three files and the files the change touched.",
      inputSchema: NO_INPUT,
      run: () =>
        withOpen(async (state) => {
          if (state.qa === "off") return refused(qaOffRefusal(state.taskId));
          await ports.states.recordEvent?.(state.key, qaHandoffEvent(state, ports.now()));
          const files = await Promise.all(
            Object.values(SPEC_FILES).map(async (file) => ({
              file,
              content: (await ports.readDocument(`specs/${state.spec}/${file}`)) ?? null,
            })),
          );
          return json({ spec: state.spec, specFiles: files, changedFiles: await ports.changedFiles() });
        }),
    },
    {
      name: "qa_report",
      description:
        "Records one QA run: passed, and the failing test cases. A failure sends the change back to implement for a fix. At most 3 runs per change.",
      inputSchema: qaReportInputSchema,
      run: (input) =>
        withOpen(async (state) =>
          state.qa === "off"
            ? refused(qaOffRefusal(state.taskId))
            : save(recordQaRun(state, qaReportInputSchema.parse(input), ports.now())),
        ),
    },
    {
      name: "review_report",
      description:
        "Records one code review from the review-code skill: approve or changes, with the findings by severity, and optionally each finding as text (items: severity, text, file, line). At most 3 reviews per change.",
      inputSchema: reviewReportInputSchema,
      run: (input) =>
        withOpen(async (state) => save(recordReview(state, reviewReportInputSchema.parse(input), ports.now()))),
    },
    {
      name: "preview_start",
      description: "Starts the project's local environment, leaves it running, and returns the link or command to try.",
      inputSchema: NO_INPUT,
      run: () =>
        withOpen(async (state) => {
          const check = checkPreview(state);
          if ("refusal" in check) return refused(check.refusal);
          const preview = await ports.startPreview();
          if (!check.isRecorded)
            return ok("The change is stopped, so this preview is only for your report to the user.", { preview });
          // The preview can take a while, so the result goes on the latest state.
          const latest = (await findOpen()) ?? state;
          return save(recordPreview(latest, preview.isRunning, preview.detail, ports.now()), { preview });
        }),
    },
    {
      name: "auto_status",
      description: "Shows the progress of an automated run (the latest when no runId is given). Read-only.",
      inputSchema: autoStatusInputSchema,
      run: async (input) => {
        const run = await ports.readRun(autoStatusInputSchema.parse(input).runId);
        return run === undefined ? ok("There's no automated run.", { run: null }) : json({ run });
      },
    },
  ];

  const resources: WorkflowResource[] = [
    {
      name: "specs",
      uri: RESOURCE_URIS.specs,
      description: "The project's specs, from the documents README.",
      read: async () => (await ports.readDocument("README.md")) ?? "There are no project documents.",
    },
    {
      name: "spec",
      uri: RESOURCE_URIS.spec,
      description: "One spec's spec.md, validation.md and verification.md.",
      read: async ({ name }) => {
        const parsed = specNameSchema.safeParse(name);
        if (!parsed.success) return `"${name ?? ""}" isn't a spec name.`;
        const parts = await Promise.all(
          Object.values(SPEC_FILES).map(async (file) => {
            const content = await ports.readDocument(`specs/${parsed.data}/${file}`);
            return `<!-- ${file} -->\n${content ?? "(missing)"}`;
          }),
        );
        return parts.join("\n\n");
      },
    },
    {
      name: "roadmap",
      uri: RESOURCE_URIS.roadmap,
      description: "Roadmaps, milestones and tasks.",
      read: () => Promise.resolve(ports.roadmapText()),
    },
  ];

  const tools = toolList.map((tool) => ({
    ...tool,
    run: async (input: unknown) => {
      // FR-MCP-077, FR-MCP-078: while the workflow is off, no gate moves and no file is recorded.
      if ((await ports.readSettings()).workflow === "off") {
        return GATED_TOOLS.includes(tool.name) ? refused(PROJECT_OFF_REFUSAL) : tool.run(input);
      }
      // Recording files is a side job, so it never stops the tool the agent called.
      if (!SETTLING_TOOLS.includes(tool.name)) await trackOpenFiles().catch(() => undefined);
      // FR-MCP-083: a waiting QA question is answered before the change moves, so another question can't replace it.
      if (QA_WAITING_TOOLS.includes(tool.name)) {
        const open = await findOpen();
        if (open?.pending?.kind === "qa") return askChangeQa(open);
      }
      // Applying a task's QA switch is a side job too: if the task or the change can't be read or saved, the tool
      // still runs, and the switch applies at a later call.
      const qaNote = await applyTaskQa().catch(() => undefined);
      const reply = await tool.run(input);
      return qaNote === undefined ? reply : withNote(reply, qaNote);
    },
  }));
  return { tools, resources };
}

/** Puts a note before the reply's message, or adds it when the reply has none. */
function withNote(reply: Reply, note: string): Reply {
  const parsed = JSON.parse(reply.text) as Record<string, unknown>;
  const message = typeof parsed["message"] === "string" ? `${note} ${parsed["message"]}` : note;
  return { ...reply, text: JSON.stringify({ ...parsed, message }) };
}

function requireTasks(tasks: TaskRecords | undefined, id: number): TaskRecords {
  if (tasks === undefined) throw new UsageError(`Task ${id} doesn't exist.`);
  return tasks;
}

/**
 * FR-MCP-069 to FR-MCP-071: as changeTask, also for a locked or damaged database, since the approval is already saved
 * and only its task is left undone.
 */
function trackTask(run: () => Task): Task | string {
  try {
    return run();
  } catch (error) {
    if (error instanceof LuseenError) return error.message;
    throw error;
  }
}

/** The task, or the reason it couldn't be changed, such as a missing ID. */
function changeTask(run: () => Task): Task | string {
  try {
    return run();
  } catch (error) {
    if (error instanceof UsageError) return error.message;
    throw error;
  }
}

/** Task errors become refusals, as `luseen tasks` reports them. */
function tasksCall(run: () => Task): Reply {
  const task = changeTask(run);
  return typeof task === "string" ? refused(task) : json({ task });
}

/** onboarding FR-ONB-016 to FR-ONB-018: what a folder that isn't set up needs from outside. */
export interface NotSetUpPorts {
  /** The version `npx` runs, so the commands match this server. */
  readonly version: string;
  readSetup(): Promise<FolderSetup>;
  /** A home folder or a filesystem root, which is never set up. */
  isBroadFolder(): Promise<boolean>;
  /** FR-ONB-019: a new project's setup still open, such as one stopped after its brief, and its next step. */
  openProject(): Promise<{ readonly planId: string; readonly nextStep: string } | undefined>;
  /** Whether the folder is set up now, such as by the setup this server asked for. */
  isSetUp(): boolean;
  /** Offers every tool now that the folder is set up, and returns workflow_status's reply. */
  upgrade(): Promise<Reply>;
}

/** FR-MCP-003, onboarding FR-ONB-016: before setup, workflow_status says how to set the folder up. */
export function createNotSetUpTools(ports: NotSetUpPorts): WorkflowTool[] {
  return [
    {
      name: WORKFLOW_STATUS_TOOL,
      description: `${WORKFLOW_STATUS_DESCRIPTION} Before the project is set up, it says how to set it up; pass setupAnswer with the user's answer to the setup question.`,
      inputSchema: notSetUpStatusInputSchema,
      run: async (input) => {
        if (ports.isSetUp()) return ports.upgrade();
        const { setupAnswer } = notSetUpStatusInputSchema.parse(input);
        const project = await ports.openProject();
        if (project !== undefined)
          return ok(
            // The step says itself whether to call plan_resume, or to leave a setup another place is running.
            `A new project's setup is in progress in planning session ${project.planId}. ${project.nextStep}`,
            { change: null, setup: "new-project", planId: project.planId },
          );
        if (await ports.isBroadFolder()) return ok(BROAD_FOLDER_MESSAGE, { change: null, setup: "none" });
        // The user answered the card, so the folder isn't estimated again.
        if (setupAnswer !== undefined)
          return ok(setupAnswerMessage(setupAnswer, ports.version), { change: null, setup: "existing" });
        const setup = await ports.readSetup();
        if (setup.kind === "empty")
          return ok(`${NOT_SET_UP_MESSAGE}\n\n${EMPTY_FOLDER_MESSAGE}`, { change: null, setup: "empty" });
        const estimate =
          setup.files === null
            ? null
            : { files: setup.files, estimatedTokens: setup.estimatedTokens, estimatedCostUsd: setup.estimatedCostUsd };
        return {
          text: JSON.stringify({
            status: "ask-user",
            setup: "existing",
            ...(estimate ?? {}),
            card: setupCard(estimate),
            message: `${NOT_SET_UP_MESSAGE}\n\n${SETUP_CARD_MESSAGE}`,
          }),
          isError: false,
        };
      },
    },
  ];
}
