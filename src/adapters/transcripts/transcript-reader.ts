/** Reads the lines of Claude Code session transcripts, for the process pane and planning (FR-GUI-120). */
import { open, stat } from "node:fs/promises";
import type { TranscriptLines, TranscriptPosition } from "../../core/canvas.js";
import { TRANSCRIPT_MAX_READ_BYTES } from "../../core/constants/sessions.js";

const START: TranscriptPosition = { offset: 0, fileId: "" };

/**
 * The whole lines from `start` to the end of a file of `size` bytes. Started mid-line, the first line is only part
 * of one and is left out; a last line still being written is left for a later read. `end` is where the next read
 * starts.
 */
async function readWholeLines(
  file: string,
  start: number,
  size: number,
  isMidLine: boolean,
): Promise<{ readonly lines: string[]; readonly end: number }> {
  if (size === start) return { lines: [], end: start };
  const handle = await open(file, "r");
  try {
    const buffer = Buffer.alloc(size - start);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, start);
    const read = buffer.subarray(0, bytesRead);
    const first = isMidLine ? read.indexOf("\n") + 1 : 0;
    const last = read.lastIndexOf("\n");
    if (last < first) return { lines: [], end: start + first };
    const lines = read
      .subarray(first, last)
      .toString("utf8")
      .split("\n")
      .filter((line) => line.trim() !== "");
    return { lines, end: start + last + 1 };
  } finally {
    await handle.close();
  }
}

/**
 * The whole lines added since `from`. A last line still being written is left for the next read,
 * so it's never split, and at most the newest TRANSCRIPT_MAX_READ_BYTES are read at once.
 */
export async function readTranscriptLines(file: string, from: TranscriptPosition = START): Promise<TranscriptLines> {
  const info = await stat(file);
  const fileId = `${info.dev}:${info.ino}`;
  const isRestart = from.fileId !== "" && (fileId !== from.fileId || info.size < from.offset);
  let start = isRestart ? 0 : from.offset;
  const isTruncated = info.size - start > TRANSCRIPT_MAX_READ_BYTES;
  if (isTruncated) start = info.size - TRANSCRIPT_MAX_READ_BYTES;
  // After a jump to the newest part, the first line is only part of one.
  const { lines, end } = await readWholeLines(file, start, info.size, isTruncated);
  return { lines, next: { offset: end, fileId }, isRestart, isTruncated };
}
