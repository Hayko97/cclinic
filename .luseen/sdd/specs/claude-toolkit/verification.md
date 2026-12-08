# claude-toolkit: verification

Test cases for automation testers. Start each automated test's name with its `TC` ID.

## Test setup

- Test runner: Vitest. Unit tests beside the code (`src/core/toolkit.test.ts`), integration tests in `test/integration/toolkit.test.ts`, CLI tests in `test/e2e/toolkit.test.ts` against the built `bin/luseen.js`.
- Each test uses a fresh temporary target folder, and `HOME` points to a separate temporary folder.
- E2E tests replace Claude with the fake executable `test/fixtures/fake-claude/claude`. Its existing failure switch makes spec generation fail.
- Fixture projects:
  - `ts-react`: `package.json` with `react` and `typescript`, plus `tsconfig.json`
  - `ts-e2e`: `package.json` with `typescript`, `@playwright/test` and `@clickhouse/client`
  - `py-api`: `pyproject.toml` with `fastapi` and `[tool.ruff]`
  - `go-cli`: `go.mod`
  - `rust`: `Cargo.toml`
  - `none`: only `README.md`
  - `prettier`: the `ts-react` files plus `.prettierrc` and a `node_modules/.bin/prettier` stub that records its arguments
- Expected recommendations, from the Catalogue table in `spec.md`:
  - **`ts-react` (30 items):**
    - plugins: `typescript-lsp`, `security-guidance`, `frontend-design`
    - MCP: `context7`
    - skills: `security-review`, `coding-standards`, `frontend-patterns`
    - agents: `architect`, `security-reviewer`, `doc-updater`, `build-error-resolver`, `refactor-cleaner`
    - commands: `/spec`, `/roadmap`, `/review-change`, `/tdd`, `/verify`, `/test-coverage`, `/update-docs`, `/learn`, `/security-scan`, `/build-fix`, `/refactor-clean`
    - rules: `security`, `testing`, `git-workflow`, `coding-style`, `agents`
    - hooks: `typecheck-tsc`, `debug-log-warning`
    - suggested: `github`
  - **`none` (20 items):**
    - plugins: `security-guidance`
    - MCP: `context7`
    - skills: `security-review`
    - agents: `architect`, `security-reviewer`, `doc-updater`
    - commands: the 9 `always` commands
    - rules: the 5 rules
    - suggested: `github`
- Interactive cases drive a pseudo-terminal (node-pty) and send arrow keys, Space, `a` and Enter.
- MCP cases start `luseen mcp` over stdio with the MCP SDK client.
- Cases that need Claude Code itself are `manual`.

## Test cases

| ID | Covers | Level | Given | When | Then |
|---|---|---|---|---|---|
| TC-TOOL-001 | FR-TOOL-001, FR-TOOL-002 | unit | The toolkit catalogue | It's listed | It holds exactly the rows of the spec's Catalogue table (50 entries), each with an ID, kind, purpose, source, signals and needs-secret flag. Exactly `github`, `supabase`, `vercel` and `clickhouse` need a secret. Every ported file names an upstream path and a 40-character commit. Every skill, agent, command and rule has a file. |
| TC-TOOL-002 | FR-TOOL-003 | unit | The `ts-react`, `py-api`, `go-cli`, `rust`, `none` and `ts-e2e` fixtures | The stack is detected | The signals are {javascript, typescript, react, ui}, {python, server, ruff}, {go}, {rust}, {} and {javascript, typescript, playwright, clickhouse} |
| TC-TOOL-003 | FR-TOOL-003 | unit | A `package.json` under `node_modules/x/` that has `react`, and a root `package.json` without it | The stack is detected | `react` and `ui` aren't signals, because discovery skips `node_modules` |
| TC-TOOL-004 | FR-TOOL-003 | unit | A monorepo with `apps/web/package.json` (`next`) and `apps/api/package.json` (`fastify`), plus `wrangler.toml`, `vercel.json` and `supabase/config.toml` | The stack is detected | The signals include `react`, `ui`, `node-server`, `server`, `cloudflare`, `vercel` and `supabase` |
| TC-TOOL-005 | FR-TOOL-004 | unit | The `ts-react` signals | The recommendation is computed | It's exactly the 30 `ts-react` items of the test setup. `github` is suggested, and `everything-claude-code` isn't recommended. |
| TC-TOOL-006 | FR-TOOL-004 | unit | The `none` signals, then the `ts-e2e` signals, then the TC-TOOL-004 signals | The recommendation is computed | `none` gives exactly its 20 items. `ts-e2e` also has `e2e-runner`, `/e2e` and `clickhouse-io`, with `clickhouse` suggested. TC-TOOL-004 also has `cloudflare-docs`, with `supabase` and `vercel` suggested. |
| TC-TOOL-007 | FR-TOOL-005 | integration | A target whose `.claude/settings.json` has luseen's hook, a `permissions.deny` and `enabledPlugins: {"other@m": true}` | The `ts-react` toolkit is installed | `enabledPlugins` has `other@m` and the 3 plugins as `<id>@claude-plugins-official: true`. `extraKnownMarketplaces` has `claude-plugins-official`. `permissions` and luseen's session-link hook are deep-equal to before. |
| TC-TOOL-008 | FR-TOOL-005 | integration | A target with no `.claude` folder | The `none` toolkit is installed | `.claude/settings.json` is created with `enabledPlugins` and `extraKnownMarketplaces`, and with no `hooks` key, because `none` has no hooks |
| TC-TOOL-009 | FR-TOOL-006 | integration | A target with no `.mcp.json`, then one with a `context7` server set to another URL, and a `luseen` server | The toolkit is installed | First, `.mcp.json` is created with `context7`. Second, both servers are byte-identical to before, and `context7` is reported `skipped` (a same-named item exists). |
| TC-TOOL-010 | FR-TOOL-007 | integration | A fresh target | The `ts-react` toolkit is installed | Each skill is in `.agents/skills/<id>/SKILL.md` and `.claude/skills/<id>/SKILL.md`, with identical content. Each agent is in `.claude/agents/<id>.md` with its `tools` line and no `model` line. Each command is in `.claude/commands/<name>.md`, and each rule in `.claude/rules/<id>.md`. Every file has `generated-by: luseen` and a hash, and is under 500 lines. Every ported file has the source link and the MIT notice. |
| TC-TOOL-011 | FR-TOOL-007 | integration | A `.claude/skills/security-review/SKILL.md` and a `.claude/commands/verify.md` without luseen's mark | The toolkit is installed, without and with `--force` | Both files are byte-identical both times and are reported `skipped` |
| TC-TOOL-012 | FR-TOOL-008 | integration | A fresh target with the TC-TOOL-004 stack | The toolkit is installed | Every added hook's command is `npx luseen hook <id>`. No hook is on `PreToolUse`, `Stop`, `SessionStart` or `SessionEnd`. The `HOME` folder is unchanged (same file list and contents). |
| TC-TOOL-013 | FR-TOOL-008 | unit | The catalogue | Its IDs are checked | No entry is `planner`, `code-reviewer`, `tdd-guide`, `/plan`, `/code-review`, `/orchestrate`, `/checkpoint`, `commit-commands` or `code-review` |
| TC-TOOL-014 | FR-TOOL-009 | integration | The toolkit was installed. Then the user set `frontend-design@claude-plugins-official` to `false`, deleted `context7` from `.mcp.json`, deleted `.claude/commands/learn.md` and removed the `debug-log-warning` hook. | The toolkit is installed again | None of the 4 comes back. Each is reported `skipped` (removed by the user), and `.luseen/toolkit.json` still lists them. |
| TC-TOOL-015 | FR-TOOL-009 | integration | The user had enabled `typescript-lsp@claude-plugins-official` before luseen ran | The toolkit is installed | It's reported `unchanged` and isn't in `.luseen/toolkit.json` |
| TC-TOOL-016 | FR-TOOL-010 | e2e | The `ts-react` fixture and the fake claude | `luseen --yes --json` is run | The step order in the output is: skills, toolkit, specs, instructions, MCP and hook. The skill and toolkit files have modification times earlier than `.luseen/sdd/README.md`, and AGENTS.md's workflow section is written after the specs. |
| TC-TOOL-017 | FR-TOOL-011 | e2e | The `ts-react` fixture in a pseudo-terminal | `luseen` is run. The user unchecks `frontend-design` with Space, moves to the Hooks group and presses `a`, then presses Enter and confirms. | The checklist shows the stack, then 7 groups in the order plugins, MCP servers, skills, agents, commands, rules, hooks, holding the 30 items, all checked. Then `everything-claude-code` unchecked, then `github` without a box. After setup, `frontend-design` and both hooks aren't installed and are reported `skipped` (unchecked). |
| TC-TOOL-018 | FR-TOOL-011 | e2e | The `ts-react` fixture | `luseen --yes` is run | No checklist is shown, all 30 items are installed, and `everything-claude-code` isn't in `enabledPlugins` |
| TC-TOOL-019 | FR-TOOL-012 | e2e | The `ts-react` fixture | `luseen --yes --no-toolkit`, then `luseen --yes --no-skills` in a fresh copy | First: luseen's 10 skills exist, and no toolkit item is installed (no `context7`, catalogue plugin, toolkit skill, agent, command, rule or hook). Second: neither luseen's skills nor the toolkit are installed. |
| TC-TOOL-020 | FR-TOOL-013 | e2e | The `ts-react` fixture | `luseen --dry-run --json` is run | The JSON has `toolkit.stack`, `toolkit.recommended` (the 30 items, each with ID and kind), `toolkit.suggested` (`github`) and `toolkit.optional` (`everything-claude-code`). The target's file list is unchanged. |
| TC-TOOL-021 | FR-TOOL-014 | e2e | No `claude` on the `PATH` and no `ANTHROPIC_API_KEY`; the `py-api` fixture | `luseen toolkit <path> --yes --json` is run | Exit 0. `pyright-lsp`, `python-patterns`, `/build-fix` and `format-ruff` are installed, and every entry has an ID, kind and status. |
| TC-TOOL-022 | FR-TOOL-014 | e2e | The `py-api` fixture with no terminal | `luseen toolkit <path>` is run without `--yes` | Exit 2, the message says to use `--yes`, and nothing is written |
| TC-TOOL-023 | FR-TOOL-014 | e2e | The `py-api` fixture | `luseen toolkit <path> --dry-run` is run | Nothing is written, `.luseen/toolkit.json` included, and the recommendation is printed by kind |
| TC-TOOL-024 | FR-TOOL-015 | integration | A target where the toolkit was installed once | It's installed a second time with `--json` | Every recommended entry is `unchanged`, the secret-needing entries are `suggested` with what they need, and the text result shows a count for each kind |
| TC-TOOL-025 | FR-TOOL-016 | e2e | The `ts-react` fixture whose `.claude/settings.json` is `{ not json` | `luseen --yes` is run | Exit 0. The file is byte-identical, a warning names it, the plugins and hooks are reported `skipped`, the other kinds are installed, and `.luseen/sdd` is written. |
| TC-TOOL-026 | FR-TOOL-017 | e2e | The `ts-react` fixture and the fake claude | `luseen --yes` is run twice | The second run makes no Claude calls (the fake claude's call log is unchanged), and no file under `.luseen/sdd` changes |
| TC-TOOL-027 | FR-TOOL-018 | e2e | A folder with 3 source files and a `package.json` with `react`, and no `.luseen/sdd` | Start `luseen mcp` and call `workflow_status` | The `ask-user` card says how many toolkit items will be added, with the answers "Set it up", "Set it up without the toolkit" and "Not now" |
| TC-TOOL-028 | FR-TOOL-018 | manual | `npx luseen install` done; a React project with no luseen | Open Claude Code there, type a prompt, and choose "Set it up without the toolkit" | Setup runs with `--no-toolkit`. luseen's skills exist, and no toolkit item was added. |
| TC-TOOL-029 | FR-TOOL-019 | e2e | The `ts-react` fixture, with the fake claude set to fail spec generation | `luseen --yes` is run | Exit 5. The toolkit files exist, and the error output says the toolkit stays installed and names `.luseen/toolkit.json`. |
| TC-TOOL-030 | FR-TOOL-020 | manual | The updated `SETUP_FLOW.md` and `README.md` | They're read | Section 9.2's flow and table show toolkit, then specs, then the rest. The catalogue by kind, `luseen toolkit`, `--no-toolkit` and `--with-ecc` are described. |
| TC-TOOL-031 | FR-TOOL-002, FR-TOOL-005 | manual | A project set up with the toolkit | Open it in Claude Code and run `/plugin`, `/agents` and `/` | Claude Code offers to install the enabled plugins, and after installing them the LSP gives diagnostics. The agents and commands are listed. |
| TC-TOOL-032 | FR-TOOL-012 | e2e | The `ts-react` fixture | `luseen --yes --no-toolkit --with-ecc`, then `luseen --yes --no-skills --with-ecc` | Both exit 2 with a usage error, and nothing is written |
| TC-TOOL-033 | FR-TOOL-021, FR-TOOL-022 | e2e | The `ts-react` fixture | `luseen toolkit <path> --yes --with-ecc --json` | Exit 0. The warning names the session hooks, `~/.claude/sessions`, the `.md` hook and the overlapping commands. `enabledPlugins` has `everything-claude-code@everything-claude-code: true`, and `extraKnownMarketplaces.everything-claude-code.source` is `github`, `WorldFlowAI/everything-claude-code`, with `ref` equal to the catalogue's pinned commit. |
| TC-TOOL-034 | FR-TOOL-022 | e2e | The `ts-react` fixture in a pseudo-terminal | `luseen toolkit <path>`, check `everything-claude-code` with Space, press Enter, then press Enter at the warning's confirmation | The confirmation defaults to no, so the package isn't installed and is reported `skipped` (unchecked), while the recommended items are installed |
| TC-TOOL-035 | FR-TOOL-023 | integration | A fresh `ts-react` target | The toolkit is installed with the package | The 3 toolkit skills, the 5 agents and the commands /tdd, /verify, /test-coverage, /update-docs, /learn, /build-fix and /refactor-clean aren't written, and each is reported `skipped` (provided by everything-claude-code). The 3 plugins, `context7`, the 5 rules, the 2 hooks, /spec, /roadmap, /review-change and /security-scan are installed. |
| TC-TOOL-036 | FR-TOOL-024 | e2e | The `ts-react` fixture | `luseen --yes --with-ecc`, then `luseen --yes` in a fresh copy | With the package, AGENTS.md's luseen section has the precedence paragraph naming `/plan`, `/code-review`, `/orchestrate`, `/checkpoint`, `planner`, `code-reviewer` and `tdd-guide`, and the `.md` sentence. Without it, the section has no such paragraph. |
| TC-TOOL-037 | FR-TOOL-021 | integration | `.claude/settings.json` already enables `everything-claude-code@everything-claude-code` from `affaan-m/everything-claude-code` | The toolkit is installed with `--with-ecc` | The existing marketplace entry is byte-identical, no fork entry is added, and the package is reported `unchanged` |
| TC-TOOL-038 | FR-TOOL-021, FR-TOOL-024 | manual | A project set up with `--with-ecc` | Open it in Claude Code, install the plugin when asked, then ask for a small change | The plugin's commands and agents are listed. The agent follows luseen's lifecycle and writes the spec change, even if a hook says not to write `.md` files. |
| TC-TOOL-039 | FR-TOOL-025 | unit | Each catalogue command file | It's read | Each has a `description` in its frontmatter. /spec names create-spec and refine-spec, /roadmap names product-engineer, and /review-change names review-code. /tdd, /build-fix, /refactor-clean, /test-coverage and /e2e each say to follow AGENTS.md's lifecycle. No command file contains `git commit`, `git stash` or `git push`. |
| TC-TOOL-040 | FR-TOOL-026 | unit | The catalogue and its list of built-in names | Names are compared | No skill, agent or command name equals a built-in Claude Code command name, or one of luseen's 10 skills or 3 agents |
| TC-TOOL-041 | FR-TOOL-027 | unit | Each catalogue rule file | It's read | It's under 60 lines, contains `developer-guidelines.md`, says the guidelines win, and contains no percentage and no "max" line or file count |
| TC-TOOL-042 | FR-TOOL-028 | integration | The `prettier` fixture with the toolkit installed | `luseen hook format-prettier` gets the PostToolUse input for an edit of `src/a.ts`, then of `README.md` | For `src/a.ts`, the stub records `--write src/a.ts` and the exit code is 0. For `README.md`, the stub isn't called and the exit code is 0. |
| TC-TOOL-043 | FR-TOOL-028 | integration | The `ts-react` fixture with no `node_modules` | `luseen hook typecheck-tsc` and `luseen hook format-prettier` get an edit of `src/a.ts` | Both exit 0 and print nothing |
| TC-TOOL-044 | FR-TOOL-028 | integration | A `typecheck-tsc` run whose `tsc` stub reports an error in `src/a.ts` and another in `src/b.ts`, then a stub that sleeps 60 seconds | The hook gets an edit of `src/a.ts` | Only the `src/a.ts` error goes to stderr, with exit 0. With the slow stub, the hook ends within 31 seconds with exit 0. |
| TC-TOOL-045 | FR-TOOL-028 | integration | `.claude/settings.json` with a user `PostToolUse` hook | The `ts-react` toolkit is installed | The user's hook is deep-equal to before, and the 2 toolkit hooks are added with matcher `Edit|Write|MultiEdit` |
| TC-TOOL-046 | FR-TOOL-029 | unit | Each ported agent file | It's read | None contains "MUST BE USED" or "PROACTIVELY". Each says AGENTS.md's lifecycle comes first. `architect`'s tools are exactly `Read, Grep, Glob`. |
| TC-TOOL-047 | FR-TOOL-030 | unit | The `python-patterns`, `go-patterns` and `rust-patterns` skills | They're read | Each has sections for layout, error handling, testing, typing or static checks, dependencies and security, each with at least one code example, in under 500 lines |
| TC-TOOL-048 | FR-TOOL-031 | e2e | The `ts-react` fixture | `luseen --yes` is run, then `luseen --yes --no-toolkit` in a fresh copy | With the toolkit, AGENTS.md's luseen section has a table listing the installed skills, agents and commands, each with a purpose and when to use it. Without the toolkit, there's no such table. |
| TC-TOOL-049 | FR-TOOL-032 | unit | The `/learn` command file | It's read | It says to show the skill first and ask to save it, to write `.claude/skills/learned-<name>/SKILL.md`, and it contains no `~/.claude` path |
| TC-TOOL-050 | FR-TOOL-025, FR-TOOL-032 | manual | A project set up with the toolkit, in Claude Code | Run `/spec add a logout button`, then solve a small error and run `/learn` | /spec starts luseen's spec step. /learn shows a skill, asks before saving, and saves it under the project's `.claude/skills/`. |
