/** Reading transcripts: the newest part of a large one, and lines still being written (FR-GUI-120). */
import { appendFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { readTranscriptLines } from "../../src/adapters/transcripts/transcript-reader.js";
import { TRANSCRIPT_MAX_READ_BYTES } from "../../src/core/constants/sessions.js";
import { makeTempFolder } from "../support/helpers.js";

const line = (text: string) => `${JSON.stringify({ type: "assistant", message: { content: text } })}\n`;

describe("transcript reader", () => {
  it("FR-GUI-120: a transcript larger than the read limit is read from its newest whole line, and says so", async () => {
    const file = path.join(makeTempFolder(), "big.jsonl");
    const filler = line("x".repeat(1_000));
    writeFileSync(file, filler.repeat(Math.ceil(TRANSCRIPT_MAX_READ_BYTES / filler.length) + 10));
    appendFileSync(file, line("newest"));
    const read = await readTranscriptLines(file);
    expect(read.isTruncated).toBe(true);
    expect(read.lines.at(-1)).toBe(line("newest").trim());
    // The first line read is whole: the cut part before it was dropped.
    expect(() => {
      for (const text of read.lines) JSON.parse(text);
    }).not.toThrow();
    expect(read.lines.join("\n").length).toBeLessThanOrEqual(TRANSCRIPT_MAX_READ_BYTES);
  });

  it("FR-GUI-120: a line still being written is left for the next read, and nothing is read twice", async () => {
    const file = path.join(makeTempFolder(), "live.jsonl");
    writeFileSync(file, `${line("one")}{"type":"assistant","mess`);
    const first = await readTranscriptLines(file);
    expect(first.lines).toEqual([line("one").trim()]);
    appendFileSync(file, `age":{"content":"two"}}\n`);
    const second = await readTranscriptLines(file, first.next);
    expect(second.lines).toEqual([line("two").trim()]);
    expect(second.isRestart).toBe(false);
    writeFileSync(file, line("short"));
    const third = await readTranscriptLines(file, second.next);
    expect(third).toMatchObject({ isRestart: true, lines: [line("short").trim()] });
  });
});
