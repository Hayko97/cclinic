/**
 * What luseen's MCP server tells Claude Code in a folder that isn't set up (spec: onboarding FR-ONB-016 to
 * FR-ONB-020): an empty folder starts the PM's brief, and a folder with code is set up once the user agrees.
 */
import { z } from "zod";
import { NPX_COMMAND, NPX_YES_FLAG } from "./constants/onboarding.js";
import { PRODUCT_NAME } from "./constants/paths.js";

export const SETUP_ANSWERS = ["Set it up", "Not now"] as const;
export type SetupAnswer = (typeof SETUP_ANSWERS)[number];

export const notSetUpStatusInputSchema = z.strictObject({ setupAnswer: z.enum(SETUP_ANSWERS).optional() });

/** FR-ONB-016: what generation would read and cost, as `luseen --dry-run --json` reports it. */
export interface SetupEstimate {
  readonly files: number;
  readonly estimatedTokens: number;
  /** Null with a Claude subscription, which has no per-token price. */
  readonly estimatedCostUsd: number | null;
}

/** The part of `luseen --dry-run --json` the setup question needs. */
export const dryRunPreviewSchema = z.object({
  estimatedTokens: z.number(),
  estimatedCostUsd: z.number().nullable(),
  included: z.array(z.unknown()),
});

/** `existing` with null files when the dry run couldn't estimate (FR-ONB-016). */
export type FolderSetup =
  | { readonly kind: "empty" }
  | ({ readonly kind: "existing" } & SetupEstimate)
  | { readonly kind: "existing"; readonly files: null };

export const BROAD_FOLDER_MESSAGE =
  "This folder is a home folder or a filesystem root, not a project, so luseen doesn't set it up. Work on the user's request without luseen's lifecycle.";

/** The package luseen runs from, pinned to a version, so a later release changes nothing until installed again. */
export function luseenPackage(version: string): string {
  return `${PRODUCT_NAME}@${version}`;
}

/** The `npx` command that runs this luseen version, so nothing depends on a global install. */
export function luseenCommand(version: string, args: readonly string[]): string {
  return [NPX_COMMAND, NPX_YES_FLAG, luseenPackage(version), ...args].join(" ");
}

const COST_DECIMALS = 2;

function usageText(estimate: SetupEstimate): string {
  if (estimate.estimatedCostUsd !== null) return `about $${estimate.estimatedCostUsd.toFixed(COST_DECIMALS)}`;
  return `about ${estimate.estimatedTokens.toLocaleString("en-US")} tokens`;
}

/** FR-ONB-016: the one question asked before generation uses the user's Claude usage. */
export function setupCard(estimate: SetupEstimate | null) {
  const usage =
    estimate === null
      ? "It uses your Claude usage to write its specs."
      : `It reads ${estimate.files.toLocaleString("en-US")} file${estimate.files === 1 ? "" : "s"} and uses ${usageText(estimate)} of your Claude usage to write its specs.`;
  return {
    questions: [
      {
        header: "Set up",
        question: `Set up luseen for this project? ${usage}`,
        multiSelect: false,
        options: [
          {
            label: SETUP_ANSWERS[0],
            description: "Write the specs and the agent setup, then carry on with your request.",
          },
          { label: SETUP_ANSWERS[1], description: "Work on your request without luseen's lifecycle." },
        ],
      },
    ],
  };
}

export const SETUP_CARD_MESSAGE =
  "Ask the user with exactly this card, using your question tool (AskUserQuestion), then call workflow_status again with `setupAnswer` set to the label they picked.";

/** FR-ONB-017 */
export function setupAnswerMessage(answer: SetupAnswer, version: string): string {
  if (answer === "Not now")
    return "The user doesn't want luseen set up now. Work on their request without luseen's lifecycle, and don't ask again in this conversation.";
  return [
    `Run \`${luseenCommand(version, ["--yes"])}\` in the project root with your shell, in the background if your tool allows it, and tell the user its progress lines as they come.`,
    "It writes the specs and the agent setup. If it stops at a usage limit, tell the user; running it again continues where it stopped.",
    "When it has finished, call workflow_status again: luseen's other tools appear, and you carry on with the user's first request through the project's AGENTS.md lifecycle, without asking them to repeat it.",
  ].join("\n");
}

/** FR-ONB-019 */
export const EMPTY_FOLDER_MESSAGE = [
  "This folder is empty: there's no code, no documents and no specs yet.",
  'Act as luseen\'s PM and start a new project: call plan_begin with `{ "target": { "kind": "new-project" }, "request": <the user\'s first message> }`, then follow the instructions it returns.',
  "Interview the user with your question tool (AskUserQuestion), propose the brief with brief_propose, and follow each tool's reply until the setup is done.",
].join("\n");

/** FR-ONB-019: the steps after an approved brief, each run by Claude Code and confirmed with workflow_status. */
export const PROJECT_SPECS_ARGS: readonly string[] = ["--yes", "--no-design", "--no-environment"];

export function projectSpecsStep(version: string, planId: string): string {
  return `Run \`${luseenCommand(version, PROJECT_SPECS_ARGS)}\` in the project root with your shell, in the background if your tool allows it, and tell the user its progress. It writes the specs and the agent setup. When it has finished, call plan_resume with planId ${planId}.`;
}

/** FR-ONB-019: a status call only says how to go on; plan_resume moves the setup on. */
export function projectContinueStep(planId: string, done: string): string {
  return `${done} Call plan_resume with planId ${planId} to go on with the setup.`;
}

/** FR-ONB-019: a setup another place is running is left to it. */
export function projectHeldElsewhere(planId: string, place: string): string {
  return `A new project's setup is running in ${place} (planning session ${planId}). Leave it there: don't call plan_resume or plan_propose for it here, and tell the user to finish it in ${place}.`;
}

export function projectRoadmapStep(planId: string, request: string): string {
  return `${request}\n\nPropose it now with plan_propose, planning session ${planId}. luseen saves it without asking the user again, since they approved the brief. Don't ask the user anything in this step.`;
}

export function projectDesignStep(version: string, planId: string): string {
  return `Run \`${luseenCommand(version, ["design", "--yes"])}\` in the project root with your shell, and tell the user its progress. It makes the design system, or none when the project has no screens. When it has finished, call plan_resume with planId ${planId} and \`designDone: true\`.`;
}

/** FR-ONB-020 */
export const PROJECT_DONE_MESSAGE =
  "Show the user this summary. If their first message asked for a change, carry it on through the project's AGENTS.md lifecycle; if it only described the project, offer to start the roadmap's first open task.";

/** FR-ONB-016: the setup state a set-up project reports. */
export const SETUP_READY = "ready";
