# process-pane

## Goal

Show, live and beside the Claude Code chat, how luseen's AI works on the project: which agent does each step of a change, what each step produced, every QA and review round and the loops back to the developer, and for a roadmap the whole planning flow from the PM's interview to the tasks, so nothing the agents do is hidden.

It's a pane, drawn by a Claude Code mod that ships as a second plugin, `luseen-pane`, in luseen's marketplace. The `luseen` plugin keeps shipping no hooks ([claude-plugin](../claude-plugin/spec.md) FR-PLUG-005), so it stays fit for Anthropic's directory. The web GUI ([gui](../gui/spec.md)) doesn't change.

The pane holds no product logic. It watches luseen's files and runs one new command, `luseen process --json`, which builds the whole picture from the workflow state ([mcp-server](../mcp-server/spec.md)), auto runs ([automated-mode](../automated-mode/spec.md)), planning sessions ([roadmap-planning](../roadmap-planning/spec.md)) and tasks ([task-tracking](../task-tracking/spec.md)), reusing the GUI's own derivation (`src/core/task-steps.ts`, `src/core/canvas.ts`). The pane is read-only: it never answers a question or starts anything.

## How it fits together

```
Claude Code session
├── chat
└── luseen pane  (plugin luseen-pane, a mod)
      │  every 1 s: stat .luseen/workflow, .luseen/auto, .luseen/plans, .luseen/tasks.db
      │  on a change: npx -y luseen@<version> process --json
      ▼
luseen process --json  ──reads──  .luseen/workflow/*.json + events/*.jsonl
                                  .luseen/auto/<run>/run.json + sessions/*.json
                                  .luseen/plans/plan-<N>/session.json
                                  .luseen/tasks.db, git (spec diff, commit)
```

## What the pane shows

```
┌ luseen ─────────────────────────── Change · Roadmap · Timeline ┐
│ Change: Live process pane  (spec process-pane, task —)         │
│                                                                │
│ [Spec]──▶[Implement]──▶[QA 1 ✗]──▶[QA 2 ✓]──▶[Review 1]──▶ …  │
│  You +      Developer     QA ↺ Developer   QA      Reviewer    │
│  Developer                                                     │
│  ✓ approved  ● running                                         │
│  spec.md (+12 FR)  review.md                                   │
│                                                                │
│ Waiting for you: "Approve the spec change…" → answer in chat   │
└────────────────────────────────────────────────────────────────┘
```

## Requirements

### Packaging

| ID | Requirement | Status | Evidence |
|---|---|---|---|
| FR-PANE-001 | luseen's marketplace (`.claude-plugin/marketplace.json`) must list a second plugin, `name` `luseen-pane`, `source` `./plugins/luseen-pane`, with a `description`, next to `luseen`. | confirmed | `user request` (card "Packaging", 2026-12-13: separate plugin), `src/core/claude-plugin.ts` `renderClaudePlugin`, `.claude-plugin/marketplace.json`, `test/integration/process-pane.test.ts` TC-PANE-001 |
| FR-PANE-002 | `plugins/luseen-pane/` must hold `.claude-plugin/plugin.json` (`name` `luseen-pane`, `version` equal to `package.json`'s), `hooks/hooks.json` naming one module, that hooks module, and its `$.state` type contract. All of them must be written by `npm run build:plugin` from luseen's sources, and the test suite must fail when a written file differs from what the build would write (as claude-plugin FR-PLUG-012). | confirmed | `user request`, `src/core/claude-plugin.ts:134`, `src/cli/build-plugin.ts`, `src/core/claude-plugin.ts` `renderPanePlugin`, `src/adapters/storage/plugin-files.ts` `buildPluginFiles`, `pane/`, `test/integration/process-pane.test.ts` TC-PANE-002, TC-PANE-003 |
| FR-PANE-003 | `claude plugin validate --strict` must pass for `plugins/luseen-pane`, and `claude plugin test` must pass the mod's own tests. | confirmed | `user request`, Claude Code plugin-authoring reference, `claude plugin validate --strict plugins/luseen-pane` and `claude plugin test plugins/luseen-pane`, Claude Code 2.1.333, 2026-12-13, TC-PANE-004 |
| FR-PANE-004 | The `luseen` plugin must stay unchanged by this spec: still no `hooks/` folder and no `hooks` key (claude-plugin FR-PLUG-005). | confirmed | `.luseen/sdd/specs/claude-plugin/spec.md` FR-PLUG-005, `plugins/luseen/` (no `hooks/`), `test/integration/process-pane.test.ts` TC-PANE-005, `test/integration/claude-plugin.test.ts` TC-PLUG-005 |
| FR-PANE-005 | Every command the pane runs must be `npx -y luseen@<version> …`, with `<version>` the plugin's own version, written in at build time, as the `luseen` plugin's skills do. | confirmed | `src/core/claude-plugin.ts` (FR-PLUG-012), `pane/hooks/register.tsx` `LUSEEN_VERSION`, `src/core/constants/process.ts` `PANE_VERSION_PLACEHOLDER`, TC-PANE-002 |

### Opening the pane

| ID | Requirement | Status | Evidence |
|---|---|---|---|
| FR-PANE-006 | The mod must register a slash command, `/process`, that opens the pane titled `luseen`, or brings it forward when it's already open. | confirmed | `user request`, `pane/hooks/register.tsx` `command.run`, `pane/hooks/register.test.tsx` TC-PANE-006 |
| FR-PANE-007 | At session start, when the session's folder has `.luseen/sdd`, the mod must open the pane without being asked, at most once a session, so a pane the user closed stays closed, also when the mod reloads, until `/process`. Claude Code seats a pane opened this way only when the window is wide enough. | confirmed | `user request`, Claude Code `$.ui.open` (unasked panes seat from 110 or 144 columns), `pane/hooks/register.tsx` `session.start` (`isAutoOpened`), `pane/hooks/register.test.tsx` TC-PANE-007 |
| FR-PANE-008 | In a folder without `.luseen/sdd`, the pane, when opened with `/process`, must say that luseen isn't set up here and that `/luseen:init` sets it up, and must run no luseen command. | confirmed | `user request`, claude-plugin FR-PLUG-007, `pane/hooks/register.tsx` `isSetUp`, `src/cli/process-command.ts`, `pane/hooks/register.test.tsx` TC-PANE-008 |

### The snapshot command

| ID | Requirement | Status | Evidence |
|---|---|---|---|
| FR-PANE-009 | `luseen process --json` must print one JSON snapshot of the project's process and exit 0, using no Claude and no network. It must accept `-C <dir>`. Without `--json` it must print the same as readable text. | confirmed | `user request`, `src/cli/tasks-command.ts:131-200` (same no-Claude rule), `src/cli/process-command.ts`, `src/cli/main.ts` (`process`), `src/core/process.ts` `renderProcessText`, `test/integration/process-pane.test.ts` TC-PANE-009 |
| FR-PANE-010 | The snapshot must hold `change`: the open change (status `open` or `stopped`, mcp-server), or when none is open the newest ended one, including changes kept in `.luseen/workflow/ended/` (mcp-server FR-MCP-066), with its key, title, task, spec, change type, QA switch, status, current step and waiting question with its answers, or `null` when the project has never had a change. | confirmed | `src/core/workflow.ts:115-175`, `src/core/canvas.ts:331-335`, `src/core/process.ts` `changeSnapshot`, `shownOrder`, `src/core/process.test.ts` TC-PANE-010, TC-PANE-011 |
| FR-PANE-011 | `change.flow` must list the steps `spec`, `implement`, `qa`, `review`, `preview`, `approval`, `commit` in that order, each with its state (`not-started`, `running`, `waiting`, `passed`, `sent-back`, `failed`, `skipped`), its rounds, and the agents who did it (FR-PANE-013), derived as `workflowSteps` does for an interactive change and `runSteps` for a task in an auto run. | confirmed | `src/core/task-steps.ts:47`, `:118`, `src/core/process.ts` `changeFlow`, `runFlow`, `src/core/process.test.ts` TC-PANE-012, TC-PANE-013 |
| FR-PANE-012 | Each QA round must be its own entry with its number, pass or fail and its failing test cases; each review round with its number, verdict and finding counts by severity (`blocking`, `should-fix`, `nit`) and, when recorded, the findings' text (FR-PANE-021). A failed QA round, or a review with verdict `changes`, must carry `loopsBackTo: "implement"`. | confirmed | `src/core/workflow.ts:81-85`, `user request` (rounds and loops), `src/core/process.ts` `changeRound`, `src/core/process.test.ts` TC-PANE-014 |
| FR-PANE-013 | Each step must name its agents with one of the roles `pm`, `developer`, `designer`, `qa`, `reviewer`, `devops`, `diagnosis`, `you`. In an auto run, roles come from the run's session files. In an interactive change, they come from the change's events (FR-PANE-019): `qa` for QA runs, `reviewer` for reviews, `devops` for the preview, `you` for gate answers, `designer` when the change's files include `.luseen/design/`, and `developer` for spec, implement and commit work. | confirmed | `src/core/automation.ts:157`, `src/core/canvas.ts:386-422`, `user request`, `src/core/process.ts` `changeRoles`, `runFlow`, `src/core/change-events.ts` `STEP_ROLES`, `src/core/process.test.ts` TC-PANE-013, TC-PANE-015, TC-PANE-016 |
| FR-PANE-014 | Each step must list the documents it produced, each with a label and a path relative to the project: spec step, the spec's `spec.md`, `validation.md` and `verification.md` with the requirement IDs added or changed since the change's `baseCommit`; the review doc `.luseen/reviews/<spec>/review.md` when it exists; QA and review, their rounds' results; preview, the preview's link or command; commit, the commit's short hash and subject when the change is committed; and for a task in an auto run, the run's `report.md`. | confirmed | `src/core/constants/paths.ts` (`REVIEWS_FOLDER`, `SPEC_FILES`), `src/core/workflow.ts:667-669`, `user request`, `src/core/process.ts` `changeDocuments`, `src/cli/process-command.ts` `readFacts`, `src/adapters/git/git-repository.ts` `readCommitSince`, TC-PANE-017 to TC-PANE-019 |
| FR-PANE-015 | The snapshot must hold `roadmaps`: each roadmap with its milestones and tasks (ID, title, status, spec, dependencies) and, for each task, the compact flow of its newest change or run (current step, state and the role now working). | confirmed | `src/core/tasks.ts:40-61`, `src/core/canvas.ts:457`, `:515`, `src/core/process.ts` `taskSnapshot`, `buildProcess`, `src/core/process.test.ts` TC-PANE-020, `test/integration/process-pane.test.ts` TC-PANE-020 |
| FR-PANE-016 | The snapshot must hold `planning`: each planning session (open first, then newest) with its target, status and phases. A new-project session must show the phases `interview`, `brief`, `specs`, `roadmap`, `design`, in order, each `done`, `current` or `not-started`, with the time each started when recorded (FR-PANE-022). A roadmap or task session must show `interview`, `proposal`, `approved` or `cancelled`. The waiting PM question, when there is one, must be included with its options. | confirmed | `src/core/planning.ts:592`, `:634-643`, `:779-816`, `src/core/process.ts` `projectPhases`, `proposalPhases`, `src/core/process.test.ts` TC-PANE-021, TC-PANE-022 |
| FR-PANE-017 | The snapshot must hold `timeline`: the newest 200 events of the open or shown change, and of the live auto run when there is one, newest first, each with time, role, step and a one-line text (such as "QA run 2 passed", "You approved the spec", "Developer started implement-1"). | confirmed | `user request` (fully transparent), `src/core/process.ts` `buildProcess`, `runEvents`, `src/core/process.test.ts` TC-PANE-017, TC-PANE-025 |
| FR-PANE-018 | The snapshot must not be larger than 512 KB. When it would be, the oldest timeline events and then the oldest ended changes' details must be left out first, and the snapshot must say how many were left out. | confirmed | `user request`, Claude Code tree text limit (100,000 characters drawn), `src/core/process.ts` `withinSize`, `src/core/process.test.ts` TC-PANE-026 |

### What luseen records for it

| ID | Requirement | Status | Evidence |
|---|---|---|---|
| FR-PANE-019 | The MCP server must append one JSON line to `.luseen/workflow/events/<change key>.jsonl` for each of these events in a change: started, step entered, step skipped, QA handed off, QA reported, review reported, a question left waiting for an answer (a question asked and answered within one tool call has only its answer), question answered (with the answer and who answered), review doc written, preview started, committed, ended. Each line must hold `at`, `kind`, `step`, `role` and the event's own fields. A failed append must not fail the tool call. | confirmed | `user request`, `src/application/workflow-tools.ts` (`qa_handoff` records nothing today, :1016-1029), `src/core/change-events.ts` `changeEvents`, `qaHandoffEvent`, `src/adapters/storage/workflow-store.ts` `appendEvents`, `test/integration/process-pane.test.ts` TC-PANE-027, TC-PANE-028, `src/core/process.test.ts` TC-PANE-027, TC-PANE-045 |
| FR-PANE-020 | An events file must stay under 1 MB: when an append would pass it, the oldest half of its lines must be dropped first. When a change's state moves to `.luseen/workflow/ended/`, its events file must move to `.luseen/workflow/events/ended/` under the same name, so `ended/` still holds only states (mcp-server FR-MCP-066), and must be deleted when that kept change is. | confirmed | `src/core/constants/workflow.ts:55`, `src/core/change-events.ts` `trimmedEvents`, `src/adapters/storage/workflow-store.ts` `keepEnded`, TC-PANE-029, TC-PANE-030 |
| FR-PANE-021 | `review_report` must accept an optional `items` list, each `{severity, text, file?, line?}`, with at most 50 items of at most 500 characters of text each, and save it with the review. Counts given without items must keep working as today. | confirmed | `src/core/workflow.ts:85` (counts only today), `user request` (review findings visible), `src/core/workflow.ts` `reviewReportInputSchema`, `recordReview`, `test/integration/process-pane.test.ts` TC-PANE-031 to TC-PANE-033 |
| FR-PANE-022 | A new-project planning session must record when it enters each phase, as `project.phaseStartedAt: {<phase>: <ISO time>}`. A session saved before this field existed must still load, with no times. | confirmed | `src/core/planning.ts:634-643` (only the current phase today), `src/core/planning.ts` `withPhaseTimes`, `src/adapters/storage/plan-store.ts` `update`, `src/core/process.test.ts` TC-PANE-023, TC-PANE-024 |

### Watching and drawing

| ID | Requirement | Status | Evidence |
|---|---|---|---|
| FR-PANE-023 | While the pane is open, the mod must check once a second the modified times of `.luseen/workflow/` and its `events/`, `.luseen/auto/` and the live run's folder, `.luseen/plans/`, and `.luseen/tasks.db`, and run `luseen process --json` when one changed, never more than one at a time and at most once every 2 seconds. A change on disk must show in the pane within 4 seconds. While the pane is closed, it must run nothing. | confirmed | `user request` (live), Claude Code `$.fs.stat`, `$.clock.every`, `pane/hooks/register.tsx` `check`, `signature`, `pane/hooks/register.test.tsx` TC-PANE-034 to TC-PANE-036, TC-PANE-048 |
| FR-PANE-024 | The pane must have three views, Change, Roadmap and Timeline, switched with buttons, opening on Change. Change draws `change.flow`; Roadmap draws `planning` and then `roadmaps`, and choosing a task shows that task's flow in the Change view; Timeline lists `timeline`. | confirmed | `user request`, `pane/hooks/register.tsx` `ui.render` (views), `pane/hooks/register.test.tsx` TC-PANE-037, TC-PANE-044 |
| FR-PANE-025 | In Claude Code's desktop app and VS Code, the Change view's flow and the Roadmap view's planning phases must be drawn as an `Svg` diagram: one node per step or round, left to right, with each node's state colour and text label, role names under it, arrows between steps, and a curved arrow from each failed QA round or `changes` review back to Implement. The state must also be written in words, not shown by colour alone. | confirmed | `user request`, Claude Code `Svg` element (desktop, vscode, mobile), `pane/hooks/register.tsx` `flowSvg`, `flowAlt`, `pane/hooks/register.test.tsx` TC-PANE-038, TC-PANE-039 |
| FR-PANE-026 | In the terminal, where there's no `Svg`, the same views must be drawn as text rows: one row per step or round, with a state mark (`✓` passed, `●` running, `…` waiting, `✗` failed, `↺` sent back, `–` skipped, `○` not started) and its word, its roles and its documents, and a `↺ back to Implement` row after each loop. | confirmed | `user request`, Claude Code terminal surface (no `Svg`), `pane/hooks/register.tsx` `stepRows`, `MARKS`, `pane/hooks/register.test.tsx` TC-PANE-040 |
| FR-PANE-027 | Each document must be shown with its label and path, and in the desktop app and VS Code with an Open button that opens the file with the system's default app (`open`, `xdg-open` or `start`), because those surfaces open only `https:` links. A waiting question must be shown with its answers and the words "Answer it in the chat", and the pane must offer no way to answer it. | confirmed | `user request`, `src/core/gui.ts` (read-only mirror, FR-GUI-044), `pane/hooks/register.tsx` `documentRows`, `openDocument`, `pane/hooks/register.test.tsx` TC-PANE-041 |
| FR-PANE-028 | When `luseen process --json` fails, exits non-zero or prints something that isn't a snapshot, the pane must keep showing the last snapshot, say at the top that it couldn't refresh with the first line of the error, and try again on the next change on disk. Before any snapshot, it must say so instead of drawing an empty diagram. | confirmed | `user request`, `pane/hooks/register.tsx` `refresh`, `pane/hooks/register.test.tsx` TC-PANE-042, TC-PANE-043 |

## Changes to other specs

- **claude-plugin:** FR-PLUG-001's "exactly one plugin entry" becomes two entries, `luseen` and `luseen-pane` (FR-PANE-001). FR-PLUG-012's build also writes `plugins/luseen-pane/`. FR-PLUG-014's README adds `/plugin install luseen-pane@luseen`.
- **mcp-server:** events log (FR-PANE-019, FR-PANE-020) and `review_report` items (FR-PANE-021).
- **roadmap-planning:** phase start times (FR-PANE-022).
- **cli-commands:** the new `luseen process` command (FR-PANE-009).

## Edge cases

- **No change and no roadmap yet:** Change says "No change yet. Start one by asking Claude for a change", Roadmap says "No roadmap yet".
- **Several open changes** (on several branches or tasks): Change shows the one for the current branch or its task first, with a picker for the others.
- **A change started before events existed:** its flow still comes from the state's steps, rounds, decisions and skips, with roles from FR-PANE-013's defaults, and the timeline holds only what the state's timestamps give.
- **An events line that isn't valid JSON:** skipped, and counted in the snapshot.
- **An auto run working several tasks at once:** Roadmap shows each running task's current role, and Change shows the task the user picked, or the first running one.
- **A spec diff when `baseCommit` is gone** (rebased away): documents list the spec files without requirement IDs.
- **`npx` downloading luseen on the first run:** the pane says "Loading luseen…" until the first snapshot.
- **The workflow is off** (`.luseen/settings.json`): Change says the workflow is off, and Roadmap still shows roadmaps and tasks.

## Non-goals

- Answering gates, starting runs or planning from the pane. The chat and the web GUI do that.
- Changing the web GUI.
- Showing the full transcript of a session. The web GUI's session mirror does that.
- Reading inside agents' transcripts to infer roles in an interactive change. Roles come from events and state.
- Putting the pane in the `luseen` plugin.
