/** How luseen's instructions and skills ask the user their choices (specs: agent-instructions, agent-skills). */
import { ASK_USER_QUESTION_TOOL } from "./constants/workflow.js";

/** FR-INSTR-043, FR-SKILL-038: what a question card holds, worded once for AGENTS.md and the skills. */
export const CARD_FORMAT = `Ask every question that has options as a question card, with your tool's question tool, such as \`${ASK_USER_QUESTION_TOOL}\`: a short header, the question, and 2 to 4 options that each say what happens next. If you recommend one, put it first and mark it. Put what the user is deciding just before the card, in your text`;

/** FR-SKILL-039: how a skill step names a choice that, with the luseen MCP tools, luseen's own card asks. */
export const TOOL_CARD = `(with the luseen MCP tools, \`workflow_advance\`'s card, shown unchanged)`;

/** FR-SKILL-038: the skills' section on asking the user. */
export const ASK_WITH_CARDS = `## Asking the user

${CARD_FORMAT}. With the luseen MCP tools, the spec options, the implementation approval and the commit are asked only by \`workflow_advance\`: show its card unchanged, and don't ask them with a card of your own. Without a question tool, list the options in your text.`;
