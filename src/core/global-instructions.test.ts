import { describe, expect, it } from "vitest";
import { GLOBAL_SECTION_END, GLOBAL_SECTION_MAX_LINES, GLOBAL_SECTION_START } from "./constants/onboarding.js";
import {
  classifyMcpServer,
  mcpServerArgs,
  mergeGlobalSection,
  removeGlobalSection,
  renderGlobalSection,
} from "./global-instructions.js";

const section = renderGlobalSection("1.2.3");

describe("the global section", () => {
  it("TC-ONB-009: is appended after one blank line, replaced in place, or makes a new file", () => {
    const user = "# My rules\n\nBe brief.\n";
    expect(mergeGlobalSection(user, section)).toEqual({ text: `${user}\n${section}\n`, change: "added" });
    expect(mergeGlobalSection("No newline", section)?.text).toBe(`No newline\n\n${section}\n`);
    // QA run 1, DEF-3: a file already ending in a blank line gets no second one.
    expect(mergeGlobalSection("a\n\n", section)?.text).toBe(`a\n\n${section}\n`);
    expect(removeGlobalSection(mergeGlobalSection("a\n\n", section)?.text ?? "")).toBe("a\n");

    const above = "# Above\n\n";
    const below = "\n\n## Below\nkept as is\n";
    const old = `${GLOBAL_SECTION_START}\nold text\n${GLOBAL_SECTION_END}`;
    const merged = mergeGlobalSection(`${above}${old}${below}`, section);
    expect(merged).toEqual({ text: `${above}${section}${below}`, change: "updated" });
    expect(mergeGlobalSection(merged?.text, section)).toEqual({ text: merged?.text, change: "unchanged" });

    expect(mergeGlobalSection(undefined, section)).toEqual({ text: `${section}\n`, change: "added" });
  });

  it("TC-ONB-009: damaged markers leave the file alone", () => {
    expect(mergeGlobalSection(`text\n${GLOBAL_SECTION_START}\nno end\n`, section)).toBeUndefined();
    expect(mergeGlobalSection(`${GLOBAL_SECTION_END}\n${GLOBAL_SECTION_START}\n`, section)).toBeUndefined();
  });

  it("TC-ONB-011: is at most 60 lines, and names the setup states, AGENTS.md, the install and /mcp", () => {
    expect(section.split("\n").length).toBeLessThanOrEqual(GLOBAL_SECTION_MAX_LINES);
    for (const name of ["`workflow_status`", "`ready`", "`existing`", "`empty`", "`npx luseen install`", "`/mcp`"]) {
      expect(section).toContain(name);
    }
    expect(section).toMatch(/own `AGENTS\.md`, it takes precedence/);
    expect(section).toContain("before acting on the first prompt");
    expect(section).toContain("AskUserQuestion");
    expect(section).toContain("`npx -y luseen@1.2.3 --yes`");
    expect(section).toContain("`plan_begin` with the target `new-project`");
    expect(section).toContain("`brief_propose`");
    expect(section).toContain("without asking them to repeat it");
    expect(section.startsWith(GLOBAL_SECTION_START)).toBe(true);
    expect(section.endsWith(GLOBAL_SECTION_END)).toBe(true);
  });

  it("TC-ONB-013: removing it takes the blank line before it, and keeps the rest byte for byte", () => {
    const user = "# My rules\n\nBe brief.\n";
    const installed = mergeGlobalSection(user, section)?.text ?? "";
    expect(removeGlobalSection(installed)).toBe(user);
    const between = `top\n\n${section}\nbottom\n`;
    expect(removeGlobalSection(between)).toBe("top\nbottom\n");
    expect(removeGlobalSection(user)).toBeUndefined();
  });
});

describe("the user-scope MCP server", () => {
  it("TC-ONB-006, TC-ONB-007: luseen's npx server at any version is luseen's; anything else is foreign", () => {
    expect(classifyMcpServer(undefined)).toEqual({ kind: "missing" });
    expect(classifyMcpServer({ command: "npx", args: mcpServerArgs("0.0.1") })).toEqual({
      kind: "luseen",
      version: "0.0.1",
    });
    expect(classifyMcpServer({ command: "node", args: ["my-server.js"] })).toEqual({
      kind: "foreign",
      command: "node my-server.js",
    });
    expect(classifyMcpServer({ command: "npx", args: ["-y", "luseen@1.0.0", "mcp", "--extra"] }).kind).toBe("foreign");
  });
});
