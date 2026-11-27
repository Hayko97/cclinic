/** Values for the PM, developer and QA agents (specs: roadmap-planning, automated-mode). */
import { SECRET_EXTENSIONS, SECRET_FOLDERS, SECRET_NAMES } from "./discovery.js";
import { SECRET_FILES } from "./environment.js";
import { TOOL_FOLDER_NAME } from "./paths.js";

export const READ_ONLY_TOOLS: readonly string[] = ["Read", "Glob", "Grep"];
/** FR-PLAN-005: the PM also researches the web. */
export const PM_TOOLS: readonly string[] = [...READ_ONLY_TOOLS, "WebSearch", "WebFetch"];
export const WRITING_TOOLS: readonly string[] = [...READ_ONLY_TOOLS, "Write", "Edit", "Bash"];

/** Claude Code runs read-only commands such as `git status` without an allow rule, so these need explicit denial. */
export const AGENT_DENIED_TOOLS: readonly string[] = [
  "Bash(git *)",
  "Bash(sudo *)",
  "Bash(* .env*)",
  ...SECRET_FILES.map((file) => `Read(**/${file})`),
];

/** FR-AUTO-017: Git commands that change the repository or its settings. Read-only ones, such as `git diff`, are allowed. */
export const REPOSITORY_CHANGING_GIT_COMMANDS: readonly string[] = [
  "commit",
  "push",
  "reset",
  "checkout",
  "switch",
  "merge",
  "rebase",
  "stash",
  "worktree",
  "clean",
  "tag",
  "remote",
  "config",
  // Code review run 1: everything else that moves refs, rewrites history or fetches: refs are shared with the user's
  // own repository, so `git update-ref refs/heads/main` from a worktree would move the user's branch.
  "pull",
  "fetch",
  "cherry-pick",
  "revert",
  "am",
  "update-ref",
  "symbolic-ref",
  "commit-tree",
  "replace",
  "notes",
  "submodule",
  "filter-branch",
  "filter-repo",
  "reflog",
  "gc",
  "prune",
  "update-index",
  "read-tree",
  // QA run 4: these move HEAD, or change the repository's settings or hooks.
  "bisect",
  "init",
  "sparse-checkout",
  "lfs",
  "maintenance",
  "fast-import",
];

/**
 * FR-AUTO-017: `git branch` with one option or name lists branches, such as `git branch -a` or `--show-current`, or
 * creates one. Two or more arguments, as every delete, rename, copy, move or tracking form takes (`-vD x`, `--del x`,
 * `-m a b`), are denied, and so are the one-argument forms that change settings (QA of FR-AUTO-017, DEF-1).
 */
/** Short options that change a branch or its settings, which Git also takes with the value attached (`-umain`). */
const BRANCH_CHANGING_LETTERS = ["u", "m", "M", "c", "C", "d", "D", "f"];
/** Listing options a changing one can be bundled after, such as `-vumain`. */
const BRANCH_LISTING_LETTERS = ["a", "r", "v", "q", "l"];
const BRANCH_BUNDLES: readonly string[] = [
  "",
  ...BRANCH_LISTING_LETTERS,
  ...BRANCH_LISTING_LETTERS.flatMap((first) => BRANCH_LISTING_LETTERS.map((second) => first + second)),
];
const BRANCH_CHANGING_RULES: readonly string[] = [
  "Bash(git branch * *)",
  "Bash(git branch --u*)",
  "Bash(git branch --se*)",
  "Bash(git branch --e*)",
  ...BRANCH_BUNDLES.flatMap((bundle) =>
    BRANCH_CHANGING_LETTERS.map((letter) => `Bash(git branch -${bundle}${letter}*)`),
  ),
];

/**
 * `.env` files that hold secrets, beyond SECRET_FILES. Templates such as `.env.example` aren't secrets, and deny rules
 * can't make an exception, so the names are listed (QA run 4, DEF-3).
 */
const MORE_ENV_SECRET_FILES: readonly string[] = [
  ".env.dev",
  ".env.prod",
  ".env.stage",
  ".env.qa",
  ".env.ci",
  ".env.development.local",
  ".env.production.local",
  ".env.test.local",
  ".env.staging.local",
];
const ENV_SECRET_FILES: readonly string[] = [
  ...SECRET_FILES.filter((file) => file.startsWith(".env")),
  ...MORE_ENV_SECRET_FILES,
];
/** Secret file names a shell command can name. A bare word such as `credentials` would deny ordinary searches. */
const SHELL_SECRET_NAMES: readonly string[] = [...SECRET_NAMES].filter((name) => /[._]/.test(name));
/**
 * What may come before a secret file's name in a command, so it starts a path: a space, a folder, a quote, `=` or `<`.
 * Not a letter, so `grep process.env src` isn't denied (code review run 2).
 */
const BEFORE_SECRET_NAME: readonly string[] = [" ", "/", "=", "<", '"', "'"];
/** What may follow a secret file's name in a command: nothing, arguments, a quote or a redirection. */
const AFTER_SECRET_NAME: readonly string[] = ["", " *", ">*", '"*', "'*"];
/**
 * A secret extension ends a file name, so it can't be anchored like a name, and `jq '.key' a.json` must still run: a
 * command is denied only when the name ends it or a redirection follows.
 */
const AFTER_SECRET_EXTENSION: readonly string[] = ["", ">*"];

/**
 * FR-AUTO-017: what every automated-run agent is denied. A command naming a secret file by any path, such as
 * `cat ./.env` or `cat ~/.ssh/id_rsa`, is denied, and one naming a template, such as `cat .env.example`, isn't. A rule
 * ending in ` *` matches the command with arguments, so each command is also denied bare. Git's options before the
 * command, such as `-C`, `-c` and `--git-dir`, would let a command name another repository or setting, so they're
 * denied too.
 */
export const AUTO_AGENT_DENIED_TOOLS: readonly string[] = [
  ...REPOSITORY_CHANGING_GIT_COMMANDS.flatMap((command) => [`Bash(git ${command})`, `Bash(git ${command} *)`]),
  ...BRANCH_CHANGING_RULES,
  "Bash(git -*)",
  "Bash(sudo)",
  "Bash(sudo *)",
  ...[...ENV_SECRET_FILES, ...SHELL_SECRET_NAMES].flatMap((name) =>
    BEFORE_SECRET_NAME.flatMap((before) => AFTER_SECRET_NAME.map((after) => `Bash(*${before}${name}${after})`)),
  ),
  ...[...SECRET_EXTENSIONS].flatMap((extension) =>
    AFTER_SECRET_EXTENSION.map((after) => `Bash(*.${extension}${after})`),
  ),
  ...[...SECRET_FOLDERS].map((folder) => `Bash(*${folder}/*)`),
  ...[...ENV_SECRET_FILES, ...SECRET_NAMES].map((file) => `Read(**/${file})`),
  ...[...SECRET_EXTENSIONS].map((extension) => `Read(**/*.${extension})`),
  ...[...SECRET_FOLDERS].flatMap((folder) => [`Read(**/${folder}/**)`, `Read(~/${folder}/**)`]),
];

/** FR-AUTO-017: developer, DevOps, QA and reviewer agents run any other command, and write only in their worktree. */
export const WORKTREE_AGENT_ALLOWED_TOOLS: readonly string[] = [
  ...READ_ONLY_TOOLS,
  "Write(./**)",
  "Edit(./**)",
  "Bash",
];

/** FR-PLAN-007, FR-PLAN-008, FR-PLAN-010, FR-PLAN-015. The limits are estimates, recorded as open questions. */
export const PLAN_LIMITS = {
  maxTurns: 40,
  emptyRepliesInARow: 2,
  maxReplyChars: 8_000,
  maxUserMessageChars: 20_000,
  maxSuggestions: 4,
  maxSuggestionChars: 200,
  maxSources: 10,
  /** FR-PLAN-062: what `plan_ask` takes, as Claude Code's own question tool does. */
  maxQuestions: 4,
  minQuestionOptions: 2,
  maxQuestionOptions: 4,
  maxQuestionHeaderChars: 12,
  maxQuestionChars: 300,
  maxOptionLabelChars: 60,
  maxOptionDescriptionChars: 200,
  /** FR-PLAN-063: an answer typed instead of an option. */
  maxOtherAnswerChars: 2_000,
  /** The start of the first message, shown in session lists (FR-PLAN-031). */
  summaryChars: 80,
  /** A planning transcript entry is shown whole up to here: a 20,000-character message with its file list. */
  transcriptEntryChars: 40_000,
} as const;

export const BYTES_PER_MEGABYTE = 1024 * 1024;

/** FR-PLAN-022: what may be attached, and how much. */
export const ATTACHMENT_LIMITS = {
  imageMaxBytes: 5 * BYTES_PER_MEGABYTE,
  documentMaxBytes: 20 * BYTES_PER_MEGABYTE,
  perMessage: 10,
  perSession: 30,
} as const;
export const IMAGE_EXTENSIONS: readonly string[] = [".png", ".jpg", ".jpeg", ".gif", ".webp"];
export const DOCUMENT_EXTENSIONS: readonly string[] = [".pdf", ".docx", ".md", ".txt", ".csv"];

/** FR-PLAN-030: one folder per planning session. */
export const PLANS_FOLDER = `${TOOL_FOLDER_NAME}/plans`;
export const PLAN_SESSION_FILE = "session.json";
export const PLAN_ATTACHMENTS_FOLDER = "attachments";
export const PLAN_ID_PREFIX = "plan-";
/** A planning session ID, such as `plan-3` (FR-PLAN-030). */
export const PLAN_ID_SOURCE = "plan-[1-9]\\d{0,8}";
export const PLAN_ID_PATTERN = new RegExp(`^${PLAN_ID_SOURCE}$`);
/** FR-PLAN-005, FR-MCP-046: the planning tools a PM turn luseen drives may call. */
export const PLAN_DRIVEN_TOOL_NAMES = ["plan_status", "plan_suggest", "plan_propose"] as const;
/** FR-PLAN-062, FR-MCP-046: offered only to a PM turn luseen drives; in Claude Code the PM uses its own tool. */
export const ASK_TOOL_NAME = "plan_ask";
/** FR-PLAN-058: the planning tools every PM turn luseen drives can't go without. */
export const PLAN_TURN_TOOL_NAMES = [ASK_TOOL_NAME, "plan_suggest", "plan_propose"] as const;
/** FR-MCP-048: offered only to a new-project session. */
export const BRIEF_TOOL_NAME = "brief_propose";

/** FR-PLAN-050, FR-PLAN-051: the brief a new-project session writes, and where. */
export const BRIEF_LIMITS = { minChars: 200, maxChars: 20_000 } as const;
export const BRIEF_FILE = "README.md";
export const PROJECT_DOCS_FOLDER = "docs";
/** FR-PLAN-050: the brief's `##` sections, in order. */
export const BRIEF_SECTIONS: readonly string[] = [
  "What it is",
  "Who uses it",
  "Main features",
  "Stack",
  "How we write code",
  "Out of scope for now",
];

export const AUTO_LIMITS = {
  developers: { minimum: 1, maximum: 8, default: 2 },
  /** FR-AUTO-056: failed attempts at one task in a run before it needs the user. */
  attempts: { minimum: 1, maximum: 50, default: 8 },
  /** FR-AUTO-024: PM spec reviews, QA runs and PM implementation reviews, each per attempt at a task. */
  roundsPerStage: 3,
  /** FR-AUTO-023: how often in a row a step whose agent couldn't do its work is run again without counting. */
  stepReruns: 3,
  /** FR-AUTO-048: how often a diagnosis that failed or wasn't valid is run again. */
  diagnosisReruns: 3,
  /** FR-AUTO-051: how often a PM reply that wasn't valid is asked again. */
  missingWorkReruns: 3,
  /** FR-AUTO-055: diagnoses in a row at the same step caused by luseen itself that make the task a luseen problem. */
  sameCauseInARow: 3,
  /** FR-AUTO-054: attempts at integrating one earlier run before it's left out. */
  integrationAttempts: 3,
  /** FR-AUTO-051: tasks the PM may add for one failing task in a run, and for a task the PM itself added. */
  addedTasksPerTask: 3,
  addedTasksPerAddedTask: 1,
  /** FR-AUTO-059: how often the PM may answer one task's question in a run. */
  pmAnswersPerTask: 3,
  /** FR-AUTO-059: tries at a valid PM answer before the task asks the user. */
  pmAnswerTries: 3,
} as const;

/** FR-AUTO-048, FR-AUTO-050: the most of a reason, diagnosis field or question a run saves; a longer one is cut. */
export const AUTO_REASON_MAX_CHARS = 2_000;
/** FR-AUTO-048: the most of one step log the diagnosis is given; a longer one is given its newest part. */
export const DIAGNOSIS_LOG_MAX_CHARS = 20_000;
/** FR-AUTO-050: how often a run checks for the user's answers while a task waits for one. */
export const ANSWER_POLL_MS = 2_000;

/** FR-AUTO-060: how often a --keep-going run with nothing to do checks for new tasks, answers and changes. */
export const IDLE_CHECK_MS = 60_000;

/** FR-AUTO-061: how often a --keep-going run checks a usage limit Claude gave no reset time for. */
export const LIMIT_CHECK_MS = 5 * 60_000;
/** FR-AUTO-050: the longest answer a user may give a waiting task. */
export const ANSWER_MAX_CHARS = 4_000;
/** FR-AUTO-050: one file per answered task in a run's folder, read and removed by the run. */
export const RUN_ANSWERS_FOLDER = "answers";

export const AUTO_FOLDER = `${TOOL_FOLDER_NAME}/auto`;
export const AUTO_BRANCH_PREFIX = "luseen/auto";
export const AUTO_LOCK_FILE = ".lock";
export const RUN_STATE_FILE = "run.json";
export const RUN_REPORT_FILE = "report.md";
export const RUN_LOGS_FOLDER = "logs";
/** FR-GUI-032: the most of a run's report or one log the GUI shows; a longer one shows its newest part. */
export const RUN_FILE_MAX_CHARS = 500_000;
/** FR-AUTO-039: one file per agent session, so the GUI can show it. */
export const RUN_SESSIONS_FOLDER = "sessions";
export const RUN_WORKTREES_FOLDER = "worktrees";
/** FR-GUI-097: the worktree a finished run's code is previewed from, in its run's worktrees folder. */
export const REVIEW_WORKTREE_NAME = "review";
export const WIP_COMMIT_MARKER = "WIP";

/** Creating a worktree copies the project, which takes longer than other Git commands. */
export const AUTO_GIT_TIMEOUT_MS = 300_000;
export const AUTO_COMMIT_IDENTITY = { name: "luseen", email: "luseen@localhost" } as const;
export const MAX_REVIEW_DIFF_CHARS = 200_000;
/** The skills developer and QA agents follow. They must be committed, since agents work from HEAD. */
export const AUTO_REQUIRED_SKILLS: readonly string[] = [
  "create-spec",
  "refine-spec",
  "write-code",
  "implement-spec",
  "test-spec",
];
export const NOTIFY_TIMEOUT_MS = 10_000;
export const TERMINAL_BELL = "\u0007";
export const RUN_ID_FIELD_DIGITS = 2;
/** What `createRunId` makes: UTC `YYYYMMDD-HHMMSS`, maybe with `-2`, `-3`... */
/** A run ID, such as `20261112-150000` or `20261112-150000-2` (FR-AUTO-010). */
export const RUN_ID_SOURCE = "\\d{8}-\\d{6}(?:-\\d{1,6})?";
export const RUN_ID_PATTERN = new RegExp(`^${RUN_ID_SOURCE}$`);
/** The `YYYYMMDD-HHMMSS` part of a run ID. */
export const RUN_ID_TIME_LENGTH = 15;
/** The second run started in the same second gets `-2`. */
export const FIRST_RUN_ID_SUFFIX = 2;
