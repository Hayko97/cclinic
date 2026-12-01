/** QA for task #78: a step started inside a running step draws no second spinner (onboarding FR-ONB-011). */
import { PassThrough } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { drawnRail } from "./rail.js";
import { createReporter } from "./reporter.js";

function drawn() {
  const stderr = new PassThrough();
  let err = "";
  stderr.on("data", (data: Buffer) => (err += data.toString()));
  let clock = 0;
  const base = createReporter({
    quiet: false,
    debug: false,
    color: "never",
    environment: {},
    stdout: { write: () => true },
    stderr: { write: () => true },
  });
  const rail = drawnRail(base, "9.9.9", {
    stderr,
    stdout: { write: () => true },
    isColored: false,
    now: () => clock,
  });
  return {
    rail,
    err: () => err,
    advance: (ms: number) => {
      clock += ms;
      vi.advanceTimersByTime(ms);
    },
  };
}

/** The spinner lines drawn so far, after each carriage return. */
const frames = (text: string): string[] => text.split("\r").filter((line) => /^\u001b\[2K[◒◐◓◑]/.test(line));

describe("QA #78: nested rail steps", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("QA-078-1: the outer spinner names the inner step while it runs, keeps the outer clock, and restores the outer name", async () => {
    const { rail, err, advance } = drawn();
    let releaseInner = (): void => undefined;
    let releaseOuter = (): void => undefined;
    const outer = rail.step(
      "Planning the first roadmap",
      async () => {
        rail.reporter.info("Reading the specs...");
        advance(2000);
        const inner = rail.step(
          "The PM is thinking",
          () =>
            new Promise<void>((resolve) => {
              releaseInner = resolve;
            }),
          () => "inner result that must not be drawn",
        );
        advance(1000);
        const duringInner = frames(err()).at(-1) ?? "";
        expect(duringInner).toContain("The PM is thinking [3s]");
        releaseInner();
        await inner;
        await new Promise<void>((resolve) => {
          releaseOuter = resolve;
          advance(1000);
          releaseOuter();
        });
        expect(frames(err()).at(-1)).toContain("Reading the specs [4s]");
      },
      () => "Roadmap saved",
    );
    await outer;
    const text = err();
    // One bar before one step only: the inner step opens no rail entry of its own.
    expect(text.split("│\n").length - 1).toBe(1);
    expect(text).not.toContain("inner result that must not be drawn");
    expect(text).toMatch(/◇ {2}Roadmap saved \[4s\]\n/);
    // No second spinner line: every frame is the outer step's.
    expect(text.match(/\n/g)?.length).toBe(2);
  });

  it("QA-078-2: a failing inner step restores the outer name, draws no error line, and the outer step goes on", async () => {
    const { rail, err, advance } = drawn();
    const value = await rail.step("Outer", async () => {
      await expect(rail.step("Inner", () => Promise.reject(new Error("boom")))).rejects.toThrow("boom");
      advance(200);
      return 7;
    });
    expect(value).toBe(7);
    const text = err();
    expect(text).not.toMatch(/▲ {2}Inner/);
    expect(frames(text).at(-1)).toContain("Outer");
    expect(text).toMatch(/◇ {2}Outer \[0s\]\n/);
  });

  it("QA-078-3: warnings and errors from an inner step wait for the outer step to end", async () => {
    const { rail, err } = drawn();
    await rail.step(
      "Outer",
      async () => {
        await rail.step("Inner", () => {
          rail.reporter.warn("careful inside");
          rail.reporter.error("bad inside");
          return Promise.resolve();
        });
        expect(err()).not.toContain("careful inside");
        expect(err()).not.toContain("bad inside");
      },
      () => "Outer done",
    );
    const text = err();
    expect(text.indexOf("Outer done")).toBeGreaterThan(-1);
    expect(text.indexOf("careful inside")).toBeGreaterThan(text.indexOf("Outer done"));
    expect(text.indexOf("bad inside")).toBeGreaterThan(text.indexOf("Outer done"));
  });

  it("QA-078-4: after a nested run, a later top-level step draws its own spinner and entry", async () => {
    const { rail, err } = drawn();
    await rail.step("First", () => rail.step("Nested", () => Promise.resolve()));
    await rail.step("Second", () => Promise.resolve());
    const text = err();
    expect(text.split("│\n").length - 1).toBe(2);
    expect(text).toMatch(/◇ {2}First \[0s\]\n/);
    expect(text).toMatch(/◇ {2}Second \[0s\]\n/);
  });
});
