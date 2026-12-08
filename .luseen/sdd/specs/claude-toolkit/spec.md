# claude-toolkit

## Goal

When luseen sets up a project, first give Claude Code a full toolkit for that project, as rich as the everything-claude-code plugin: skills, agents, slash commands, rules, hooks, plugins and MCP servers. Items are picked for the project's stack, adapted so they work with luseen's lifecycle instead of competing with it, and agreed once by the user on one checklist. The user can also choose to install the everything-claude-code plugin itself. Then luseen writes the SDD specs, then sets up the rest (workflow sections, the luseen MCP entry and hook, the local environment and the design system).

## Setup order

```
scan → estimate → toolkit checklist + confirm → 1. toolkit → 2. SDD specs (Claude) → 3. the rest
                                                 │                                   │
                                                 ├ luseen skills + agents             ├ AGENTS.md / CLAUDE.md sections
                                                 ├ skills, agents, commands, rules    ├ luseen MCP entry + session hook
                                                 ├ hooks, plugins, MCP servers        ├ local environment (optional)
                                                 └ or: everything-claude-code (opt-in) └ design system (optional)
```

## How everything-claude-code maps to luseen's toolkit

everything-claude-code (`github.com/WorldFlowAI/everything-claude-code`, a fork of `affaan-m/everything-claude-code`, MIT) is a Claude Code plugin with 9 agents, 11 skills, 15 commands, 8 rules, a `hooks.json` and a list of MCP servers. It installs the same set into every project. luseen's toolkit has a counterpart for each useful part, picked for the stack.

| everything-claude-code | luseen's toolkit |
|---|---|
| 11 skills | 5 ported (security-review, coding-standards, frontend-patterns, backend-patterns, clickhouse-io), plus 3 new language skills (python-patterns, go-patterns, rust-patterns). tdd-workflow and verification-loop are covered by implement-spec and test-spec. eval-harness and project-guidelines-example are covered by specs and developer-guidelines.md. continuous-learning becomes `/learn`. strategic-compact is left out. |
| 9 agents | 6 ported and adapted (architect, security-reviewer, build-error-resolver, refactor-cleaner, doc-updater, e2e-runner). planner, code-reviewer and tdd-guide are covered by luseen's pm, review-code and implement-spec. |
| 15 commands | 12 commands: /tdd, /verify, /build-fix, /e2e, /refactor-clean, /test-coverage, /update-docs, /learn, /security-scan, /spec, /roadmap and /review-change. /plan and /code-review become /roadmap and /review-change, which run luseen's steps. /orchestrate is covered by `luseen auto`. /checkpoint is left out because it commits. /eval is left out. /setup-pm is covered by stack detection, and /update-codemaps by architecture.md. |
| 8 rules (copied to `~/.claude/rules`) | 5 project rules in `.claude/rules/` (security, testing, git-workflow, coding-style, agents), pointing to the project's developer-guidelines.md |
| hooks.json | Non-blocking project hooks run through `npx luseen hook <name>`: a formatter after edits (Prettier, Ruff, gofmt or rustfmt), a TypeScript check, and a console.log warning. No session hooks write to `~`, and no hook blocks `.md` files. |
| mcp-servers.json | context7 and cloudflare-docs (no key) are installed. github, supabase, vercel and clickhouse are suggested, matched to the stack. |
| plugins/README.md | The official plugins: 4 language servers, security-guidance and frontend-design |

## Catalogue

Signals come from FR-TOOL-003. Source "ECC" means ported from everything-claude-code. "luseen" means written by luseen.

| Kind | ID | Recommended when | Source |
|---|---|---|---|
| plugin | `typescript-lsp` | typescript | claude-plugins-official |
| plugin | `pyright-lsp` | python | claude-plugins-official |
| plugin | `gopls-lsp` | go | claude-plugins-official |
| plugin | `rust-analyzer-lsp` | rust | claude-plugins-official |
| plugin | `security-guidance` | always | claude-plugins-official |
| plugin | `frontend-design` | ui | claude-plugins-official |
| mcp | `context7` | always | ECC `mcp-configs` |
| mcp | `cloudflare-docs` | cloudflare | ECC `mcp-configs` |
| mcp (needs a secret) | `github` | always, suggested only | ECC `mcp-configs` |
| mcp (needs a secret) | `supabase` | supabase, suggested only | ECC `mcp-configs` |
| mcp (needs a secret) | `vercel` | vercel, suggested only | ECC `mcp-configs` |
| mcp (needs a secret) | `clickhouse` | clickhouse, suggested only | ECC `mcp-configs` |
| skill | `security-review` | always | ECC |
| skill | `coding-standards` | typescript or javascript | ECC |
| skill | `frontend-patterns` | react | ECC |
| skill | `backend-patterns` | node-server | ECC |
| skill | `clickhouse-io` | clickhouse | ECC |
| skill | `python-patterns` | python | luseen |
| skill | `go-patterns` | go | luseen |
| skill | `rust-patterns` | rust | luseen |
| agent | `architect` | always | ECC |
| agent | `security-reviewer` | always | ECC |
| agent | `doc-updater` | always | ECC |
| agent | `build-error-resolver` | any language signal | ECC |
| agent | `refactor-cleaner` | typescript or javascript | ECC |
| agent | `e2e-runner` | playwright | ECC |
| command | `/spec` | always | luseen (runs create-spec or refine-spec) |
| command | `/roadmap` | always | luseen (runs product-engineer, in place of ECC /plan) |
| command | `/review-change` | always | luseen (runs review-code, in place of ECC /code-review) |
| command | `/tdd` | always | ECC |
| command | `/verify` | always | ECC |
| command | `/test-coverage` | always | ECC |
| command | `/update-docs` | always | ECC |
| command | `/learn` | always | ECC |
| command | `/security-scan` | always | luseen (runs the security-reviewer agent) |
| command | `/build-fix` | any language signal | ECC |
| command | `/refactor-clean` | typescript or javascript | ECC |
| command | `/e2e` | playwright | ECC |
| rule | `security` | always | luseen, from ECC rules |
| rule | `testing` | always | luseen, from ECC rules |
| rule | `git-workflow` | always | luseen, from ECC rules |
| rule | `coding-style` | always | luseen, from ECC rules |
| rule | `agents` | always | luseen, from ECC rules |
| hook | `format-prettier` | prettier | luseen, from ECC hooks |
| hook | `format-ruff` | ruff | luseen |
| hook | `format-gofmt` | go | luseen |
| hook | `format-rustfmt` | rust | luseen |
| hook | `typecheck-tsc` | typescript | luseen, from ECC hooks |
| hook | `debug-log-warning` | typescript or javascript | luseen, from ECC hooks |
| package | `everything-claude-code` | never recommended (FR-TOOL-021) | ECC |

## Requirements

| ID | Requirement | Status | Evidence |
|---|---|---|---|
| FR-TOOL-001 | luseen must ship a toolkit catalogue in its source (`src/core/constants/toolkit.ts`), with the files of its skills, agents, commands and rules. Each entry must have an ID, a kind (`plugin`, `mcp`, `skill`, `agent`, `command`, `rule`, `hook` or `package`), a one-line purpose, its source (with the upstream path and commit for ported files), the stack signals that make it recommended (`always`, or one or more signals, any of which matches), and whether it needs a secret such as an API key. | docs-only | `user request 2026-12-06` |
| FR-TOOL-002 | The first catalogue must hold exactly the entries of the Catalogue table above, with those kinds, IDs, signals and sources. | docs-only | `user request 2026-12-06`, everything-claude-code `plugins/README.md`, `mcp-configs/mcp-servers.json`, `skills/`, `agents/`, `commands/`, `rules/`, `hooks/hooks.json` |
| FR-TOOL-003 | luseen must detect the project's stack without Claude or the network, from manifest and config files only, reading only files that file discovery keeps, and combining the signals of every file it reads. The signals are: `javascript` (a `package.json`); `typescript` (a `tsconfig.json` or a `typescript` dependency); `python` (`pyproject.toml` or `requirements.txt`); `go` (`go.mod`); `rust` (`Cargo.toml`); `react` (`react` or `next`); `ui` (`react`, `next`, `vue`, `svelte`, `@angular/core` or `solid-js`); `node-server` (`express`, `fastify`, `koa`, `@nestjs/core`, `hono` or `next`); `server` (`node-server`, or `django`, `flask` or `fastapi`); `playwright` (`@playwright/test`); `clickhouse` (`@clickhouse/client` or `clickhouse-connect`); `supabase` (`@supabase/supabase-js` or `supabase/config.toml`); `vercel` (`vercel.json`); `cloudflare` (`wrangler.toml` or `wrangler.json`); `prettier` (a `prettier` dependency or a `.prettierrc*` file); and `ruff` (a `ruff.toml`, or `[tool.ruff]` in `pyproject.toml`). "Any language signal" means one of `javascript`, `typescript`, `python`, `go` or `rust`. Dependencies include dev dependencies. | docs-only | `user request 2026-12-06` |
| FR-TOOL-004 | The recommended toolkit must be every catalogue entry, except the package, whose signals match the detected stack, or whose signal is `always`, and that needs no secret. An entry that needs a secret must never be recommended or installed. When its signals match, it must only be listed as a suggestion with what it needs. | docs-only | `user request 2026-12-06`, everything-claude-code `mcp-configs/mcp-servers.json` (placeholder keys) |
| FR-TOOL-005 | A plugin must be installed at project scope only, by adding `"<id>@claude-plugins-official": true` to `enabledPlugins` in `<target>/.claude/settings.json`, and the `claude-plugins-official` entry to `extraKnownMarketplaces` when it's missing. Every other key and value in the file, including hooks and permissions, must stay exactly as it was. | docs-only | `user request 2026-12-06` |
| FR-TOOL-006 | An MCP server must be installed by adding its entry under `mcpServers` in `<target>/.mcp.json`, creating the file if it's missing. An existing server with the same name must never be changed. | docs-only | `user request 2026-12-06` |
| FR-TOOL-007 | A skill must be installed to `<target>/.agents/skills/<id>/SKILL.md` and `<target>/.claude/skills/<id>/SKILL.md`; an agent to `<target>/.claude/agents/<id>.md`; a command to `<target>/.claude/commands/<name>.md`; and a rule to `<target>/.claude/rules/<id>.md`. All must use the same ownership mark, hash and edit protection as luseen's own skills (agent-skills FR-SKILL-005, FR-SKILL-010 to FR-SKILL-013), and skills must follow FR-SKILL-002. Each ported file must name its source path and commit in everything-claude-code and keep its MIT licence notice, and must be under 500 lines. A ported agent must keep its `tools` but drop the `model` field, so it runs on the session's model. | docs-only | `user request 2026-12-06`, `.luseen/sdd/specs/agent-skills/spec.md` |
| FR-TOOL-008 | Apart from the `everything-claude-code` package (FR-TOOL-021), luseen must never install a third-party hook, a hook that can block a tool call or end the session, or a hook that writes outside the target folder. It must never write any file outside the target folder, such as `~/.claude/settings.json` or `~/.claude/rules`. The catalogue must never hold an entry that repeats a step of luseen's lifecycle on its own terms: ECC's planner, code-reviewer and tdd-guide agents, its /plan, /code-review, /orchestrate and /checkpoint commands, and the `commit-commands` and `code-review` official plugins. | docs-only | `user request 2026-12-06`, everything-claude-code `hooks/hooks.json` |
| FR-TOOL-009 | luseen must record what it installed in `<target>/.luseen/toolkit.json`: each entry's ID, kind and catalogue version. On a later run it must not add an entry again that it installed before and that the user has since removed or disabled, such as a plugin set to `false`, an MCP server or hook deleted, or a skill, agent, command or rule file deleted. | docs-only | `user request 2026-12-06` |
| FR-TOOL-010 | In `luseen` (generation), once the user confirms, setup must run in this order: (1) install luseen's skill files and agents, then the chosen toolkit; (2) generate and write the SDD specs with Claude; (3) write the AGENTS.md and CLAUDE.md sections, the luseen MCP entry and the session hook, then offer the local environment and the design system as now. | docs-only | `user request 2026-12-06`, `src/cli/generate-command.ts:558-625` |
| FR-TOOL-011 | In an interactive terminal without `--yes`, before the existing "Continue?" confirmation, luseen must show the detected stack and one checklist grouped by kind (plugins, MCP servers, skills, agents, commands, rules, hooks), with every recommended item checked, then the `everything-claude-code` package unchecked, then the suggestions that need a secret, without checkboxes. Space must check or uncheck the item under the cursor, `a` must check or uncheck a whole group, and Enter must accept. With `--yes`, the recommended toolkit must be installed without asking, and the package only with `--with-ecc`. | docs-only | `user request 2026-12-06` |
| FR-TOOL-012 | `luseen --no-toolkit` must skip the toolkit and still install luseen's own skills. `--no-skills` must also skip the toolkit. `--with-ecc` together with `--no-toolkit` or `--no-skills` must exit 2 with a usage error. | docs-only | `user request 2026-12-06`, `src/cli/main.ts:131` |
| FR-TOOL-013 | `luseen --dry-run` must install nothing, and must report the detected stack, the recommended toolkit by kind and the suggestions. With `--json`, these must be in a `toolkit` object holding `stack`, `recommended`, `suggested` and `optional` arrays, where each item has its ID and kind, and `optional` lists `everything-claude-code`. | docs-only | `user request 2026-12-06` |
| FR-TOOL-014 | `luseen toolkit [path]` must detect the stack and install the toolkit without calling Claude and without needing the `claude` executable or an API key. It must accept `--dry-run`, `--json`, `--yes` and `--with-ecc`, and must ask with the checklist of FR-TOOL-011 in an interactive terminal without `--yes`. Without a terminal and without `--yes`, it must exit 2 and say to use `--yes`. | docs-only | `user request 2026-12-06` |
| FR-TOOL-015 | The result must report each toolkit entry as `installed`, `unchanged`, `skipped` (with a reason, such as unchecked, removed by the user, a same-named item already exists, or provided by everything-claude-code) or `suggested` (with what it needs), grouped by kind with a count for each kind. `--json` must output each entry with its ID, kind and status. | docs-only | `user request 2026-12-06` |
| FR-TOOL-016 | A toolkit failure, such as a `.claude/settings.json` or `.mcp.json` that isn't valid JSON, must leave that file untouched, produce a warning naming the file, and must not stop the SDD specs from being generated. | docs-only | `user request 2026-12-06` |
| FR-TOOL-017 | Installing the toolkit must not change generated documents or invalidate the analysis cache. File discovery must skip `.mcp.json` and `.luseen/toolkit.json`, as it skips `.claude` and `.agents` (agent-skills FR-SKILL-015), so a second `luseen --yes` run makes no Claude calls. | docs-only | `user request 2026-12-06`, `.luseen/sdd/specs/agent-skills/spec.md` FR-SKILL-015, FR-SKILL-016 |
| FR-TOOL-018 | In Claude Code's first-prompt setup (onboarding FR-ONB-016), the `existing` card must also say how many toolkit items will be added, and must offer three answers: "Set it up" (setup with the recommended toolkit, `--yes`), "Set it up without the toolkit" (`--yes --no-toolkit`) and "Not now". The package isn't offered on this card. | docs-only | `user request 2026-12-06`, `.luseen/sdd/specs/onboarding/spec.md` FR-ONB-016 |
| FR-TOOL-019 | When the generation step fails after the toolkit was installed (such as exit 5), the toolkit must stay installed, and the error output must say so and name `.luseen/toolkit.json`. | docs-only | `user request 2026-12-06` |
| FR-TOOL-020 | `SETUP_FLOW.md` (section 9.2's flow and table) and `README.md` must show the new order (toolkit, then specs, then the rest), list the catalogue by kind, and describe `luseen toolkit`, `--no-toolkit` and `--with-ecc`. | docs-only | `user request 2026-12-06` |
| FR-TOOL-021 | The `everything-claude-code` package must be installed only when the user checks it, or passes `--with-ecc`. It must be installed at project scope, by adding `"everything-claude-code@everything-claude-code": true` to `enabledPlugins` and an `everything-claude-code` entry to `extraKnownMarketplaces` with source `github`, repo `WorldFlowAI/everything-claude-code` and `ref` set to the commit luseen's catalogue pins. | docs-only | `user request 2026-12-06`, everything-claude-code `.claude-plugin/marketplace.json`, `README.md` (Option 1) |
| FR-TOOL-022 | Before the package is installed, luseen must show a warning. It must say that the package adds hooks that run at session start and end and write to `~/.claude/sessions` and `~/.claude/skills/learned`, a hook meant to block writing `.md` files other than README, CLAUDE, AGENTS and CONTRIBUTING, and commands (`/plan`, `/code-review`, `/orchestrate`, `/checkpoint`) that overlap luseen's lifecycle. In an interactive terminal it must then ask to confirm, default no. With `--with-ecc --yes`, it must print the warning and continue. | docs-only | `user request 2026-12-06`, everything-claude-code `hooks/hooks.json`, `scripts/hooks/session-start.js`, `scripts/hooks/session-end.js` |
| FR-TOOL-023 | When the package is installed, the toolkit entries it already provides must not also be installed, and must be reported `skipped` (provided by everything-claude-code). These are the 5 ported skills, the 6 ported agents, and the commands with the same name as one of its commands (/tdd, /verify, /build-fix, /e2e, /refactor-clean, /test-coverage, /update-docs and /learn). Plugins, MCP servers, rules, hooks and luseen's own commands (/spec, /roadmap, /review-change and /security-scan) must still be installed as recommended. | docs-only | `user request 2026-12-06` |
| FR-TOOL-024 | When the package is installed, luseen's AGENTS.md section must say that luseen's lifecycle takes precedence over everything-claude-code's `/plan`, `/code-review`, `/orchestrate` and `/checkpoint` commands and its `planner`, `code-reviewer` and `tdd-guide` agents, and that specs and review docs are written even if a hook says not to write `.md` files. | docs-only | `user request 2026-12-06`, `.luseen/sdd/specs/agent-instructions/spec.md` |
| FR-TOOL-025 | Each toolkit command must be a Markdown prompt file with a `description` in its frontmatter. /spec, /roadmap and /review-change must tell the agent to run luseen's create-spec or refine-spec, product-engineer or review-code skill, and must do nothing else. A ported command that changes code (/tdd, /build-fix, /refactor-clean, /test-coverage, /e2e) must tell the agent to follow AGENTS.md's lifecycle for the change, including the spec step and the approvals. No command may commit, stash or push. | docs-only | `user request 2026-12-06`, everything-claude-code `commands/` |
| FR-TOOL-026 | No toolkit command, skill or agent may have the same name as a built-in Claude Code command, or as one of luseen's own skills or agents. The catalogue test must check this against a list of built-in names kept in the catalogue. | docs-only | `user request 2026-12-06` |
| FR-TOOL-027 | Each toolkit rule must be under 60 lines. It must point to `<docs>/developer-guidelines.md` for project-specific rules, and say that the developer guidelines win where they differ. No rule may set a number the project didn't choose, such as a coverage percentage or a maximum file length. | docs-only | `user request 2026-12-06`, everything-claude-code `rules/testing.md` (80% coverage), `rules/coding-style.md` |
| FR-TOOL-028 | Each toolkit hook must be a `PostToolUse` entry in `<target>/.claude/settings.json` with matcher `Edit|Write|MultiEdit` and command `npx luseen hook <id>`, added beside existing hooks without changing them. `luseen hook <id>` must read the hook input from stdin, act only on files that match its kind (such as `.ts`, `.tsx`, `.js` or `.jsx` for Prettier and the TypeScript check, `.py` for Ruff, `.go` for gofmt, `.rs` for rustfmt), run only the project's own installed tool (such as `node_modules/.bin/prettier`), print findings to stderr, and always exit 0, within 30 seconds. When the tool isn't installed, it must do nothing and print nothing. | docs-only | `user request 2026-12-06`, everything-claude-code `hooks/hooks.json` |
| FR-TOOL-029 | The ported agents must keep their specialist instructions, but must lose the wording that makes them run on every change ("MUST BE USED", "Use PROACTIVELY"). Each must say that luseen's AGENTS.md lifecycle comes first. The architect agent must stay read-only (`Read`, `Grep`, `Glob`). | docs-only | `user request 2026-12-06`, everything-claude-code `agents/` |
| FR-TOOL-030 | The luseen-written language skills `python-patterns`, `go-patterns` and `rust-patterns` must each cover, for that language: project layout, error handling, testing with the language's usual runner, typing or static checks, dependency management, and common security pitfalls, each with short examples, in under 500 lines. | docs-only | `user request 2026-12-06`, everything-claude-code `CONTRIBUTING.md` (language-specific skills wanted) |
| FR-TOOL-031 | When any toolkit item is installed, luseen's AGENTS.md section must list the installed skills, agents and commands by name, with a one-line purpose and when to use each one, like everything-claude-code's `rules/agents.md` table. | docs-only | `user request 2026-12-06`, everything-claude-code `rules/agents.md`, `.luseen/sdd/specs/agent-instructions/spec.md` |
| FR-TOOL-032 | The `/learn` command must save what it learns as a project skill in `<target>/.claude/skills/learned-<name>/SKILL.md`, after showing the skill to the user and asking to save it. It must never write to `~/.claude`. | docs-only | `user request 2026-12-06`, everything-claude-code `commands/learn.md`, `skills/continuous-learning/config.json` |

## Edge cases

- No manifest file at all: the stack is empty, and only `always` entries are recommended.
- A monorepo with several `package.json` files: signals from every kept manifest are combined.
- `.claude/settings.json` already has `enabledPlugins`, or hooks of the user's own: they stay, and luseen's are added.
- The user already enabled a catalogue plugin themselves: it's reported `unchanged`, and isn't recorded as installed by luseen.
- `.mcp.json` already has a `context7` server with other settings: it's left alone and reported `skipped`.
- A `.claude/commands/verify.md` of the user's own already exists: it's left alone and reported `skipped`.
- The user unchecked everything: only luseen's own skills are installed, and the run continues.
- `--dry-run` together with `luseen toolkit`: nothing is written, not even `.luseen/toolkit.json`.
- The user removed a plugin, hook or command luseen added earlier: a re-run doesn't add it back (FR-TOOL-009).
- A hook runs while the formatter isn't installed yet, such as before `npm install`: it does nothing and stays quiet (FR-TOOL-028).
- Toolkit items were installed earlier, and the user now picks the package: the files stay, and they're reported `unchanged` (luseen doesn't remove files).
- The user already enabled `everything-claude-code` from upstream `affaan-m`: luseen doesn't add the fork's marketplace, and reports the package `unchanged`.

## Non-goals

- Installing anything at user scope, or running `claude plugin install`. Teammates get the toolkit through the project's files.
- Asking for, storing or writing API keys. Servers that need them are only suggested.
- Fixing or disabling everything-claude-code's own hooks. The user is warned (FR-TOOL-022).
- Toolkit commands and rules for agents other than Claude Code. Skills still go to `.agents/skills` too.
- A GUI checklist for the toolkit in the setup form. Recorded as an open question.
- Uninstalling the toolkit with a command. Users remove entries from the files themselves.
- Choosing toolkit items with Claude. The catalogue and detection are fixed rules.
