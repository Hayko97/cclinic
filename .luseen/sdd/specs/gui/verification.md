# gui: verification

Test cases for automation testers. Start each automated test's name with its `TC` ID. TC-GUI-001 to TC-GUI-189 were retired with the GUI on 2026-12-14.

## Test setup

- Test runner: Vitest. Integration tests are in `test/integration`, e2e tests in `test/e2e` and run against the built package.
- Each test uses a fresh temporary project.

## Test cases

| ID | Covers | Level | Given | When | Then |
|---|---|---|---|---|---|
| TC-GUI-190 | FR-GUI-114 | e2e | The built package | Run `luseen gui`, then `luseen gui --port 0 --no-open` | Both exit 2 with commander's unknown-command error on stderr; nothing listens on a port |
| TC-GUI-191 | FR-GUI-114 | e2e | The built package | Run `luseen --help`, `luseen help`, `luseen guide` and `luseen help <command>` for every command | No output contains `gui`, `GUI`, `board` or `dashboard` as a word |
| TC-GUI-192 | FR-GUI-115 | integration | The repository after `npm run build` | List `dist/`, `src/` and `src/adapters/` | There is no `dist/gui/`, no `src/gui/`, no `src/application/gui-*.ts`, no `src/core/gui.ts`, no `src/core/gui-setup.ts`, no `src/adapters/http/`, no `src/adapters/browser/` and no `src/cli/gui-command.ts`; no file under `dist/` ends in `.html` or `.css` |
| TC-GUI-193 | FR-GUI-115 | manual | The repository | Run `npm run check:arch` | It exits 0; `.dependency-cruiser.cjs` names no `src/gui/`, `src/adapters/http/` or `src/adapters/browser/` folder, and its rules forbid every module to import `node:http` or `node:https` |
| TC-GUI-194 | FR-GUI-116 | integration | The repository | Read `package.json` | No dependency or devDependency is `@playwright/test`, and there is no `setup:browsers` script |
| TC-GUI-195 | FR-GUI-117 | integration | The repository after `npm run build:plugin` | List `plugins/luseen/skills/` | There is no `gui` folder; `init`, `plan` and `status` are there, and the plugin is up to date (claude-plugin FR-PLUG-012) |
| TC-GUI-196 | FR-GUI-118 | integration | The repository | Search the MCP tools' descriptions and replies (`src/application/*.ts`), `src/cli/*.ts`, `src/core/agent-skills.ts`, `src/core/claude-plugin.ts`, `src/core/global-instructions.ts`, `README.md` and `*_FLOW.md` for user-facing text | No text names a GUI, `luseen gui`, the board or the dashboard; there is no `GUI_FLOW.md` |
| TC-GUI-197 | FR-GUI-118 | integration | A planning session with an accepted proposal, through a host without elicitation | Call `plan_propose` | The reply says to approve or cancel with `luseen approve` in the user's own terminal and doesn't mention a GUI |
| TC-GUI-198 | FR-GUI-118 | integration | An empty folder's new-project session with a waiting brief, through a host without elicitation | Call `brief_propose` | The reply says how to approve the brief without a GUI and doesn't mention `luseen gui` |
| TC-GUI-199 | FR-GUI-118 | integration | A host that can't ask, and the project's workflow on | Call `workflow_switch` with `enabled: false` | The reply names `luseen disable` and `luseen tasks disable <id>`, and no GUI switch |
| TC-GUI-200 | FR-GUI-119 | integration | A project with `.luseen/gui/layout.json`, and a fake Claude whose output holds a `rate_limit_event` | Run a planning turn and an auto run | `.luseen/gui/layout.json` is unchanged and nothing else is written under `.luseen/gui/`; no `limits.json` is written in luseen's config folder; a `rate_limit_event` whose status isn't `allowed` still stops new agents (automated-mode FR-AUTO-025) |
| TC-GUI-201 | FR-GUI-120 | integration | The process-pane fixtures (a change with QA and review rounds, an auto run, a planning session) | Run `luseen process --json` | The snapshot equals the one the process-pane tests expect (process-pane TC-PANE cases pass unchanged) |
