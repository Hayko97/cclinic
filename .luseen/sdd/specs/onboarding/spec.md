# onboarding

## Goal

Install luseen once, with `npx luseen install`, so that from then on every Claude Code session, in the terminal or the Claude desktop app, follows luseen's spec-driven lifecycle without any other command. In a folder that isn't set up, the user's first prompt sets it up: an empty folder starts the PM's brief interview, and a folder with code asks once, with the estimated cost, before generating the specs. Afterwards, the project's own `AGENTS.md`, skills and MCP server take over, and the agent carries on with the user's first prompt.

The terminal setup looks and behaves like a modern onboarding CLI, such as Paperclip's `npx paperclipai onboard`: a banner, a rail of steps with spinners, and questions asked inline with arrow keys.

```
npx luseen install                       once per machine
├── checks: Node, Claude login, Git
├── default model and reasoning
├── ~/.claude.json      user-scope MCP server  luseen → npx -y luseen@<version> mcp
└── ~/.claude/CLAUDE.md marked luseen section  "call workflow_status first"

any folder, Claude Code, first prompt
└── workflow_status → setup
    ├── ready     → follow the project's AGENTS.md (unchanged)
    ├── existing  → one card with the estimate → npx -y luseen@<version> --yes → carry on with the prompt
    └── empty     → PM brief interview → README.md → specs → first roadmap → design → carry on
```

Instructions live in Markdown (`~/.claude/CLAUDE.md` before setup, the project's `AGENTS.md` and `CLAUDE.md` after). The MCP server holds state and guard rails: tasks, roadmaps, planning sessions and the steps of each change.

## Requirements

### `luseen install` and `luseen uninstall`

| ID | Requirement | Status | Evidence |
|---|---|---|---|
| FR-ONB-001 | `luseen install` must run these steps in order: the checks (FR-ONB-002), the default model (FR-ONB-003), the user-scope MCP server (FR-ONB-004), the global instructions (FR-ONB-005), and the summary (FR-ONB-007). It must accept `--yes`, `--json`, `--quiet`, `--model <model>` and `--effort <level>`, and must not use Claude usage or read the current folder. | confirmed | `user request 2026-11-28` |
| FR-ONB-002 | The checks must confirm that Node.js is 22.18 or newer, that the `claude` executable is on the `PATH`, and that `claude auth status` reports a login. A failed Node.js or `claude` check, or no login, must exit 2 before changing anything, naming the check and the fix (`npm i -g @anthropic-ai/claude-code`, `claude auth login`). A missing `git` must be a warning only. | confirmed | `user request 2026-11-28`, `src/cli/agent-checks.ts` |
| FR-ONB-003 | When no default model is saved and neither `--model` nor `--effort` is given, an interactive install must ask for the model and the reasoning level with the menus of model-selection, and save them as `luseen model` does. With a saved default, it must show it and not ask. With `--yes`, `--json` or no terminal, it must save the flags' values, or keep the saved default, or save the built-in default (Sonnet, medium) when there's none. | confirmed | `user request 2026-11-28`, `.luseen/sdd/specs/model-selection/spec.md` |
| FR-ONB-004 | The install must register the MCP server `luseen` at Claude Code's user scope, by running `claude mcp add --scope user luseen -- npx -y luseen@<version> mcp`, where `<version>` is the running luseen's version. When a user-scope `luseen` server already runs `npx -y luseen@<other version> mcp`, it must replace it (`claude mcp remove --scope user luseen`, then add). When it runs anything else, it must leave it unchanged and warn, naming the command it found. A failed `claude mcp` command must exit 1 with its output, after the steps already done. | confirmed | `user request 2026-11-28`, https://code.claude.com/docs/en/mcp |
| FR-ONB-005 | The install must write luseen's global section to `~/.claude/CLAUDE.md` (`$CLAUDE_CONFIG_DIR/CLAUDE.md` when that is set, where Claude Code reads it) between the lines `<!-- luseen:global:start -->` and `<!-- luseen:global:end -->`. It must create the file and the `~/.claude` folder when missing, append the section after one blank line when the file has none (adding none when the file already ends with a blank line), replace only the section's content when it has one, keep every other byte of the file, and write atomically. | confirmed | `user request 2026-11-28` |
| FR-ONB-006 | The global section must tell the agent: at the start of every conversation, before acting on the first prompt, call luseen's `workflow_status`; when `setup` is `ready`, follow the project's `AGENTS.md` lifecycle; when it is `existing` or `empty`, follow FR-ONB-016 to FR-ONB-019 and then carry on with the first prompt (FR-ONB-020); when luseen's tools aren't available, tell the user once that luseen's MCP server isn't connected and that `npx luseen install` or `/mcp` fixes it, and then work as asked. It must be at most 60 lines, and must say that the project's own `AGENTS.md` takes precedence once it exists. | confirmed | `user request 2026-11-28` |
| FR-ONB-007 | The summary must list what the install added or found unchanged (model, MCP server, global section, each with its path), and the next step: "Open any folder in Claude Code or the Claude desktop app, and type what you want to build." With `--json`, the command must print one JSON object, `{ "status": "installed", "model", "effort", "mcpServer": "added" \| "updated" \| "unchanged" \| "foreign", "globalSection": "added" \| "updated" \| "unchanged", "path" }`, and nothing else on stdout. | confirmed | `user request 2026-11-28` |
| FR-ONB-008 | Running `luseen install` again with nothing to change must change no file, report each item as unchanged, and exit 0. | confirmed | `user request 2026-11-28` |
| FR-ONB-009 | `luseen uninstall` must ask "Remove luseen from Claude Code? Projects keep their own setup." (default no) unless `--yes` is given, and must refuse with exit 2 under `--json` without `--yes`. On yes, it must remove luseen's section and the blank line before it from `~/.claude/CLAUDE.md`, keeping the rest of the file (a file that had no final newline keeps one), and must remove the user-scope `luseen` server only when it runs `npx -y luseen@<any version> mcp`. It must change no project, and must report what it removed. With nothing to remove, it must say so and exit 0. | confirmed | `user request 2026-11-28` |
| FR-ONB-010 | `luseen doctor` must also report whether luseen is installed for Claude Code: the global section's presence and the user-scope `luseen` server's command, each as ok or a warning naming `npx luseen install`. | confirmed | `user request 2026-11-28` |

### Terminal look

| ID | Requirement | Status | Evidence |
|---|---|---|---|
| FR-ONB-011 | In an interactive terminal (stderr is a TTY) without `--json` or `--quiet`, `luseen install`, `luseen uninstall`, `luseen` (generation) and a terminal new-project session must render their progress with `@clack/prompts`: an intro line `luseen <version>` with the command's title, one rail entry per step, a spinner with the step's name and elapsed seconds while a step runs, ended by its result line (done, warning or error), and an outro with the next step. | confirmed | `user request 2026-11-28`, `npx paperclipai onboard` |
| FR-ONB-012 | Every question these flows ask (confirmations, model and reasoning menus, the empty-folder start of cli-commands FR-CLI-040, the environment and design offers) must be a `@clack/prompts` `confirm`, `select` or `text`, answered with the arrow keys and Enter, keeping the question's text, choices, recommended choice (first, with the hint "recommended") and default as today. | confirmed | `user request 2026-11-28` |
| FR-ONB-013 | Ctrl+C or Escape at any question must show "Cancelled." on the rail, keep the steps already done, write nothing more, and exit 130. | confirmed | `user request 2026-11-28`, `src/core/errors.ts:99` |
| FR-ONB-014 | Without an interactive terminal, or with `--json` or `--quiet`, the output must stay as today: plain progress lines on stderr (none under `--quiet`), results on stdout, no spinner, no rail characters and no ANSI codes when colour is off (cli-commands FR-CLI-011). | confirmed | `user request 2026-11-28`, `.luseen/sdd/specs/cli-commands/spec.md` FR-CLI-006, FR-CLI-011 |
| FR-ONB-015 | In a terminal planning or new-project session, the PM's waiting questions (roadmap-planning FR-PLAN-066) must be asked one at a time as a `select` (a `multiselect` for `multiSelect`), each option with its label and its description as the hint, the recommended one first, followed by "Other" (which then asks a `text`) and "Write a message instead" (which ends the questions without answers and asks a `text` for the message, as FR-PLAN-063 says). | confirmed | `user request 2026-11-28`, `.luseen/sdd/specs/roadmap-planning/spec.md` FR-PLAN-066 |

### First prompt in Claude Code

| ID | Requirement | Status | Evidence |
|---|---|---|---|
| FR-ONB-016 | In a folder with no `.luseen/sdd`, `workflow_status` must return `setup`: `empty` when file discovery finds no files to analyse (roadmap-planning FR-PLAN-047), or `existing` with the number of files and the estimated cost of generation, as `luseen --dry-run --json` reports them. While a new project's setup is open (FR-ONB-019), it must return `setup: "new-project"` with the planning session's ID and its next step, and say to call `plan_resume`, unless another place holds the setup (FR-ONB-019). In a set-up folder it must return `setup: "ready"`, and the rest of its reply as today. In the user's home folder or a filesystem root, it must return `setup: "none"`, saying to work without luseen, without scanning or estimating the folder and offering no other tool. The estimate must run without an API key or provider choice in its environment, so no project file is sent anywhere before the user agrees; when it fails, the card must be asked without the file count and cost. For `existing`, the reply must be `ask-user` with one question card: "Set up luseen for this project? It adds <k> Claude Code tools for its stack, then reads <n> files and uses about <cost> of your Claude usage to write its specs.", where `<k>` is the size of the recommended toolkit (claude-toolkit FR-TOOL-004) and `<cost>` is the estimated dollars, or the estimated tokens with a Claude subscription, which has no per-token price, with the answers "Set it up", "Set it up without the toolkit" and "Not now" (claude-toolkit FR-TOOL-018). | confirmed | `user request 2026-11-28`, `.luseen/sdd/specs/mcp-server/spec.md` FR-MCP-003, FR-MCP-059 |
| FR-ONB-017 | After "Set it up", the reply must tell the agent to run `npx -y luseen@<version> --yes` in the project root with its shell, in the background when its tool allows it, report its progress lines to the user, and then call `workflow_status` again. After "Not now", it must tell the agent to work on the prompt without luseen's lifecycle and not ask again in this conversation. | confirmed | `user request 2026-11-28` |
| FR-ONB-018 | When the folder becomes set up while the server runs, the server must offer the full tool set of mcp-server FR-MCP-007 and send `notifications/tools/list_changed`, so the session needs no restart. | confirmed | `user request 2026-11-28`, MCP specification `tools/list_changed` |
| FR-ONB-019 | For `setup: "empty"`, the reply must tell the agent to act as luseen's PM and start a new-project session: call `plan_begin` with the target `new-project`, which must create a new-project session (roadmap-planning FR-PLAN-048) linked to this Claude session and return the interview instructions of FR-PLAN-049. The agent must interview the user with its question tool, propose the brief with `brief_propose`, and get it approved through the same question flow as `plan_propose` from Claude Code (FR-PLAN-045). On approval, luseen must write `README.md` and `docs/` (FR-PLAN-051), and the reply must tell the agent to run `npx -y luseen@<version> --yes --no-design --no-environment`, then propose the first roadmap with `plan_propose`, which luseen must save at once (FR-PLAN-053), then, when the brief has screens, run `npx -y luseen@<version> design --yes` and call `plan_resume` with `designDone: true` (only that ends the design phase, so a status call during the design run never skips it), and finally show the summary of FR-PLAN-055. Only `brief_propose`, `plan_propose` and `plan_resume`, from the Claude Code session that holds the setup, may move it on; `workflow_status` must only describe the next step, and while the terminal, the GUI or another Claude Code conversation holds the setup it must say the setup is running there and change nothing. Each step must move the session's phase as FR-PLAN-048 says, so `plan_resume` continues a stopped setup and returns its next step. A second `plan_begin` for a new project must be refused while one is open, naming it. | confirmed | `user request 2026-11-28`, `.luseen/sdd/specs/roadmap-planning/spec.md` FR-PLAN-047 to FR-PLAN-061 |
| FR-ONB-020 | After an `existing` or `empty` setup finishes, the global section must tell the agent to carry on with the user's first prompt through the project's lifecycle without asking the user to repeat it; after a new-project setup whose first prompt only described the project, to offer to start the roadmap's first open task. | confirmed | `user request 2026-11-28` |
| FR-ONB-021 | In a folder with no `.luseen/sdd`, `luseen mcp` must offer `workflow_status` and, only while the folder is empty or a new project's setup is open (so a stopped setup can be resumed), `plan_begin` (target `new-project` only), `plan_resume`, `plan_status`, `plan_suggest`, `plan_propose` and `brief_propose` for that session; not `plan_ask`, since in Claude Code the PM asks with its own question tool (roadmap-planning FR-PLAN-027). It must not offer the workflow or task tools until the folder is set up. | confirmed | `user request 2026-11-28`, `.luseen/sdd/specs/mcp-server/spec.md` FR-MCP-003 |
| FR-ONB-022 | `README.md` and `SETUP_FLOW.md` must start their setup with `npx luseen install`, then "open a folder in Claude Code and type what you want to build", before the per-project and plugin paths. | confirmed | `user request 2026-11-28` |

## Edge cases

- A user-scope `luseen` server and a project `.mcp.json` `luseen` server: Claude Code uses the project's, so a set-up project behaves as today.
- The project hook (mcp-server FR-MCP-044) is written during setup, mid-session. Until Claude Code reloads its settings, questions fall back to MCP elicitation, as FR-MCP-059 allows.
- `~/.claude/CLAUDE.md` is a symlink: it's written through the link, never replaced by a file.
- The user edits text inside luseen's section: a later install replaces it, and says so.
- `claude` is installed but the user's PATH in the desktop app differs: the server's `npx` command fails, and `/mcp` shows it as failed; FR-ONB-006 makes the agent say so.
- A folder that is empty except for `.git`: it counts as empty (file-discovery FR-DISC-015).
- The user answers "Not now", then later asks to set up luseen: the agent runs the `existing` path.
- Generation stops at a usage limit: the agent reports it, and running the same command again continues from the cache (spec-analysis).
- `luseen install` from `npx` with no global install: the server and section still point to `npx -y luseen@<version>`, so nothing depends on a global install.

## Non-goals

- A global hook in `~/.claude/settings.json`; the section and the server are enough.
- Codex, Cursor and other agents' global setup; they keep the per-project install.
- Changing the plugin to ship an MCP server or hook (claude-plugin FR-PLUG-004, FR-PLUG-005).
- A full-screen terminal UI (Ink).
- Setting up luseen without asking in a folder with code.
