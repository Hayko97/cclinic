# process-pane: verification

Test cases for automation testers. Start each automated test's name with its `TC` ID.

## Test setup

- Test runner: Vitest. Snapshot and change-event tests go in `src/core/process.test.ts`. CLI, MCP events, `review_report` and plugin build tests go in `test/integration/process-pane.test.ts`; `test/integration/claude-plugin.test.ts` keeps the `luseen` plugin's own.
- Mod tests are in `pane/hooks/register.test.tsx`, copied into `plugins/luseen-pane/` by `npm run build:plugin` and run with `claude plugin test plugins/luseen-pane`. They answer `$.fs`, `$.ui` and `$.process.run` with hooks, and move a mocked clock.
- Fixtures, built in the test files:
  - **change-qa-loop:** `branch-main.json` at `review`, with qaRuns [fail (TC-X-001), pass], reviews [changes {1, 0, 2}, approve], decisions G1 approve, and `isReviewDocWritten` true. Its events file has one line of each event kind, plus one invalid line.
  - **auto-run:** run `20261212-100000` on roadmap 1, task 5 running, with sessions developer `spec-1`, pm `spec-review-1`, developer `implement-1`, qa `qa-1` (exit 0, ended), reviewer `review-1` (no end, live lock).
  - **plan-new-project:** `plan-1` with `target.kind` `new-project`, `project.phase` `specs`, `phaseStartedAt` for `brief` and `specs`, status `open`, and a waiting question.
  - **plan-legacy:** a session.json with no `phaseStartedAt`.
  - **tasks.db** with one roadmap, two milestones, four tasks and one dependency.
  - **empty:** a project with `.luseen/sdd` and nothing else.
- `manual` cases run in Claude Code's desktop app and in a terminal at 160 columns, with `luseen-pane` installed from a local marketplace.

## Test cases

| ID | Covers | Level | Given | When | Then |
|---|---|---|---|---|---|
| TC-PANE-001 | FR-PANE-001 | integration | The built repository | `.claude-plugin/marketplace.json` is read | It has two plugin entries, `luseen` (`./plugins/luseen`) and `luseen-pane` (`./plugins/luseen-pane`), each with a description |
| TC-PANE-002 | FR-PANE-002, FR-PANE-005 | integration | `npm run build:plugin` has run | `plugins/luseen-pane/` is listed | It holds `.claude-plugin/plugin.json` with name `luseen-pane` and `package.json`'s version, `hooks/hooks.json` naming one module, the module, and `types/index.d.ts`. Every `npx` command in the module names `luseen@<that version>` |
| TC-PANE-003 | FR-PANE-002 | integration | One byte of the built module is changed by hand | The test suite runs | The drift test fails, naming the file |
| TC-PANE-004 | FR-PANE-003 | e2e | The built plugin | `claude plugin validate --strict plugins/luseen-pane` and `claude plugin test plugins/luseen-pane` run | Both exit 0 (skipped with a note when `claude` isn't installed) |
| TC-PANE-005 | FR-PANE-004 | integration | The built repository | `plugins/luseen/` is listed | There is no `hooks/` folder and `plugin.json` has no `hooks` key |
| TC-PANE-006 | FR-PANE-006 | unit (mod) | The mod is loaded | `session.start` runs and then `/process` runs, twice | `/process` is registered, and the pane `luseen` is opened once and brought forward the second time |
| TC-PANE-007 | FR-PANE-007 | unit (mod) | A session folder with `.luseen/sdd` | `session.start` runs, the pane is closed, and `session.start` runs again as on a reload | The pane was opened without being asked once, and isn't opened again in that session |
| TC-PANE-008 | FR-PANE-008 | unit (mod) | A folder without `.luseen/sdd` | `/process` runs | The pane says luseen isn't set up and names `/luseen:init`, and `$.process.run` was never called |
| TC-PANE-009 | FR-PANE-009 | integration | Fixture change-qa-loop, with network and Claude stubbed to fail if used | `luseen process --json -C <fixture>` runs, then `luseen process -C <fixture>` | The first exits 0 and prints JSON with `change`, `roadmaps`, `planning` and `timeline`. The second prints readable text with the change's title and steps. Nothing called Claude or the network |
| TC-PANE-010 | FR-PANE-010 | unit, integration | change-qa-loop with the change marked `done`, plus an older ended change; and a project whose only change is kept in `ended/` | The snapshot is built | `change` is the newest ended one, with its key, title, spec, QA switch, status and step. With no workflow files, `change` is `null` |
| TC-PANE-011 | FR-PANE-010 | unit | change-qa-loop with a pending G5 question | The snapshot is built | `change.waiting` holds the question text and the answers `approve`, `request changes` |
| TC-PANE-012 | FR-PANE-011 | unit | change-qa-loop | The snapshot is built | `change.flow` lists spec to commit in order. Spec and implement are `passed`, qa has 2 rounds (`failed`, `passed`), review has round 1 `sent-back` and round 2 `passed`, and preview to commit are `not-started` |
| TC-PANE-013 | FR-PANE-011, FR-PANE-013 | unit | auto-run, task 5 | The task's snapshot flow is built | The rounds come from the session files in `startedAt` order, `review-1` is `running`, and the roles are developer, pm, developer, qa, reviewer |
| TC-PANE-014 | FR-PANE-012 | unit | change-qa-loop | The snapshot is built | QA round 1 has `passed` false, failures `["TC-X-001"]` and `loopsBackTo` `implement`. Review round 1 has verdict `changes`, counts {blocking 1, should-fix 0, nit 2} and `loopsBackTo` `implement`. Round 2 of each has no `loopsBackTo` |
| TC-PANE-015 | FR-PANE-013 | unit | change-qa-loop, whose `files` include `.luseen/design/design-system.md` | The snapshot is built | QA rounds name role `qa`, reviews `reviewer`, the G1 answer `you`, spec and implement `developer`, and the spec step, where the design system is agreed, also names `designer` |
| TC-PANE-016 | FR-PANE-013 | unit | change-qa-loop with its events file removed | The snapshot is built | The flow is still built from the state, with roles from the defaults, and no error |
| TC-PANE-017 | FR-PANE-014 | integration | A git repo with `baseCommit`, then a spec.md change adding FR-X-010 and editing FR-X-002, a review doc, a preview detail `http://localhost:5173` and a commit | The snapshot is built | Spec lists the 3 spec files with `changed: ["FR-X-002","FR-X-010"]`, the review doc path, preview `http://localhost:5173`, and commit with the short hash and subject |
| TC-PANE-018 | FR-PANE-014 | integration | As TC-PANE-017, with `baseCommit` set to a hash that doesn't exist | The snapshot is built | The spec files are listed with no requirement IDs, and no error is raised |
| TC-PANE-019 | FR-PANE-014 | unit | auto-run with `report.md` in the run folder | Task 5's snapshot is built | Its documents include `.luseen/auto/20261212-100000/report.md` |
| TC-PANE-020 | FR-PANE-015 | integration | The tasks.db fixture and auto-run | The snapshot is built | `roadmaps` has one roadmap with 2 milestones and 4 tasks with dependencies, and task 5's compact flow says step `review`, state `running`, role `reviewer` |
| TC-PANE-021 | FR-PANE-016, FR-PANE-022 | unit | plan-new-project | The snapshot is built | `planning[0]` shows the phases interview, brief, specs, roadmap and design: the first two `done`, specs `current` and the rest `not-started`. Brief and specs have their start times, and the waiting question has its options |
| TC-PANE-022 | FR-PANE-016 | unit | A `task` planning session with a proposal, and a `cancelled` one | The snapshot is built | The first shows `interview` done and `proposal` current, the second shows `cancelled`, and the open one is listed first |
| TC-PANE-023 | FR-PANE-022 | integration | A new-project session through `plan_resume` from brief to specs | session.json is read | `project.phaseStartedAt` has ISO times for `brief` and `specs` |
| TC-PANE-024 | FR-PANE-022 | unit | plan-legacy | The session is loaded and the snapshot built | It loads with no error, and its phases have no times |
| TC-PANE-025 | FR-PANE-017 | unit | change-qa-loop plus 250 extra events | The snapshot is built | `timeline` has exactly 200 entries, newest first, each with `at`, `role`, `step` and a text such as "QA run 2 passed" |
| TC-PANE-026 | FR-PANE-018 | unit | A change with 5,000 events of 400 characters each, and 30 ended changes | The snapshot is built | Its JSON is 512 KB or less, and it says how many events and ended changes were left out |
| TC-PANE-027 | FR-PANE-019 | integration | A project with luseen's MCP server | `workflow_begin`, `qa_handoff`, `qa_report` (fail), `qa_report` (pass), `review_report`, a G1 answer, `preview_start` and a commit run in order | `.luseen/workflow/events/<key>.jsonl` has a line for each with `at`, `kind`, `step` and `role`, the hand-off before the QA reports, and the answer line names the answer and `you`. A question asked and answered in the same call has no `asked` line |
| TC-PANE-028 | FR-PANE-019 | integration | The events folder is made read-only | `qa_report` runs | The tool succeeds, and the QA run is saved in the state |
| TC-PANE-029 | FR-PANE-020 | unit | An events file of 1 MB minus 10 bytes | A 100-byte event is appended | The file is under 1 MB, the oldest half of the lines is gone, and the new line is last |
| TC-PANE-030 | FR-PANE-020 | integration | A change that ends with uncommitted files | It's kept as ended, then removed | Its events file is in `.luseen/workflow/events/ended/` under the moved state's name and not in `events/`, and it's gone once the kept change is removed |
| TC-PANE-031 | FR-PANE-021 | integration | An open change at review | `review_report` runs with verdict `changes`, counts, and 2 items (one with file and line) | The review saved in the state holds the 2 items, and the snapshot shows their text |
| TC-PANE-032 | FR-PANE-021 | integration | An open change at review | `review_report` runs with 51 items, or one item of 501 characters | It's refused with a message naming the limit, and nothing is saved |
| TC-PANE-033 | FR-PANE-021 | integration | An open change at review | `review_report` runs with counts and no items, as today | It succeeds as before |
| TC-PANE-034 | FR-PANE-023 | unit (mod) | The pane is open, with a fake clock | `branch-main.json`'s mtime changes 3 times in 1 second | `luseen process --json` runs once at once and once more 2 seconds later, never two at a time, and the pane shows the newest snapshot within 4 seconds of the first change |
| TC-PANE-035 | FR-PANE-023 | unit (mod) | The pane is open and nothing changes on disk for 10 seconds | The clock runs | `$.process.run` isn't called after the first snapshot |
| TC-PANE-036 | FR-PANE-023 | unit (mod) | The pane is closed | Files change on disk for 10 seconds | `$.process.run` is never called |
| TC-PANE-037 | FR-PANE-024 | unit (mod) | A snapshot from change-qa-loop and tasks.db | The pane is drawn, then Roadmap is pressed, task 5 is chosen, and Timeline is pressed | It opens on Change. Roadmap shows planning then roadmaps. Choosing task 5 shows its flow in Change. Timeline lists the events |
| TC-PANE-038 | FR-PANE-025 | unit (mod) | change-qa-loop's snapshot on the `desktop` surface | The Change view is drawn | The tree holds one `Svg` with a node per step and round, each labelled with its state in words and its roles, and one back arrow to Implement for each of QA round 1 and review round 1 |
| TC-PANE-039 | FR-PANE-025 | unit (mod) | plan-new-project's snapshot on `vscode` | The Roadmap view is drawn | An `Svg` shows the 5 phases in order with their state words |
| TC-PANE-040 | FR-PANE-026 | unit (mod) | change-qa-loop's snapshot on `terminal` | The Change view is drawn | There's no `Svg`. There's one row per step and round with its mark and word (such as `✗ failed`), its roles and documents, and a `↺ back to Implement` row after QA round 1 and after review round 1 |
| TC-PANE-041 | FR-PANE-027 | unit (mod) | A snapshot with documents and a waiting G1 question, on `desktop` and on `terminal` | The Change view is drawn | On desktop pressing a document's Open button runs `open <project>/<path>`. On terminal each shows its label and path, with no Open button. The question shows its answers and "Answer it in the chat", and there's no button that answers it |
| TC-PANE-042 | FR-PANE-028 | unit (mod) | A snapshot is shown | The next run exits 1 with "boom", then prints `not json`, then works | The pane keeps the first snapshot and shows "Couldn't refresh: boom", then the parse error, then the new snapshot with no error |
| TC-PANE-043 | FR-PANE-028 | unit (mod) | No snapshot yet, and the first run is slow | The pane is drawn | It says "Loading luseen…" and draws no empty diagram |
| TC-PANE-044 | FR-PANE-024 | unit | The empty fixture | The snapshot is built and drawn | Change says "No change yet…" and Roadmap says "No roadmap yet" |
| TC-PANE-045 | FR-PANE-019 | unit | An events file with one invalid line among 5 | The snapshot is built | The timeline has 4 events, and the snapshot counts 1 skipped line |
| TC-PANE-046 | FR-PANE-007, FR-PANE-024, FR-PANE-025, FR-PANE-027 | manual | The desktop app, a set-up project, and a feature change taken from spec to commit with a QA failure | You watch the pane through the change | The pane opens by itself, each step lights up as the agent reaches it with the right role, the QA failure loops back to Implement, and the spec and review doc open from the pane |
| TC-PANE-047 | FR-PANE-026 | manual | A terminal at 160 columns, with the same change | You watch the pane | The rows stay readable, with no cut-off marks or misaligned columns, and change within 4 seconds of each step |
| TC-PANE-048 | FR-PANE-023 | unit (mod) | The pane is open, and a run `20261212-100000` is in `.luseen/auto/` | Only its `sessions/` folder changes, as when a session file is renamed into it | `luseen process --json` runs again within 4 seconds |
