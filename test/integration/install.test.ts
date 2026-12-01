/** `luseen install` in-process, where the machine's Node.js version can be given (spec: onboarding). */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { runInstall } from "../../src/cli/install-command.js";
import { exitCodeFor, UsageError } from "../../src/core/errors.js";
import { agentHarness } from "../support/helpers.js";

describe("luseen install checks", () => {
  it("TC-ONB-002: Node.js older than 22.18 exits 2 naming it, before changing anything", async () => {
    const harness = agentHarness();
    const home = harness.environment["HOME"] ?? "";
    const error: unknown = await runInstall({ yes: true }, harness.context, { nodeVersion: "22.17.0" }).catch(
      (caught: unknown) => caught,
    );
    expect(error).toBeInstanceOf(UsageError);
    expect(exitCodeFor(error)).toBe(2);
    expect((error as Error).message).toContain("Node.js 22.18 or newer");
    expect(readdirSync(home)).toEqual([]);
    expect(harness.calls()).toEqual([]);
  });

  it("TC-ONB-001: a supported Node.js goes on to install", async () => {
    const harness = agentHarness();
    await runInstall({ yes: true, json: true }, harness.context, { nodeVersion: "22.18.0" });
    expect(JSON.parse(harness.output.out)).toMatchObject({ status: "installed", mcpServer: "added" });
  });
});

describe("the setup guides", () => {
  it("TC-ONB-030: README.md and SETUP_FLOW.md start their setup with npx luseen install, before the plugin and per-project paths", () => {
    for (const [file, perProject] of [
      ["README.md", "npm install -g luseen"],
      ["SETUP_FLOW.md", "## 3. Path A"],
    ] as const) {
      const text = readFileSync(path.join(process.cwd(), file), "utf8");
      const install = text.indexOf("npx luseen install");
      expect(install, file).toBeGreaterThan(-1);
      expect(text.slice(install), file).toMatch(/open a folder in Claude Code/i);
      expect(install, file).toBeLessThan(text.indexOf("/plugin install"));
      expect(install, file).toBeLessThan(text.indexOf(perProject));
    }
  });
});
