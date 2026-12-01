import { PassThrough } from "node:stream";
import { describe, expect, it } from "vitest";
import { drawnRail, isRailWanted } from "./rail.js";
import { createReporter } from "./reporter.js";

function drawn() {
  const stderr = new PassThrough();
  let err = "";
  stderr.on("data", (data: Buffer) => (err += data.toString()));
  let out = "";
  let clock = 0;
  const base = createReporter({
    quiet: false,
    debug: false,
    color: "never",
    environment: {},
    stdout: { write: (text: string) => (out += text) },
    stderr: { write: () => true },
  });
  const rail = drawnRail(base, "9.9.9", {
    stderr,
    stdout: { write: (text: string) => (out += text) },
    isColored: false,
    now: () => clock,
  });
  return {
    rail,
    err: () => err,
    out: () => out,
    tick: (ms: number) => {
      clock += ms;
    },
  };
}

describe("the rail", () => {
  it("TC-ONB-038: is wanted only on a terminal, without --json or --quiet", () => {
    expect(isRailWanted({}, { isTTY: true, write: () => true })).toBe(true);
    expect(isRailWanted({}, { isTTY: false, write: () => true })).toBe(false);
    expect(isRailWanted({ json: true }, { isTTY: true, write: () => true })).toBe(false);
    expect(isRailWanted({ quiet: true }, { isTTY: true, write: () => true })).toBe(false);
  });

  it("TC-ONB-038: shows the intro, a spinner with the step's progress and seconds, its result, then the outro", async () => {
    const test = drawn();
    test.rail.start("Install");
    const value = await test.rail.step(
      "Adding the server",
      () => {
        test.rail.reporter.info("Running claude mcp add...");
        test.rail.reporter.warn("Careful");
        test.rail.reporter.result("the result");
        test.tick(3000);
        return Promise.resolve(2);
      },
      (count) => `Added ${count} things`,
    );
    test.rail.done("Model: Sonnet");
    test.rail.end("Next: open Claude Code");
    expect(value).toBe(2);
    const err = test.err();
    expect(err).toContain("┌  luseen 9.9.9 · Install");
    expect(err).toMatch(/◒ {2}Adding the server \[0s\]/);
    expect(err).toMatch(/◇ {2}Added 2 things \[3s\]/);
    // A warning waits for the step to end, so it doesn't break the spinner's line.
    expect(err.indexOf("Careful")).toBeGreaterThan(err.indexOf("Added 2 things"));
    expect(err).toContain("◇  Model: Sonnet");
    expect(err).toContain("└  Next: open Claude Code");
    expect(test.out()).toBe("the result\n");
  });

  it("TC-ONB-038: a failed step ends with an error line, and its error goes on", async () => {
    const test = drawn();
    await expect(test.rail.step("Writing", () => Promise.reject(new Error("disk full")))).rejects.toThrow("disk full");
    expect(test.err()).toMatch(/▲ {2}Writing \[0s\]/);
  });

  it("TC-ONB-038: a step inside a running step draws no second spinner, and its notices wait for the outer step", async () => {
    const { rail, err } = drawn();
    await rail.step(
      "Planning the first roadmap",
      async () => {
        await rail.step("The PM is thinking", async () => {
          rail.reporter.notice("The PM's reply");
          return Promise.resolve();
        });
        expect(err()).not.toContain("The PM's reply");
      },
      () => "Roadmap saved",
    );
    const text = err();
    expect(text).not.toContain("The PM is thinking [");
    expect(text.indexOf("Roadmap saved")).toBeLessThan(text.indexOf("The PM's reply"));
  });
});
