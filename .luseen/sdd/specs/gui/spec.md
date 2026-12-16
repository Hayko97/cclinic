# gui

## Goal

luseen has no web GUI. People use luseen in two places:
- **Claude Code**, in the desktop app, the CLI or an IDE extension: the `luseen` plugin's skills, luseen's MCP tools with their question cards, and the process pane ([process-pane](../process-pane/spec.md)), which shows how luseen's agents work, beside the chat.
- **The terminal**, with the `luseen` commands ([cli-commands](../cli-commands/spec.md)).

Until 2026-12-14 luseen shipped a local web GUI, `luseen gui`: a canvas of roadmaps and tasks, a Plan panel, auto runs, a review of finished runs, a session mirror and a Setup screen. The user removed it on 2026-12-14, because luseen should work with Claude Code's own GUI and CLI and not as a separate app. This spec records the removal, so no command, message, skill or document sends anyone to a GUI that doesn't exist, and so the GUI doesn't come back by accident.

Requirements FR-GUI-001 to FR-GUI-113 and their test cases (TC-GUI-001 to TC-GUI-189, VAL-GUI-001 to VAL-GUI-034) are retired with it. Their IDs aren't reused.

## What replaces each part of the GUI

| GUI part | Where it is now |
|---|---|
| Canvas, task and roadmap panels, List view | `luseen tasks …` in the terminal, and the process pane's roadmaps in Claude Code (process-pane FR-PANE-015) |
| Plan panel | Planning in Claude Code (`/luseen:plan`, roadmap-planning FR-PLAN-044), or `luseen plan` in the terminal |
| Needs you, answering a gate | Claude Code's question cards (mcp-server FR-MCP-059), or `luseen approve` in the terminal (mcp-server FR-MCP-029) |
| Run with AI, Stop, Continue | `luseen auto --roadmap <id>` in the terminal, Ctrl+C to stop, run again to continue (automated-mode) |
| A blocked auto-run task's answer box | `luseen auto answer <task-id> <answer>` (automated-mode FR-AUTO-064) |
| Watching a run, its steps and agents | The process pane (process-pane FR-PANE-011, FR-PANE-013), and `luseen process` in the terminal |
| Review a finished run: Preview, Merge | The run's `report.md` names its run branch; the user previews and merges it with Git, or asks Claude Code to |
| Session mirror | Claude Code's own session history (`claude --resume`) |
| Setup screen and its jobs | `luseen`, `luseen doctor`, `luseen skills`, `luseen environment`, `luseen model`, `luseen clean` in the terminal, or `/luseen:init` in Claude Code |
| Workflow and Automated QA switches | `luseen enable`, `luseen disable`, `luseen tasks enable` or `disable <id>`, `luseen tasks qa <id>`, or the `workflow_switch` tool |
| Claude plan limits in the top bar | Claude Code's own usage view |

## Requirements

| ID | Requirement | Status | Evidence |
|---|---|---|---|
| FR-GUI-114 | luseen must have no `gui` command. `luseen gui`, with or without options, must exit 2 as an unknown command, and `luseen --help`, `luseen help`, `luseen guide` and every command's help must not mention a GUI, a board or a dashboard. | docs-only | `user request 2026-12-14` |
| FR-GUI-115 | The published package must ship no GUI: no `dist/gui/` folder, no HTML, CSS or browser JavaScript, no HTTP server, and no code that opens a browser. The source must hold no `src/gui/` folder, no `src/application/gui-*.ts`, no `src/core/gui.ts` or `src/core/gui-setup.ts`, no `src/adapters/http/`, no `src/adapters/browser/` and no `src/cli/gui-command.ts`, and `npm run check:arch` must pass without rules for them. | docs-only | `user request 2026-12-14`, `tsup.config.ts`, `.dependency-cruiser.cjs` |
| FR-GUI-116 | luseen must have no browser test dependency: `@playwright/test` must not be in `package.json`, and there must be no `setup:browsers` script. | docs-only | `user request 2026-12-14`, `package.json` |
| FR-GUI-117 | The `luseen` plugin must have no `gui` skill: there must be no `plugins/luseen/skills/gui/` and no `/luseen:gui`; the plugin's own skills are `init`, `plan` and `status` (claude-plugin). | docs-only | `src/core/claude-plugin.ts:113`, `user request 2026-12-14` |
| FR-GUI-118 | No text luseen writes for a user or an agent may send them to a GUI, a board or a dashboard: MCP tool replies and descriptions, CLI output and help, the instructions luseen writes into `AGENTS.md` and `CLAUDE.md`, its skills and agents, `README.md` and the `*_FLOW.md` documents. Where such text pointed to the GUI, it must point to Claude Code's question cards or the terminal command that does the same, as the table above says. | docs-only | `src/application/plan-tools.ts:111`, `:152`, `src/application/workflow-tools.ts:249`, `user request 2026-12-14` |
| FR-GUI-119 | luseen must write nothing to `.luseen/gui/` and must not save `limits.json` in its user config folder, which only the GUI read (automated-mode FR-AUTO-041, retired). It must still detect a reached usage limit from Claude's output as automated-mode FR-AUTO-025 says. A `.luseen/gui/` folder or a `limits.json` file left by an older luseen must be left as it is. | docs-only | `src/adapters/config/limits-store.ts`, `src/adapters/llm/agent-process.ts`, `user request 2026-12-14` |
| FR-GUI-120 | What the process pane reuses from the GUI must stay and keep working: the change and run step derivation (`src/core/task-steps.ts`), the view model it builds the snapshot from (`src/core/canvas.ts`), the transcript reader (`src/adapters/transcripts/`), and the session-link hook (mcp-server FR-MCP-044, FR-MCP-045). `luseen process --json` must give the same snapshot before and after the removal for the same project. | docs-only | `src/core/process.ts:5`, `:17`, `src/cli/mcp-command.ts:57`, `user request 2026-12-14` |

## Changes to other specs

These specs are refined with this one:

- [cli-commands](../cli-commands/spec.md): FR-CLI-030 (`luseen gui`) is retired.
- [claude-plugin](../claude-plugin/spec.md): the plugin's skills are `init`, `plan` and `status`; the `gui` skill is gone.
- [roadmap-planning](../roadmap-planning/spec.md): planning runs from `luseen plan` and Claude Code only. The GUI requirements FR-PLAN-033 to FR-PLAN-042, FR-PLAN-060, FR-PLAN-064 and FR-PLAN-065 are retired; the others no longer name the GUI.
- [automated-mode](../automated-mode/spec.md): a new command answers a blocked task (FR-AUTO-064); FR-AUTO-041 (saving `limits.json`) is retired; the other requirements no longer name the GUI.
- [mcp-server](../mcp-server/spec.md): replies that named the GUI name Claude Code's cards or the terminal command instead (FR-MCP-086), and the cross-references to the gui spec are removed.
- [ui-design](../ui-design/spec.md): FR-DSGN-044's approval without an agent is used by the terminal's new-project session only.
- [git-setup](../git-setup/spec.md), [claude-toolkit](../claude-toolkit/spec.md), [project-update](../project-update/spec.md), [process-pane](../process-pane/spec.md): references to the GUI are removed.

## Edge cases

- A user runs `luseen gui` out of habit: luseen exits 2 with the unknown-command message and suggests the closest command, as for any typo (FR-CLI-019).
- A project has `.luseen/gui/layout.json` and a lock from an older luseen: luseen ignores them and never deletes them. The user may delete the folder.
- A blocked auto-run task asked the user a question: the run's `report.md` and `luseen auto` output show the question and the `luseen auto answer` command to run (FR-AUTO-064).
- A finished run is ready to merge: its report names the run branch, which the user merges with Git or asks Claude Code to merge, instead of a Review button.
- A `/luseen:gui` skill from a plugin installed before this change runs `npx -y luseen@<old version> gui`, which still has the GUI, because the plugin pins its version. Updating the plugin removes the skill.

## Non-goals

- A replacement web or desktop app.
- Moving the canvas into the process pane. The pane stays read-only and shows the flow, as process-pane says.
- Deleting `.luseen/gui/` or `limits.json` left by an older luseen.
