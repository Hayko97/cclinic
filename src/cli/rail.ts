/**
 * The step rail of `luseen install`, `luseen uninstall`, generation and a new project's setup, drawn with
 * @clack/prompts in an interactive terminal (FR-ONB-011), and plain lines everywhere else (FR-ONB-014).
 */
import { cancel, intro, log, outro, S_BAR, S_STEP_ERROR, S_STEP_SUBMIT } from "@clack/prompts";
import { styleText } from "node:util";
import { MS_PER_SECOND } from "../core/constants/limits.js";
import { PRODUCT_NAME } from "../core/constants/paths.js";
import { SPINNER_FRAME_MS, SPINNER_FRAMES } from "../core/constants/terminal.js";
import type { CommandContext } from "./command-context.js";
import { isColorEnabled, type Reporter } from "./reporter.js";

export interface Rail {
  /** True when the rail is drawn, rather than plain lines written. */
  readonly isActive: boolean;
  /** Writes into the rail: progress becomes the running step's message, and the rest waits for it to end. */
  readonly reporter: Reporter;
  /** The intro: `luseen <version>` and the command's title. */
  start(title: string): void;
  /** Runs one step, with a spinner and its elapsed seconds, ended by its result line. */
  step<T>(name: string, run: () => Promise<T>, describe?: (value: T) => string): Promise<T>;
  /** A step that was already done, or needed no work, as a result line. */
  done(message: string): void;
  /** The outro, with the next step. */
  end(message: string): void;
}

export interface RailStream {
  readonly isTTY?: boolean;
  write(text: string): unknown;
}

/** FR-ONB-011, FR-ONB-014: an interactive terminal on stderr, without --json or --quiet. */
export function isRailWanted(
  options: { readonly json?: boolean; readonly quiet?: boolean },
  stderr: RailStream = process.stderr,
): boolean {
  return stderr.isTTY === true && options.json !== true && options.quiet !== true;
}

/** FR-ONB-013: "Cancelled." as the rail's last line. */
export function showCancelled(message: string, stderr: NodeJS.WritableStream = process.stderr): void {
  cancel(message, { output: stderr as NodeJS.WriteStream });
}

/** Output stays as it was: each step only runs, and its own progress lines say what it does. */
export function plainRail(reporter: Reporter): Rail {
  return {
    isActive: false,
    reporter,
    start: () => undefined,
    step: (_name, run) => run(),
    done: (message) => {
      reporter.info(message);
    },
    end: () => undefined,
  };
}

/** The streams whose rail has its intro already, so a command run by another shows one intro. */
const introShownOn = new WeakSet<object>();

interface RunningStep {
  message: string;
  readonly startedAt: number;
  readonly waiting: (() => void)[];
}

export interface DrawnRailOptions {
  readonly stderr: NodeJS.WritableStream & RailStream;
  readonly stdout: RailStream;
  readonly isColored: boolean;
  readonly now?: () => number;
}

export function drawnRail(base: Reporter, version: string, options: DrawnRailOptions): Rail {
  const { stderr, stdout, isColored } = options;
  const output = { output: stderr as NodeJS.WriteStream };
  const now = options.now ?? Date.now;
  const paint = (color: Parameters<typeof styleText>[0], text: string): string =>
    isColored ? styleText(color, text, { validateStream: false }) : text;
  let running: RunningStep | undefined;
  const later = (show: () => void): void => {
    if (running === undefined) show();
    else running.waiting.push(show);
  };
  const seconds = (step: RunningStep): string => `[${Math.floor((now() - step.startedAt) / MS_PER_SECOND)}s]`;
  const firstLine = (message: string): string => message.trim().split("\n")[0] ?? "";

  const reporter: Reporter = {
    info(message) {
      base.debug(message);
      if (running === undefined) log.message(message, output);
      else running.message = firstLine(message).replace(/\.+$/, "");
    },
    warn(message) {
      base.debug(`warning: ${message}`);
      later(() => {
        log.warn(message, output);
      });
    },
    debug: (message) => {
      base.debug(message);
    },
    notice(message) {
      later(() => {
        log.message(message.replace(/^\n+|\n+$/g, ""), output);
      });
    },
    error(message) {
      later(() => {
        log.error(message, output);
      });
    },
    result(message) {
      later(() => stdout.write(`${message}\n`));
    },
    bold: (text) => base.bold(text),
  };

  return {
    isActive: true,
    reporter,
    start(title) {
      // `luseen` in an empty folder goes on to a new project's setup, which carries on the same rail.
      if (introShownOn.has(stderr)) return;
      introShownOn.add(stderr);
      const name = `${PRODUCT_NAME} ${version}`;
      intro(isColored ? `${paint("inverse", ` ${name} `)} ${title}` : `${name} · ${title}`, output);
    },
    async step(name, run, describe) {
      // A step inside a running one, such as the PM's turn while the roadmap is planned, only names what it does now.
      const outer = running;
      if (outer !== undefined) {
        const message = outer.message;
        outer.message = name;
        try {
          return await run();
        } finally {
          outer.message = message;
        }
      }
      const step: RunningStep = { message: name, startedAt: now(), waiting: [] };
      running = step;
      let frame = 0;
      const draw = (): void => {
        const symbol = paint("magenta", SPINNER_FRAMES[frame % SPINNER_FRAMES.length] ?? "");
        stderr.write(`\r\u001b[2K${symbol}  ${step.message} ${paint("dim", seconds(step))}`);
        frame += 1;
      };
      stderr.write(`${paint("gray", S_BAR)}\n`);
      draw();
      const timer = setInterval(draw, SPINNER_FRAME_MS);
      const finish = (symbol: string, text: string): void => {
        clearInterval(timer);
        stderr.write(`\r\u001b[2K${symbol}  ${text} ${paint("dim", seconds(step))}\n`);
        running = undefined;
        for (const show of step.waiting) show();
      };
      try {
        const value = await run();
        finish(paint("green", S_STEP_SUBMIT), describe === undefined ? name : describe(value));
        return value;
      } catch (error) {
        finish(paint("red", S_STEP_ERROR), name);
        throw error;
      }
    },
    done(message) {
      later(() => {
        log.step(message, output);
      });
    },
    end(message) {
      outro(message, output);
    },
  };
}

/** The rail for a command: drawn in an interactive terminal, plain otherwise. */
export function createRail(
  context: CommandContext,
  options: { readonly json?: boolean; readonly quiet?: boolean },
): Rail {
  if (!isRailWanted(options)) return plainRail(context.reporter);
  return drawnRail(context.reporter, context.version, {
    stderr: process.stderr,
    stdout: process.stdout,
    isColored: isColorEnabled("auto", process.stderr, context.environment),
  });
}
