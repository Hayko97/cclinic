import { describe, expect, it } from "vitest";
import { agentTools, type AgentRole } from "../../core/automation.js";
import { AGENT_DENIED_TOOLS, READ_ONLY_TOOLS } from "../../core/constants/agents.js";
import { buildAgentArgs, claudeTranscriptPath } from "./agent-process.js";
import { findResult, permissionDenials } from "./claude-cli.js";

const between = (args: readonly string[], from: string, to: string): readonly string[] =>
  args.slice(args.indexOf(from) + 1, args.indexOf(to));

describe("agent process arguments", () => {
  it("TC-PLAN-007: the PM can only read, can't ask for permission, and keeps no session", () => {
    const args = buildAgentArgs({
      model: "haiku",
      effort: "low",
      jsonSchema: { type: "object" },
      tools: READ_ONLY_TOOLS,
      allowedTools: READ_ONLY_TOOLS,
      deniedTools: AGENT_DENIED_TOOLS,
    });
    expect(args[0]).toBe("-p");
    expect(between(args, "--tools", "--allowedTools")).toEqual(["Read", "Glob", "Grep"]);
    expect(between(args, "--allowedTools", "--disallowedTools")).toEqual(["Read", "Glob", "Grep"]);
    const denied = between(args, "--disallowedTools", "--permission-mode");
    expect(denied).toContain("Read(**/.env)");
    expect(denied).toContain("Bash(git *)");
    for (const flag of ["--safe-mode", "--no-session-persistence"]) expect(args).toContain(flag);
    expect(args[args.indexOf("--permission-mode") + 1]).toBe("dontAsk");
    expect(args[args.indexOf("--json-schema") + 1]).toBe('{"type":"object"}');
    expect(args).not.toContain("--max-budget-usd");
    for (const tool of ["Bash", "Write", "Edit"])
      expect(between(args, "--tools", "--allowedTools")).not.toContain(tool);
  });

  it("TC-PLAN-007: with a planning server, no safe mode, which would turn the server off, and no settings are loaded", () => {
    const mcpConfig = { mcpServers: { luseen: { command: "node", args: ["luseen", "mcp", "--plan", "plan-1"] } } };
    const args = buildAgentArgs({
      model: "haiku",
      effort: "low",
      tools: READ_ONLY_TOOLS,
      allowedTools: READ_ONLY_TOOLS,
      deniedTools: AGENT_DENIED_TOOLS,
      mcpConfig,
    });
    expect(args).not.toContain("--safe-mode");
    expect(args[args.indexOf("--setting-sources") + 1]).toBe("");
    expect(args[args.indexOf("--mcp-config") + 1]).toBe(JSON.stringify(mcpConfig));
    expect(args).toContain("--strict-mcp-config");
  });

  it("TC-AUTO-021: with a session ID, the session is kept under that ID", () => {
    const args = buildAgentArgs({
      model: "haiku",
      effort: "low",
      tools: READ_ONLY_TOOLS,
      allowedTools: READ_ONLY_TOOLS,
      deniedTools: AGENT_DENIED_TOOLS,
      sessionId: "7c1e0000-0000-4000-8000-00000000a90f",
    });
    expect(args).not.toContain("--no-session-persistence");
    expect(args[args.indexOf("--session-id") + 1]).toBe("7c1e0000-0000-4000-8000-00000000a90f");
    // FR-AUTO-016: no dollar limit; the plan's own usage limits stop the work (FR-AUTO-025).
    expect(args).not.toContain("--max-budget-usd");
  });

  it("TC-AUTO-022: developer, QA and reviewer run any command but can't change Git or read secrets; the PM only reads", () => {
    const argsFor = (role: AgentRole) => buildAgentArgs({ model: "haiku", effort: "low", ...agentTools(role) });
    const changingGit = ["commit", "push", "reset", "checkout", "switch", "merge", "rebase", "stash"];
    const moreChangingGit = ["worktree", "clean", "tag", "remote", "config", "pull", "fetch", "update-ref"];
    const historyGit = ["cherry-pick", "revert", "am", "symbolic-ref", "filter-branch", "reflog", "submodule"];
    // QA run 4, DEF-4.
    const settingsGit = ["bisect", "init", "sparse-checkout", "lfs", "maintenance", "fast-import"];
    for (const role of ["developer", "devops", "qa", "reviewer", "pm", "diagnosis"] as const) {
      const args = argsFor(role);
      const denied = between(args, "--disallowedTools", "--permission-mode");
      for (const command of [...changingGit, ...moreChangingGit, ...historyGit, ...settingsGit]) {
        expect(denied, `${role} git ${command}`).toContain(`Bash(git ${command} *)`);
      }
      expect(denied, "git global options, such as -C, -P and --git-dir").toContain("Bash(git -*)");
      // QA run 4, DEF-3: other .env files and secret files, by shell and by Read.
      expect(denied).toEqual(
        expect.arrayContaining([
          "Bash(* .env.dev)",
          "Bash(*/.env.prod *)",
          "Bash(* id_rsa *)",
          "Bash(*.pem)",
          "Bash(*.key>*)",
          "Bash(*.ssh/*)",
          "Read(**/id_rsa)",
          "Read(**/*.pem)",
          "Read(~/.ssh/**)",
        ]),
      );
      expect(denied).toEqual(
        expect.arrayContaining(["Bash(sudo *)", "Bash(* .env)", "Bash(* .env *)", "Read(**/.env)"]),
      );
      expect(
        denied.some((rule) => rule.includes(".env.example")),
        "templates",
      ).toBe(false);
      // FR-AUTO-017 (2026-11-23): listing branches is read-only; deleting, renaming or moving one isn't.
      expect(denied).toEqual(
        expect.arrayContaining(["Bash(git branch * *)", "Bash(git branch --u*)", "Bash(git branch --se*)"]),
      );
      expect(denied).not.toContain("Bash(git branch *)");
      for (const readOnly of ["status", "diff", "log", "show"]) {
        expect(
          denied.some((rule) => rule.startsWith(`Bash(git ${readOnly}`)),
          readOnly,
        ).toBe(false);
      }
      expect(denied).not.toContain("Bash(git *)");
    }
    for (const role of ["developer", "qa", "reviewer"] as const) {
      const allowed = between(argsFor(role), "--allowedTools", "--disallowedTools");
      expect(allowed).toContain("Bash");
      expect(allowed.filter((rule) => rule.startsWith("Bash("))).toEqual([]);
      expect(allowed.filter((rule) => /^(Write|Edit)/.test(rule))).toEqual(["Write(./**)", "Edit(./**)"]);
    }
    for (const role of ["pm", "diagnosis"] as const) {
      const args = argsFor(role);
      expect(between(args, "--tools", "--allowedTools")).toEqual(["Read", "Glob", "Grep"]);
      expect(between(args, "--allowedTools", "--disallowedTools")).toEqual(["Read", "Glob", "Grep"]);
    }
  });

  it("TC-AUTO-028: the tool calls Claude Code denied are read from the result, and unreadable entries left out", () => {
    const result = findResult([
      {
        type: "result",
        permission_denials: [
          { tool_name: "Bash", tool_use_id: "a", tool_input: { command: "cat x; npm test" } },
          { tool_name: "Write", tool_use_id: "b", tool_input: { file_path: "/etc/hosts", content: "x" } },
          { tool_name: "WebFetch", tool_use_id: "c" },
          { tool_use_id: "d" },
        ],
      },
    ]);
    expect(result === undefined ? [] : permissionDenials(result)).toEqual([
      "Bash: cat x; npm test",
      "Write: /etc/hosts",
      "WebFetch",
    ]);
    const none = findResult([{ type: "result", permission_denials: "nonsense" }]);
    expect(none === undefined ? undefined : permissionDenials(none)).toEqual([]);
  });

  it("TC-AUTO-057: the transcript is in Claude Code's config folder, and an empty CLAUDE_CONFIG_DIR counts as unset", () => {
    const id = "7c1e0000-0000-4000-8000-00000000a90f";
    const folder = process.cwd().replace(/[^a-zA-Z0-9]/g, "-");
    expect(claudeTranscriptPath({ CLAUDE_CONFIG_DIR: "/cfg" }, ".", id)).toBe(`/cfg/projects/${folder}/${id}.jsonl`);
    expect(claudeTranscriptPath({ CLAUDE_CONFIG_DIR: "", HOME: "/home/me" }, ".", id)).toBe(
      `/home/me/.claude/projects/${folder}/${id}.jsonl`,
    );
  });
});
