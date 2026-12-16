/** QA run 3: edge cases of reading whole transcript lines (FR-GUI-120). */
import { appendFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { readTranscriptLines } from "../../src/adapters/transcripts/transcript-reader.js";
import { makeTempFolder } from "../support/helpers.js";

const line = (text: string) => `${JSON.stringify({ type: "assistant", message: { content: text } })}\n`;
const transcript = (name: string) => path.join(makeTempFolder(), name);

describe("QA run 3: transcript whole-line reading", () => {
  it("FR-GUI-120: an empty file gives no lines and stays at offset 0", async () => {
    const file = transcript("empty.jsonl");
    writeFileSync(file, "");
    const read = await readTranscriptLines(file);
    expect(read).toMatchObject({ lines: [], next: { offset: 0 }, isRestart: false, isTruncated: false });
  });

  it("FR-GUI-120: a file with no newline at all gives no lines until the line ends, then gives it once", async () => {
    const file = transcript("partial.jsonl");
    writeFileSync(file, line("only").trimEnd());
    const first = await readTranscriptLines(file);
    expect(first.lines).toEqual([]);
    expect(first.next.offset).toBe(0);
    appendFileSync(file, "\n");
    const second = await readTranscriptLines(file, first.next);
    expect(second.lines).toEqual([line("only").trim()]);
    const third = await readTranscriptLines(file, second.next);
    expect(third.lines).toEqual([]);
    expect(third.next.offset).toBe(second.next.offset);
  });

  it("FR-GUI-120: reading again with no new bytes gives no lines and keeps the offset", async () => {
    const file = transcript("same.jsonl");
    writeFileSync(file, line("a") + line("b"));
    const first = await readTranscriptLines(file);
    expect(first.lines).toHaveLength(2);
    const again = await readTranscriptLines(file, first.next);
    expect(again).toMatchObject({ lines: [], next: first.next, isRestart: false, isTruncated: false });
  });

  it("FR-GUI-120: blank lines are skipped without moving past unread bytes", async () => {
    const file = transcript("blank.jsonl");
    writeFileSync(file, `${line("a")}\n  \n${line("b")}`);
    const read = await readTranscriptLines(file);
    expect(read.lines).toEqual([line("a").trim(), line("b").trim()]);
    expect(read.next.offset).toBe(Buffer.byteLength(`${line("a")}\n  \n${line("b")}`));
  });

  it("FR-GUI-120: multibyte text across reads is never split", async () => {
    const file = transcript("utf8.jsonl");
    const text = line("héllo — 日本語 🙂");
    const bytes = Buffer.from(text);
    writeFileSync(file, bytes.subarray(0, 20));
    const first = await readTranscriptLines(file);
    expect(first.lines).toEqual([]);
    appendFileSync(file, bytes.subarray(20));
    const second = await readTranscriptLines(file, first.next);
    expect(second.lines).toEqual([text.trim()]);
  });
});
