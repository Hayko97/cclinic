/** Values for reading Claude Code sessions and their transcripts (spec: process-pane, roadmap-planning). */

/** An interactive session seen within this long counts as working now. */
export const SESSION_ACTIVITY_MS = 300_000;
/** A tool call's input is shown cut to this length. */
export const TOOL_INPUT_SHORT_CHARS = 80;
/** Each transcript entry's text is cut to this length. */
export const TRANSCRIPT_MAX_TEXT_CHARS = 4_000;
/** At most this much of a transcript is read at once; for a larger one, only its newest part is read. */
export const TRANSCRIPT_MAX_READ_BYTES = 16_777_216;
