# claude-toolkit: validation

Acceptance criteria from the user's point of view.

| ID | Covers | User need | Accepted when |
|---|---|---|---|
| VAL-TOOL-001 | FR-TOOL-001, FR-TOOL-002, FR-TOOL-003, FR-TOOL-004 | Get a full Claude Code toolkit that suits my project, as rich as everything-claude-code, not a generic bundle. | A TypeScript React project gets plugins, an MCP server, skills, agents, commands, rules and hooks for TypeScript and React. A Python API gets the Python ones instead. |
| VAL-TOOL-002 | FR-TOOL-004 | Never end up with a tool that doesn't work because it needs a key I never gave. | Tools that need a key are only mentioned, with what they need, and are never added. |
| VAL-TOOL-003 | FR-TOOL-005, FR-TOOL-006, FR-TOOL-007 | Share the setup with my team, without losing my own settings. | The tools are in the project's own Claude Code files, and my existing hooks, permissions, plugins, servers and commands are unchanged. |
| VAL-TOOL-004 | FR-TOOL-007 | Use everything-claude-code's useful parts, while respecting their licence. | Each ported file names where it came from and keeps its licence notice, and agents use my session's model. |
| VAL-TOOL-005 | FR-TOOL-008 | Nothing luseen picks for me breaks luseen's own workflow or touches my machine-wide settings. | After setup, specs and review docs can still be written, no hook can block anything, and nothing in my home folder changed. |
| VAL-TOOL-006 | FR-TOOL-009 | When I remove a tool, it stays removed. | After I remove a tool luseen added and run setup again, the tool isn't added back. |
| VAL-TOOL-007 | FR-TOOL-010, FR-TOOL-019 | The project gets its skills and tools first, then its specs, then everything else. | The setup steps appear in that order, and if spec writing fails the tools are still there, and I'm told so. |
| VAL-TOOL-008 | FR-TOOL-011, FR-TOOL-012, FR-TOOL-018 | Agree once to what's installed, and be able to say no. | I see one list grouped by kind, with everything recommended already ticked, and can untick items or whole groups, or skip the toolkit, in the terminal and in Claude Code. |
| VAL-TOOL-009 | FR-TOOL-013, FR-TOOL-014 | Preview the toolkit, or add it to a project already set up, without using Claude. | A preview shows what would be installed and writes nothing. The toolkit command works with no Claude login or key. |
| VAL-TOOL-010 | FR-TOOL-015, FR-TOOL-016 | Know what happened, and not lose my setup because of one broken file. | Each tool is reported, by kind, as installed, unchanged, skipped with a reason, or suggested. A broken settings file is left alone with a warning, and the specs are still written. |
| VAL-TOOL-011 | FR-TOOL-017 | Adding tools mustn't make luseen redo its analysis. | Running setup a second time makes no Claude calls and changes no document. |
| VAL-TOOL-012 | FR-TOOL-020 | Read how setup works now. | The setup guide and README show the new order, the tools by kind, and how to skip or add them. |
| VAL-TOOL-013 | FR-TOOL-021, FR-TOOL-022 | Have the option to set up everything-claude-code itself, knowing what it does. | I can tick it, or pass a flag, and before it's installed I'm told about its hooks and overlapping commands and asked to confirm. It's never installed unless I choose it. |
| VAL-TOOL-014 | FR-TOOL-023 | Not get the same tool twice. | With the whole package, the skills, agents and commands it already has aren't added again, and I'm told why. |
| VAL-TOOL-015 | FR-TOOL-024 | Keep luseen's workflow in charge when both are installed. | My agent still follows luseen's lifecycle and writes specs, even with the package's commands and hooks. |
| VAL-TOOL-016 | FR-TOOL-025, FR-TOOL-026 | Get handy slash commands that work with luseen, not around it. | /spec, /roadmap and /review-change start luseen's steps. The other commands follow the lifecycle, and none commits or clashes with a built-in command. |
| VAL-TOOL-017 | FR-TOOL-027 | Get rules that fit my project, not someone else's numbers. | The rules are short, point to my developer guidelines, and don't impose a coverage or file-size number. |
| VAL-TOOL-018 | FR-TOOL-028 | Have my code formatted and checked after each edit, without being blocked. | After an edit, my own formatter runs and type errors are shown, and nothing stops or slows Claude for more than 30 seconds, even when the tool isn't installed. |
| VAL-TOOL-019 | FR-TOOL-029 | Have specialist agents that help only when they're needed. | The agents don't take over every change, and they follow luseen's lifecycle. |
| VAL-TOOL-020 | FR-TOOL-030 | Get best-practice skills for Python, Go and Rust too, not only TypeScript. | A Python, Go or Rust project gets a skill for its language, with layout, errors, tests, checks, dependencies and security. |
| VAL-TOOL-021 | FR-TOOL-031 | Know which skills, agents and commands I have, and when to use each. | AGENTS.md lists them with what each is for. |
| VAL-TOOL-022 | FR-TOOL-032 | Keep what Claude learns in this project, with my agreement. | /learn shows me the skill first, saves it in the project only if I agree, and never in my home folder. |
