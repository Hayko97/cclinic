# project-update: verification

## Test setup

- Test runner: Vitest. Unit tests beside the code (`src/core/project-update.test.ts`), integration tests in `test/integration/update.test.ts`, and CLI tests in `test/e2e/update.test.ts` against the built `bin/luseen.js`.
- Each test uses a fresh temporary target folder, and `HOME` and `CLAUDE_CONFIG_DIR` point to separate temporary folders.
- **Set-up fixture `ts-set-up`:** a `ts-react` project (claude-toolkit's fixtures) on which `luseen --yes` ran with the fake Claude. It has `.luseen/sdd` with a spec `widgets` whose `spec.md` cites `src/widgets.ts`, and a spec `auth` that cites `src/auth.ts`.
- **Fake registry:** a local HTTP server that answers `/luseen/latest` with `{"version": "<v>"}`, or with a 500 or a hang when a test asks for it. Tests point to it with `npm_config_registry`.
- **Fake npm:** a `test/fixtures/fake-npm/npm` placed first on `PATH`. It records its arguments, and exits 0 or 1 (with the last line `EACCES: permission denied`) when a test asks for it. **Fake npx:** the same, recording its arguments.
- **Fake Claude:** `test/fixtures/fake-claude/claude`. In refine mode it returns a given spec's files, adding one `code-only` requirement. Its failure switch makes a call fail, and its "bad ids" switch renumbers an ID.
- Interactive cases drive a pseudo-terminal (node-pty), sending arrow keys, Space, `a` and Enter.
- MCP cases start `luseen mcp` over stdio with the MCP SDK client.
- Cases that need Claude Code itself are `manual`.

## Test cases

| ID | Covers | Level | Given | When | Then |
|---|---|---|---|---|---|
| TC-UPD-001 | FR-UPD-001 | e2e | A folder with code and no `.luseen/sdd` | `luseen update --yes` runs | It exits 2 with "This project isn't set up. Run: luseen", and the folder's file list and hashes are unchanged. |
| TC-UPD-002 | FR-UPD-002, FR-UPD-004 | e2e | `ts-set-up`, registry at a higher version, `AGENTS.md` section from an older version, and `src/widgets.ts` changed | `luseen update` runs in a pty | Before any file changes, the checklist shows "luseen <current> → <latest>", "Skills and setup" listing `AGENTS.md`, and "Specs (1 to refine, about $…)" with `widgets`, all ticked. Fake Claude and fake npm weren't called yet. |
| TC-UPD-003 | FR-UPD-003 | e2e | `ts-set-up` right after setup, registry at the running version | `luseen update` runs | It prints "luseen and this project are up to date.", exits 0, fake Claude and npm were never called, and no file in the target changed. |
| TC-UPD-004 | FR-UPD-004 | e2e | The plan of TC-UPD-002 | The user presses `a` on the Specs group, then Enter | `widgets` isn't refined (its files are unchanged, and fake Claude wasn't called). The other groups ran. |
| TC-UPD-005 | FR-UPD-004 | e2e | The plan of TC-UPD-002 | `luseen update --json` runs without `--yes` | It exits 2, and no file changed. |
| TC-UPD-006 | FR-UPD-004 | e2e | The plan of TC-UPD-002 | The user unticks every item, or answers no | It exits 0, and no file changed. |
| TC-UPD-007 | FR-UPD-005 | integration | The registry answers 500, or hangs past the limit | The plan is made | There's no self-update group, the output says "Couldn't check for a newer luseen", and steps 2 and 3 are still planned. |
| TC-UPD-008 | FR-UPD-005 | unit | `npm_config_registry` unset, then set to the fake registry | The version URL is built | It's `https://registry.npmjs.org/luseen/latest`, then `<fake>/luseen/latest`. |
| TC-UPD-009 | FR-UPD-006 | unit | Running `0.2.0`, with latest values `0.2.0`, `0.1.9`, `0.10.0` and `0.2.0-beta.1` | The self-update is planned | It's offered only for `0.10.0`. |
| TC-UPD-010 | FR-UPD-007 | e2e | Running as a global npm install, the registry at a higher version, and `--yes` | The update runs | Fake npm got `install -g luseen@<latest>`. Then fake npx got `-y luseen@<latest> update <path> --no-self-update --yes` plus the accepted items, and its exit code and output are the command's. |
| TC-UPD-011 | FR-UPD-007 | e2e | Running from `npx` (no global install), the registry at a higher version, and `--yes` | The update runs | Fake npm wasn't called with `install`. Fake npx got the handoff command. |
| TC-UPD-012 | FR-UPD-008 | e2e | Fake npm exits 1 with `EACCES: permission denied`, and `--yes` | The update runs | The output warns with "EACCES: permission denied" and "Run: npm install -g luseen@<latest>". Steps 2 and 3 ran with the running version, and the exit code is 0. |
| TC-UPD-013 | FR-UPD-008 | e2e | Fake npm succeeds, but the fake npx handoff exits 127 | The update runs | The running version does steps 2 and 3, and the result warns that the new version didn't start. |
| TC-UPD-014 | FR-UPD-009 | integration | `ts-set-up` with one luseen skill current, one from an older version, one edited by hand, and a skill `mine` the user wrote | Step 2 runs | Only the older one is rewritten. The edited one is kept and reported as edited, the current one and `mine` keep their bytes and modification times. |
| TC-UPD-015 | FR-UPD-009, FR-UPD-023 | integration | The state of TC-UPD-014 | Step 2 runs with `--force` | The edited luseen skill is replaced too, and `mine` is unchanged. |
| TC-UPD-016 | FR-UPD-010 | integration | `AGENTS.md` and `CLAUDE.md` with user text before and after an older luseen section | Step 2 runs | The sections match the running version's, and the text outside the markers is byte for byte the same. |
| TC-UPD-017 | FR-UPD-011 | integration | `.mcp.json` with another server and a stale `luseen` entry, and `.claude/settings.json` with the user's hooks and permissions | Step 2 runs | The `luseen` entry and the session-link hook match FR-MCP-004 and FR-MCP-044, and the other server, hooks and permissions are unchanged. |
| TC-UPD-018 | FR-UPD-011 | integration | A `luseen` entry in `.mcp.json` that the user changed to a custom command | Step 2 runs | The entry is unchanged, and the result reports it as kept. |
| TC-UPD-019 | FR-UPD-012 | integration | Installed for Claude Code: the user-scope server runs `npx -y luseen@0.1.5 mcp`, and an older global section | Step 2 runs with version `0.2.0` | The user-scope server runs `npx -y luseen@0.2.0 mcp`, the global section is `0.2.0`'s, and the rest of `CLAUDE.md` is unchanged. |
| TC-UPD-020 | FR-UPD-012 | integration | Not installed for Claude Code | Step 2 runs | No user-scope server or global section is added, and the result says "Run: npx luseen install". |
| TC-UPD-021 | FR-UPD-013 | integration | A `py-api` project set up with its toolkit, to which `package.json` with `react` and `typescript` was added | The plan is made | The skills group offers the React and TypeScript entries (`frontend-design`, `typescript-lsp`, `frontend-patterns`, `typecheck-tsc`) and nothing already installed. |
| TC-UPD-022 | FR-UPD-013 | integration | `toolkit.json` records that the user removed `context7`, and the stack still recommends it | The plan is made | `context7` isn't offered. |
| TC-UPD-023 | FR-UPD-013 | integration | An installed toolkit rule whose catalogue content changed, one unchanged since luseen wrote it and one edited by the user | Step 2 runs | The unchanged one is rewritten with the new content, and the edited one is kept and reported. |
| TC-UPD-024 | FR-UPD-013 | integration | A set-up project with no `.luseen/toolkit.json` | The plan is made | The full recommended toolkit for its stack is offered, all ticked. |
| TC-UPD-025 | FR-UPD-014 | e2e | `.claude/skills` isn't writable, and `src/widgets.ts` changed | `luseen update --yes` runs | Step 2 reports the failure, step 3 still refines `widgets`, and step 2 ran before the first Claude call (by the order in which fake Claude and the files were written). |
| TC-UPD-026 | FR-UPD-015 | unit | A baseline with `a.ts` and `b.ts`, files on disk `a.ts` (changed), `c.ts` (new), and no `b.ts` | Changes are computed | changed is `a.ts`, added is `c.ts`, and removed is `b.ts`. |
| TC-UPD-027 | FR-UPD-015 | integration | Both `update.json` and `manifest.json` have `analysedFiles`, with different hashes for `src/auth.ts` | Changes are computed | `update.json`'s hashes are used. With `update.json` deleted, `manifest.json`'s are. |
| TC-UPD-028 | FR-UPD-015 | integration | `src/widgets.ts` is added to `.luseenignore` | Changes are computed | It counts as removed, and `widgets` is affected. |
| TC-UPD-029 | FR-UPD-016 | unit | `src/widgets.ts` changed, `src/new.ts` added, and no spec cites `src/new.ts` | Affected specs are computed | Only `widgets` is affected, and `src/new.ts` is "not covered by a spec". |
| TC-UPD-030 | FR-UPD-016 | e2e | Only a file that no spec cites changed | `luseen update --yes` runs | Fake Claude isn't called, and the result lists the file with "Use create-spec to spec them". |
| TC-UPD-031 | FR-UPD-017 | integration | `src/widgets.ts` changed, with `--model opus` | Step 3 runs | Fake Claude was called once, with the opus model, `widgets`' three files, `src/widgets.ts`'s content and its git diff, and the refine-spec rules. Only files in `.luseen/sdd/specs/widgets/` changed. |
| TC-UPD-032 | FR-UPD-017 | integration | Fake Claude's reply also edits `specs/auth/spec.md` and `src/widgets.ts` | Step 3 runs | Only `widgets`' three files are written, and the other paths are ignored and reported. |
| TC-UPD-033 | FR-UPD-018 | integration | Fake Claude's "bad ids" switch, or a reply that reuses a retired ID or leaves a requirement without a TC | Step 3 runs | `widgets`' files are unchanged, and it's reported as failed with the reason. |
| TC-UPD-034 | FR-UPD-018 | integration | `widgets/spec.md` has a hand-written edge case the change doesn't contradict | Step 3 runs | The edge case is still in the refined spec, word for word. |
| TC-UPD-035 | FR-UPD-019 | e2e | `widgets` and `auth` both affected, and fake Claude fails on `auth` | `luseen update --yes` runs | `widgets` is refined, `auth`'s three files are byte for byte unchanged, and it exits 1. |
| TC-UPD-036 | FR-UPD-019 | e2e | Two affected specs | Ctrl+C is sent while the second is being refined | The first is kept refined, the second is unchanged, and no temporary files are left. |
| TC-UPD-037 | FR-UPD-020 | e2e | Two affected specs, with `--max-budget-usd` below the cost of two | `luseen update --yes` runs | One spec is refined, and the result lists the other as not refined because of the budget. |
| TC-UPD-038 | FR-UPD-021 | e2e | `ts-set-up` with a spec edited by hand, and `src/widgets.ts` changed | `luseen update --yes` runs, then `luseen --yes` | `manifest.json` is byte for byte unchanged, `.luseen/sdd` wasn't replaced, and the following `luseen` refuses with the hand-edited files listed (FR-OUT-009). |
| TC-UPD-039 | FR-UPD-021 | integration | `widgets` refined and `auth` failed | Step 3 finishes | `update.json` has the running version, an ISO time, `src/widgets.ts`'s new hash and `src/auth.ts`'s old one. |
| TC-UPD-040 | FR-UPD-022 | e2e | The plan of TC-UPD-002, with `--yes --json` | The update runs | stdout is one JSON object, listing by step the changed paths, what was kept with reasons, the spec files changed, the files not covered, and the cost. `git status` shows nothing staged and no new commit. |
| TC-UPD-041 | FR-UPD-023 | e2e | The plan of TC-UPD-002 | `luseen update --dry-run` runs | It prints the plan, and exits 0 with no npm, npx or Claude call and no file changed. |
| TC-UPD-042 | FR-UPD-023 | e2e | The plan of TC-UPD-002 | It runs with `--no-self-update`, then `--no-skills`, then `--no-specs`, each with `--yes` | Each run leaves out exactly its step: no npm call, no skill or section change, and no Claude call, in turn. |
| TC-UPD-043 | FR-UPD-024 | e2e | Another luseen run holds the project's lock | `luseen update --yes` runs | It refuses with the same message and exit code as generation, and changes nothing. |
| TC-UPD-044 | FR-UPD-025 | integration | A set-up project, the registry at a higher version | `workflow_status` is called twice within a minute | Both replies have `update` with `running`, `latest` and `project`, and the registry was asked once. |
| TC-UPD-045 | FR-UPD-025 | integration | The registry at the running version, and `update.json` with an older version | `workflow_status` is called | `update` is present, with `project` as the older version. |
| TC-UPD-046 | FR-UPD-025 | integration | The registry is unreachable, and the project is at the running version | `workflow_status` is called | There's no `update` field, and the reply is otherwise the same. |
| TC-UPD-047 | FR-UPD-026 | unit | The running version's `AGENTS.md` and global sections | They're rendered | Both contain the "Update luseen for this project?" instruction, with "Update now", "Not now" and `npx -y luseen@latest update --yes`. |
| TC-UPD-048 | FR-UPD-026 | manual | Claude Code in a project where `workflow_status` returns `update` | The user sends two prompts | The card appears once, before the first prompt is handled. "Update now" runs the update and shows its result, and the second prompt gets no card. |
| TC-UPD-049 | FR-UPD-027 | unit | The built plugin files | They're read | A `/luseen:update` command exists and runs `npx -y luseen@latest update`. |
| TC-UPD-050 | FR-UPD-002 | e2e | `ts-set-up` with a luseen file from a newer luseen than the running one | `luseen update --dry-run` runs | That file is listed as "newer than this luseen" and isn't planned for change. |
