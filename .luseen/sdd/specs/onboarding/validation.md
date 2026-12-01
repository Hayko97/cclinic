# onboarding: validation

Acceptance criteria in plain language.

| ID | Covers | User need | Accepted when |
|---|---|---|---|
| VAL-ONB-001 | FR-ONB-001, FR-ONB-002, FR-ONB-003, FR-ONB-007 | I install luseen once and know it worked | `npx luseen install` checks my machine, asks my default model, and ends by telling me what it added and to open a folder in Claude Code |
| VAL-ONB-002 | FR-ONB-002 | A broken machine is caught early | Without Node 22.18, `claude` or a Claude login, the install stops before changing anything and tells me the exact fix |
| VAL-ONB-003 | FR-ONB-004, FR-ONB-005, FR-ONB-008 | Installing doesn't break my Claude Code setup | My own `~/.claude/CLAUDE.md` text and other MCP servers are untouched, and running the install twice changes nothing |
| VAL-ONB-004 | FR-ONB-009 | I can take luseen out again | `luseen uninstall` removes only what the install added, and my projects keep working with their own setup |
| VAL-ONB-005 | FR-ONB-010 | I can check the install | `luseen doctor` tells me whether Claude Code has luseen installed |
| VAL-ONB-006 | FR-ONB-011, FR-ONB-012, FR-ONB-013 | The terminal setup feels like a modern CLI | Setup shows a banner, a step rail with spinners, and questions I answer with the arrow keys; Ctrl+C stops cleanly |
| VAL-ONB-007 | FR-ONB-014 | Scripts and CI still work | Piped or with `--json`, the output is the same plain text or JSON as before |
| VAL-ONB-008 | FR-ONB-015 | The PM's questions are easy to answer in the terminal | Each question is a list I pick from, with a way to type my own answer or a message instead |
| VAL-ONB-009 | FR-ONB-016, FR-ONB-017, FR-ONB-018, FR-ONB-020 | My first prompt in an existing project sets luseen up, with my consent | Claude asks me once, with the cost; after I agree it sets up the project and does what I asked first, without a restart or repeating my prompt |
| VAL-ONB-010 | FR-ONB-019, FR-ONB-020, FR-ONB-021 | In an empty folder, Claude helps me decide what to build | My first prompt starts the PM's interview in Claude Code; when I approve the brief, the project gets its README, specs, first roadmap and design system without another command |
| VAL-ONB-011 | FR-ONB-006 | Claude follows luseen everywhere | In any folder, Claude checks luseen first, and in a set-up project it follows the project's lifecycle |
| VAL-ONB-012 | FR-ONB-022 | The docs show the easy path first | The README and setup guide start with `npx luseen install` |
