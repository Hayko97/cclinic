/**
 * Console questions, asked with @clack/prompts and answered with the arrow keys and Enter (FR-ONB-012). They write
 * to stderr, so stdout stays clean for scripts (FR-CLI-006). Ctrl+C or Escape cancels (FR-ONB-013).
 */
import { confirm, isCancel, multiselect, select, text } from "@clack/prompts";
import { CancelledError, UsageError } from "../core/errors.js";
import { EFFORT_OPTIONS, MODEL_OPTIONS, validOptionsText, type Effort, type ModelChoice } from "../core/models.js";

/** One choice of a menu: what it returns, what it shows, and a hint shown beside it. */
export interface MenuOption<T> {
  readonly value: T;
  readonly label: string;
  readonly hint?: string;
}

function answered<T>(value: T | symbol): T {
  if (isCancel(value)) throw new CancelledError("Cancelled.");
  return value as T;
}

/** Clack types an option by whether its value is a primitive, which a generic value can't show, so it's cast here. */
function clackOptions<T>(options: readonly MenuOption<T>[]): Parameters<typeof select<T>>[0]["options"] {
  return options.map((option) => ({
    value: option.value,
    label: option.label,
    ...(option.hint === undefined ? {} : { hint: option.hint }),
  })) as Parameters<typeof select<T>>[0]["options"];
}

export function isInteractive(): boolean {
  return process.stdin.isTTY;
}

/** Both ends are a terminal, so a question can be a menu rather than numbered text (FR-ONB-015). */
export function isRichTerminal(): boolean {
  return isInteractive() && process.stderr.isTTY;
}

export function requireTerminal(): void {
  if (!isInteractive()) {
    throw new UsageError(`A menu needs an interactive terminal, so pass a value instead.\n\n${validOptionsText()}`);
  }
}

export function menuChoices<T extends string>(
  options: readonly { value: T; label: string; hint: string }[],
): MenuOption<T>[] {
  return options.map((option) => ({ value: option.value, label: option.label, hint: option.hint }));
}

export function chooseModel(current: ModelChoice): Promise<ModelChoice> {
  requireTerminal();
  return chooseOption("Choose a model", menuChoices(MODEL_OPTIONS), current);
}

export function chooseEffort(current: Effort): Promise<Effort> {
  requireTerminal();
  return chooseOption("Choose a reasoning level", menuChoices(EFFORT_OPTIONS), current);
}

export async function askToConfirm(message: string, defaultAnswer = false): Promise<boolean> {
  return answered<boolean>(await confirm({ message, initialValue: defaultAnswer, output: process.stderr }));
}

export async function chooseOption<T>(
  message: string,
  options: readonly MenuOption<T>[],
  initialValue?: T,
): Promise<T> {
  return answered<T>(
    await select<T>({
      message,
      options: clackOptions(options),
      ...(initialValue === undefined ? {} : { initialValue }),
      maxItems: options.length,
      output: process.stderr,
    }),
  );
}

export async function chooseSeveral<T>(message: string, options: readonly MenuOption<T>[]): Promise<T[]> {
  return answered<T[]>(
    await multiselect<T>({
      message,
      options: clackOptions(options),
      maxItems: options.length,
      required: true,
      output: process.stderr,
    }),
  );
}

export function chooseFrom<T>(message: string, choices: readonly { value: T; name: string }[]): Promise<T> {
  return chooseOption(
    message,
    choices.map((choice) => ({ value: choice.value, label: choice.name })),
  );
}

export async function askText(message: string): Promise<string> {
  // Clack gives no value when Enter is pressed on an empty line.
  const value = answered<string | undefined>(await text({ message, output: process.stderr }));
  return value ?? "";
}
