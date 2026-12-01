/**
 * Runs a command in a pseudo-terminal, so interactive cases can press keys and read the screen. Python's `pty` module
 * relays the keys and output, because Node.js has no pseudo-terminal of its own and node-pty isn't a dependency.
 */
import { spawn, spawnSync } from "node:child_process";
import { stripVTControlCharacters } from "node:util";

/** Found once with the test's own PATH, since a case's PATH may hold only its fake commands. */
function findPython(): string {
  if (process.platform === "win32") return "";
  const found = spawnSync("python3", ["-c", "import sys; print(sys.executable)"], { encoding: "utf8" });
  return found.status === 0 ? found.stdout.trim() : "";
}
const PYTHON = findPython();
const COLUMNS = 120;
const ROWS = 40;

/** The child gets the terminal's size before it starts, so its first screen is drawn at full width. */
const RELAY = `
import fcntl, os, pty, select, struct, sys, termios
pid, fd = pty.fork()
if pid == 0:
    fcntl.ioctl(0, termios.TIOCSWINSZ, struct.pack("HHHH", ${ROWS}, ${COLUMNS}, 0, 0))
    os.execvpe(sys.argv[1], sys.argv[1:], os.environ)
keys = sys.stdin.fileno()
while True:
    ready, _, _ = select.select([fd] + ([keys] if keys >= 0 else []), [], [])
    if fd in ready:
        try:
            data = os.read(fd, 65536)
        except OSError:
            break
        if not data:
            break
        os.write(1, data)
    if keys in ready:
        data = os.read(keys, 1024)
        if data:
            os.write(fd, data)
        else:
            keys = -1
_, status = os.waitpid(pid, 0)
sys.exit(os.waitstatus_to_exitcode(status))
`;

export const isPseudoTerminalAvailable = PYTHON !== "";

export const KEYS = {
  enter: "\r",
  down: "\u001b[B",
  up: "\u001b[A",
  space: " ",
  escape: "\u001b",
  ctrlC: "\u0003",
} as const;

export interface Terminal {
  /** Everything written so far, without colours or cursor moves. */
  screen(): string;
  /** Everything written so far, as written. */
  raw(): string;
  waitFor(text: string, timeoutMs?: number): Promise<void>;
  press(...keys: string[]): Promise<void>;
  readonly exited: Promise<number | null>;
}

const DEFAULT_WAIT_MS = 20_000;
const POLL_MS = 20;
/** Lets a prompt redraw after each key, as a person's typing would. */
const KEY_GAP_MS = 60;

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

export function startInTerminal(
  command: readonly string[],
  options: { readonly cwd: string; readonly env: NodeJS.ProcessEnv },
): Terminal {
  const child = spawn(PYTHON, ["-c", RELAY, ...command], {
    cwd: options.cwd,
    env: { ...options.env, TERM: "xterm-256color" },
    stdio: ["pipe", "pipe", "pipe"],
  });
  let raw = "";
  child.stdout.on("data", (data: Buffer) => (raw += data.toString()));
  child.stderr.on("data", (data: Buffer) => (raw += data.toString()));
  const exited = new Promise<number | null>((resolve) => child.on("close", resolve));
  const screen = (): string => stripVTControlCharacters(raw);
  return {
    screen,
    raw: () => raw,
    exited,
    async waitFor(text, timeoutMs = DEFAULT_WAIT_MS) {
      const deadline = Date.now() + timeoutMs;
      while (!screen().includes(text)) {
        if (Date.now() > deadline) {
          child.kill("SIGKILL");
          throw new Error(`"${text}" never appeared. The screen was:\n${screen()}`);
        }
        await sleep(POLL_MS);
      }
    },
    async press(...keys) {
      for (const key of keys) {
        child.stdin.write(key);
        await sleep(KEY_GAP_MS);
      }
    },
  };
}
