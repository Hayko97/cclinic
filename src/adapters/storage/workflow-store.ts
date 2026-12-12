/** The saved state of each change in `.luseen/workflow/`, one file per change (FR-MCP-038). */
import { existsSync } from "node:fs";
import { appendFile, mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { LOCK_WAIT_MS } from "../../core/constants/limits.js";
import { JSON_INDENT } from "../../core/constants/terminal.js";
import { changeEvents, parseChangeEvents, trimmedEvents, type ChangeEvent } from "../../core/change-events.js";
import {
  ENDED_CHANGES_FOLDER,
  EVENTS_EXTENSION,
  EVENTS_FOLDER,
  EVENTS_MAX_BYTES,
  STATE_LOCK_FILE,
  STATE_LOCK_STALE_MS,
  WORKFLOW_FOLDER,
} from "../../core/constants/workflow.js";
import { UsageError } from "../../core/errors.js";
import { redact } from "../../core/redaction.js";
import { listFolder } from "./folder-listing.js";
import { isOpenChange, workflowStateSchema, type WorkflowState } from "../../core/workflow.js";
import { ensureIgnoredFolder } from "./document-store.js";
import { takeLock } from "./file-lock.js";

const STATE_EXTENSION = ".json";
/** The keys `stateKey` makes, the only ones used in a kept file's name. */
const SAFE_KEY = /^[\w.-]+$/;
/** The first copy of a kept file's name is numbered 2, as the original counts as the first. */
const FIRST_COPY_NUMBER = 2;

export interface WorkflowStore {
  list(): Promise<readonly WorkflowState[]>;
  /** Every state that can be read, and why each other one can't, so one damaged file hides nothing else. */
  listReadable(): Promise<{ readonly states: readonly WorkflowState[]; readonly problems: readonly string[] }>;
  /** Saves under the folder's lock, keeping the sessions a hook linked meanwhile (FR-MCP-038, FR-MCP-045). */
  save(state: WorkflowState): Promise<void>;
  /** Re-reads the open change under the lock and saves what `change` makes of it (FR-MCP-045). */
  updateOpen(change: (state: WorkflowState) => WorkflowState, signal?: AbortSignal): Promise<void>;
  /**
   * Reads the change with `key` under the lock, and saves the state `decide` returns, if any, before the lock is
   * released, so nothing is written between the read and the save (FR-GUI-038).
   */
  update<T>(
    key: string,
    decide: (state: WorkflowState | undefined) => { readonly save?: WorkflowState; readonly value: T },
  ): Promise<T>;
  /** FR-MCP-066: the ended changes kept while their files are uncommitted. Unreadable ones are left out. */
  listEnded(): Promise<readonly WorkflowState[]>;
  /** FR-MCP-066: moves the ended change saved under `key` to the kept changes, if there is one. */
  keepEnded(key: string): Promise<void>;
  /** FR-MCP-066: deletes a kept ended change. */
  removeEnded(state: WorkflowState): Promise<void>;
  /** FR-PANE-019: records an event that changes no state, such as a QA hand-off. Never fails. */
  recordEvent(key: string, event: ChangeEvent): Promise<void>;
  /** FR-PANE-017: a change's events, and how many lines couldn't be read; none when it has no file. */
  readEvents(key: string): Promise<{ readonly events: ChangeEvent[]; readonly skipped: number }>;
}

/**
 * One writer at a time. A save merges in the sessions on disk, and `updateOpen` reads the state inside the
 * lock, so no session is lost; other fields are written as the caller read them.
 */
async function withLock<T>(folder: string, signal: AbortSignal, run: () => Promise<T>): Promise<T> {
  // The state and preview logs stay on this machine, so they're never listed or committed as changes.
  await ensureIgnoredFolder(folder);
  const lock = await takeLock(path.join(folder, STATE_LOCK_FILE), {}, { signal, staleAfterMs: STATE_LOCK_STALE_MS });
  try {
    return await run();
  } finally {
    // A failed release mustn't hide the save's own error; a lock left behind is replaced later.
    await lock.release().catch(() => undefined);
  }
}

type LinkedSession = WorkflowState["sessions"][number];

/**
 * Sessions and files are only ever added, and session times only move outwards, so a save from a state read
 * earlier never drops a session or a file a hook recorded since, or moves a last-seen time back (FR-MCP-064).
 */
function withLinkedSessions(state: WorkflowState, saved: WorkflowState | undefined): WorkflowState {
  // A key is reused by the next change on the same task or branch, which starts with no sessions.
  if (saved === undefined || saved.startedAt !== state.startedAt) return state;
  const merged = new Map<string, LinkedSession>(saved.sessions.map((session) => [session.sessionId, session]));
  for (const session of state.sessions) {
    const other = merged.get(session.sessionId);
    merged.set(
      session.sessionId,
      other === undefined
        ? session
        : {
            ...session,
            firstSeenAt: other.firstSeenAt < session.firstSeenAt ? other.firstSeenAt : session.firstSeenAt,
            lastSeenAt: other.lastSeenAt > session.lastSeenAt ? other.lastSeenAt : session.lastSeenAt,
          },
    );
  }
  const files = [...new Set([...saved.files, ...state.files])].sort();
  return { ...state, sessions: [...merged.values()], files };
}

/** FR-MCP-066: `<key>-<YYYYMMDDTHHmmss>.json`, from when the change started, with `-2`, `-3`… when it's taken. */
function endedFileName(state: WorkflowState, taken: readonly string[]): string {
  const stamp = state.startedAt.replace(/[-:]/g, "").replace(/\..*$/, "").replace(/Z$/, "");
  const base = `${state.key}-${stamp}`;
  let name = `${base}${STATE_EXTENSION}`;
  for (let copy = FIRST_COPY_NUMBER; taken.includes(name); copy += 1)
    name = `${base}-${String(copy)}${STATE_EXTENSION}`;
  return name;
}

function isSameChange(first: WorkflowState, second: WorkflowState): boolean {
  return first.key === second.key && first.startedAt === second.startedAt;
}

export function workflowFolder(target: string): string {
  return path.join(target, WORKFLOW_FOLDER);
}

async function readState(file: string): Promise<WorkflowState | undefined> {
  let text: string;
  try {
    text = await readFile(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
  let parsed: ReturnType<typeof workflowStateSchema.safeParse> | undefined;
  try {
    parsed = workflowStateSchema.safeParse(JSON.parse(text));
  } catch {
    parsed = undefined;
  }
  if (parsed?.success !== true)
    throw new UsageError(`${file} isn't a readable workflow state. Delete it to start the change again.`);
  return parsed.data;
}

/**
 * FR-MCP-010, FR-MCP-072, FR-MCP-085: a field still at its default is left out, so a luseen from before it, such as another
 * session's server, can still read the state while versions overlap.
 */
function withoutDefaults(state: WorkflowState): Partial<WorkflowState> {
  const { title, isTaskAdded, qa, ...rest } = state;
  return {
    ...rest,
    ...(title === null ? {} : { title }),
    ...(isTaskAdded ? { isTaskAdded } : {}),
    ...(qa === "on" ? {} : { qa }),
  };
}

/**
 * FR-PANE-019, FR-PANE-020: appends events to the change's events file, dropping its oldest half when it would pass
 * the size limit. Called under the folder's lock. Events only show the process, so a failure never fails the save.
 */
async function appendEvents(folder: string, key: string, events: readonly ChangeEvent[]): Promise<void> {
  if (events.length === 0 || !SAFE_KEY.test(key)) return;
  try {
    const file = path.join(folder, EVENTS_FOLDER, `${key}${EVENTS_EXTENSION}`);
    await mkdir(path.dirname(file), { recursive: true });
    const lines = events.map((event) => `${redact(JSON.stringify(event)).text}\n`).join("");
    const text = await readFile(file, "utf8").catch(() => "");
    const trimmed = trimmedEvents(text, lines, EVENTS_MAX_BYTES);
    if (trimmed === undefined) await appendFile(file, lines);
    else await writeFile(file, trimmed);
  } catch {
    // The events are for the process pane only: the state was saved, which is what the tool reports.
  }
}

async function writeState(file: string, state: WorkflowState, before: WorkflowState | undefined): Promise<void> {
  const temporary = `${file}.${process.pid}.tmp`;
  await writeFile(temporary, `${redact(JSON.stringify(withoutDefaults(state), null, JSON_INDENT)).text}\n`);
  await rename(temporary, file);
  await appendEvents(path.dirname(file), state.key, changeEvents(before, state));
}

export function openWorkflowStore(target: string): WorkflowStore {
  const folder = workflowFolder(target);
  const list = async (): Promise<readonly WorkflowState[]> => {
    const names = await readdir(folder).catch(() => []);
    const states = await Promise.all(
      names.filter((name) => name.endsWith(STATE_EXTENSION)).map((name) => readState(path.join(folder, name))),
    );
    return states.filter((state): state is WorkflowState => state !== undefined);
  };
  const endedFolder = path.join(folder, ENDED_CHANGES_FOLDER);
  /** FR-PANE-020: kept changes' events, apart from their states, which are all `ended/` holds (FR-MCP-066). */
  const endedEventsFolder = path.join(folder, EVENTS_FOLDER, ENDED_CHANGES_FOLDER);
  return {
    list,
    listEnded: async () => {
      const names = await readdir(endedFolder).catch(() => []);
      const results = await Promise.allSettled(
        names.filter((name) => name.endsWith(STATE_EXTENSION)).map((name) => readState(path.join(endedFolder, name))),
      );
      return results.flatMap((result) =>
        result.status === "fulfilled" && result.value !== undefined ? [result.value] : [],
      );
    },
    keepEnded: async (key) => {
      if (!existsSync(folder)) return;
      await withLock(folder, AbortSignal.timeout(LOCK_WAIT_MS), async () => {
        // Looked up among the saved states, so the key is never used to build a path.
        const ended = (await list()).find((state) => state.key === key && !isOpenChange(state));
        if (ended === undefined || !SAFE_KEY.test(ended.key)) return;
        await mkdir(endedFolder, { recursive: true });
        const taken = await readdir(endedFolder);
        const name = endedFileName(ended, taken);
        await rename(path.join(folder, `${ended.key}${STATE_EXTENSION}`), path.join(endedFolder, name));
        // FR-PANE-020: its events go with it, under the same name; a change with no events has no file.
        await mkdir(endedEventsFolder, { recursive: true });
        await rename(
          path.join(folder, EVENTS_FOLDER, `${ended.key}${EVENTS_EXTENSION}`),
          path.join(endedEventsFolder, `${path.basename(name, STATE_EXTENSION)}${EVENTS_EXTENSION}`),
        ).catch(() => undefined);
      });
    },
    removeEnded: (state) =>
      withLock(folder, AbortSignal.timeout(LOCK_WAIT_MS), async () => {
        // Found among the files listed there, so a key never reaches outside the folder.
        for (const name of await readdir(endedFolder).catch((): string[] => [])) {
          if (!name.endsWith(STATE_EXTENSION)) continue;
          const kept = await readState(path.join(endedFolder, name)).catch(() => undefined);
          if (kept === undefined || !isSameChange(kept, state)) continue;
          await rm(path.join(endedFolder, name));
          await rm(path.join(endedEventsFolder, `${path.basename(name, STATE_EXTENSION)}${EVENTS_EXTENSION}`), {
            force: true,
          });
        }
      }),
    listReadable: async () => {
      // A folder that can't be read is a problem to show, not an empty list (FR-GUI-014).
      const listing = await listFolder(folder);
      if (listing.kind === "unreadable") return { states: [], problems: [listing.problem] };
      const names = listing.names.filter((name) => name.endsWith(STATE_EXTENSION));
      const results = await Promise.allSettled(names.map((name) => readState(path.join(folder, name))));
      return {
        states: results.flatMap((result) =>
          result.status === "fulfilled" && result.value !== undefined ? [result.value] : [],
        ),
        problems: results.flatMap((result) =>
          result.status === "rejected"
            ? [result.reason instanceof Error ? result.reason.message : String(result.reason)]
            : [],
        ),
      };
    },
    // Written to a temporary file and renamed, so a failed write leaves the last state whole (FR-MCP-038, FR-MCP-039).
    save: (state) =>
      withLock(folder, AbortSignal.timeout(LOCK_WAIT_MS), async () => {
        const file = path.join(folder, `${state.key}${STATE_EXTENSION}`);
        const saved = await readState(file);
        await writeState(file, withLinkedSessions(state, saved), saved);
      }),
    readEvents: async (key) => {
      if (!SAFE_KEY.test(key)) return { events: [], skipped: 0 };
      // FR-PANE-020: kept changes' events are under their kept names, `<key>-<time>`; a reader keeps one change's.
      const kept = (await readdir(endedEventsFolder).catch((): string[] => [])).filter(
        (name) => name.startsWith(`${key}-`) && name.endsWith(EVENTS_EXTENSION),
      );
      const texts = await Promise.all(
        [
          path.join(folder, EVENTS_FOLDER, `${key}${EVENTS_EXTENSION}`),
          ...kept.map((name) => path.join(endedEventsFolder, name)),
        ].map((file) => readFile(file, "utf8").catch(() => "")),
      );
      return parseChangeEvents(texts.join("\n"));
    },
    recordEvent: async (key, event) => {
      if (!existsSync(folder)) return;
      await withLock(folder, AbortSignal.timeout(LOCK_WAIT_MS), () => appendEvents(folder, key, [event])).catch(
        () => undefined,
      );
    },
    updateOpen: async (change, signal = AbortSignal.timeout(LOCK_WAIT_MS)) => {
      // A project with no workflow folder has no change, and gets no new files.
      if (!existsSync(folder)) return;
      await withLock(folder, signal, async () => {
        const open = (await list()).find(isOpenChange);
        if (open !== undefined)
          await writeState(path.join(folder, `${open.key}${STATE_EXTENSION}`), change(open), open);
      });
    },
    update: async (key, decide) => {
      // A project with no workflow folder has no change to update, and gets no new files.
      if (!existsSync(folder)) return decide(undefined).value;
      return withLock(folder, AbortSignal.timeout(LOCK_WAIT_MS), async () => {
        // Looked up among the saved states, so the key is never used to build a path.
        const current = (await list()).find((state) => state.key === key);
        const decision = decide(current);
        if (current !== undefined && decision.save !== undefined)
          await writeState(path.join(folder, `${current.key}${STATE_EXTENSION}`), decision.save, current);
        return decision.value;
      });
    },
  };
}
