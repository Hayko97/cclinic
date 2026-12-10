# project-update

## Goal

Keep a project that luseen already set up up to date, with one command, `luseen update`, and one card. It runs in this order:

1. **luseen itself:** update to the newest luseen on npm.
2. **Skills and setup:** refresh luseen's own files (skills, agents, `AGENTS.md`/`CLAUDE.md` sections, MCP server, hook), and set up the Claude Code toolkit for the project's stack as it is now ([claude-toolkit](../claude-toolkit/spec.md)).
3. **Specs:** refine the specs whose code changed since luseen last looked at it, in place, keeping every hand edit.

Today a project falls behind: `luseen doctor` only says a newer version exists, `luseen skills` refreshes only the skills, re-running `luseen` refuses when a spec was edited by hand, and `luseen --force` replaces the whole `.luseen/sdd` folder, hand edits included.

```
luseen update
  ├─ plan (no Claude): npm version · stale luseen files · toolkit gaps · changed code → affected specs, cost
  ├─ one card, everything preselected (--yes accepts)
  ├─ 1. self-update   npm install -g luseen@<latest>, then the new version runs steps 2–3
  ├─ 2. skills        luseen files + toolkit for the stack
  └─ 3. specs         refine-spec per affected spec, in place
```

## Requirements

| ID | Requirement | Status | Evidence |
|---|---|---|---|
| FR-UPD-001 | luseen must have a command `luseen update [path]` (default `.`). When `<path>/.luseen/sdd/manifest.json` doesn't exist, it must exit 2 with "This project isn't set up. Run: luseen" and change nothing. | docs-only | `user request 2026-12-09` |
| FR-UPD-002 | Before asking anything, the update must make a plan without Claude, listing what each step would do: the running and newest luseen versions (FR-UPD-005); each luseen file that differs from what the running version writes (FR-UPD-009 to FR-UPD-012); the toolkit entries to add or update (FR-UPD-013); and the changed, added and removed analysed files, the specs they affect, and the estimated Claude cost (FR-UPD-015, FR-UPD-016). | docs-only | `user request 2026-12-09` |
| FR-UPD-003 | When the plan is empty, the update must print "luseen and this project are up to date.", change no file, make no Claude call, and exit 0. | docs-only | `user request 2026-12-09` |
| FR-UPD-004 | Otherwise it must ask once, with a checklist grouped as "luseen <current> → <latest>", "Skills and setup (<n>)" and "Specs (<n> to refine, about $<cost>)", each item ticked. Space toggles an item, `a` toggles a group, and Enter accepts. `--yes` must accept the plan as it is without asking. `--json` without `--yes` must exit 2 and change nothing. Declining or deselecting everything must change nothing and exit 0. | docs-only | `user request 2026-12-09`, `.luseen/sdd/specs/claude-toolkit/spec.md` FR-TOOL-011 |
| FR-UPD-005 | The newest version must be read from `<registry>/luseen/latest`, where `<registry>` is the `npm_config_registry` environment variable when set, and `https://registry.npmjs.org` otherwise. It must time out after the doctor's version-check limit. When it can't be read, the self-update group must be left out, with "Couldn't check for a newer luseen", and the update must continue. | docs-only | `src/cli/other-commands.ts:109-133` |
| FR-UPD-006 | The self-update must be offered only when the newest version is higher than the running one by semantic-version order. It must never offer a downgrade, or the same version. | docs-only | `user request 2026-12-09` |
| FR-UPD-007 | When the self-update is accepted, the update must install the new version: with `npm install -g luseen@<latest>` when the running luseen is a global npm install, and with no install when it runs from `npx`. It must then run the accepted steps 2 and 3 with the new version, as `npx -y luseen@<latest> update <path> --no-self-update --yes` limited to the accepted items, so the files written are the new version's. The new version's result must be the command's result. | docs-only | `user request 2026-12-09` |
| FR-UPD-008 | When the install fails (non-zero exit, no permission, or offline), the update must warn with npm's last error line and "Run: npm install -g luseen@<latest>", then carry on with steps 2 and 3 using the running version. The exit code must not change because of this warning. | docs-only | `user request 2026-12-09` |
| FR-UPD-009 | Step 2 must refresh luseen's skills and agents with the rules of `luseen skills` (agent-skills): it must not touch files that are already current, must keep and report luseen files that were edited by hand unless `--force` is given, and must never touch files that luseen didn't write. | docs-only | `src/adapters/storage/skill-installer.ts:152`, `src/cli/other-commands.ts:345` |
| FR-UPD-010 | Step 2 must replace luseen's marked sections in `AGENTS.md` and `CLAUDE.md` with the running version's, and leave all text outside the markers byte for byte unchanged. | docs-only | `src/core/agent-skills.ts:805` |
| FR-UPD-011 | Step 2 must bring the project's `luseen` entry in `.mcp.json` and its session-link hook in `.claude/settings.json` up to date with mcp-server FR-MCP-004 and FR-MCP-044. It must keep every other server, setting and hook, and keep a `luseen` entry or hook that differs from luseen's own, reporting it. | docs-only | `.luseen/sdd/specs/mcp-server/spec.md` FR-MCP-004, FR-MCP-044 |
| FR-UPD-012 | When luseen is installed for Claude Code (onboarding FR-ONB-004, FR-ONB-005), step 2 must update the user-scope `luseen` server's command to `npx -y luseen@<version> mcp` and the global section to the running version's. When luseen isn't installed for Claude Code, step 2 must not install it, and the result must say "Run: npx luseen install". | docs-only | `src/adapters/llm/claude-code-setup.ts:69-118`, `.luseen/sdd/specs/onboarding/spec.md` FR-ONB-004 |
| FR-UPD-013 | Step 2 must set up the Claude Code toolkit for the stack the project has now, with claude-toolkit's detection (FR-TOOL-003). It must offer each recommended entry that isn't in `.luseen/toolkit.json`, unless the user removed it (FR-TOOL-009). It must also update each installed entry whose catalogue content changed, but only when its file is unchanged since luseen wrote it. An entry that was edited must be kept and reported. A project with no `.luseen/toolkit.json` must be offered the full recommended toolkit. | docs-only | `user request 2026-12-09` ("refine should also setup skills"), `.luseen/sdd/specs/claude-toolkit/spec.md` FR-TOOL-003, FR-TOOL-009 |
| FR-UPD-014 | Step 2 must run before step 3. A failure in step 2 must be reported and must not stop step 3. | docs-only | `user request 2026-12-09`, `.luseen/sdd/specs/agent-skills/spec.md` FR-SKILL-007 |
| FR-UPD-015 | The changed files must be found with file discovery's rules, by comparing each analysed file's SHA-256 with the baseline. The baseline is `.luseen/update.json`'s `analysedFiles` when that file exists, and `manifest.json`'s `analysedFiles` otherwise. A file counts as changed when its hash differs, added when it isn't in the baseline, and removed when it's in the baseline but not found. | docs-only | `.luseen/sdd/manifest.json` `analysedFiles`, `src/adapters/storage/document-store.ts:22` |
| FR-UPD-016 | A spec is affected when its `spec.md`, `validation.md` or `verification.md` cites a changed or removed file's path. A changed or added file that no spec cites is "not covered by a spec". When nothing changed, the specs group must be left out, with "Specs: up to date". | docs-only | `user request 2026-12-09` |
| FR-UPD-017 | Step 3 must refine each accepted spec with one Claude call, through the provider and model of llm-providers and model-selection (including `--model` and `--effort`). The call must follow the `refine-spec` skill's rules and receive the spec's three files and the changed files' current content and git diff. It may change only that spec's three files. | docs-only | `.agents/skills/refine-spec/SKILL.md`, `.luseen/sdd/specs/llm-providers/spec.md` |
| FR-UPD-018 | A refined spec must keep every existing ID and must not reuse a retired one. Every requirement must still have at least one VAL and one TC. Text written by hand must be kept unless the changed code contradicts it. A spec whose refined files fail these checks must be left unchanged and reported as failed. | docs-only | `.agents/skills/create-spec/SKILL.md` (Rules), `.luseen/sdd/manifest.json` `retiredIds` |
| FR-UPD-019 | Each spec's three files must be written together or not at all. When Claude fails or the user interrupts, the spec in progress must be left unchanged, the specs already refined must be kept, and the command must exit 1 when any spec failed. | docs-only | `src/adapters/storage/document-store.ts:90` |
| FR-UPD-020 | Step 3 must stop starting new specs once `--max-budget-usd` is reached, and must list the specs it didn't refine. | docs-only | `.luseen/sdd/specs/cli-commands/spec.md` (`--max-budget-usd`) |
| FR-UPD-021 | The update must never regenerate or replace `.luseen/sdd`, and must never change `manifest.json`. That way the hand-edit check of spec-output FR-OUT-009 still protects every spec it refined. Once step 3 finishes, it must write `.luseen/update.json` with the luseen version, the time, and each analysed file's hash, keeping the old hash of each file whose spec failed or wasn't refined. | docs-only | `.luseen/sdd/specs/spec-output/spec.md` FR-OUT-009 |
| FR-UPD-022 | The result must list, by step, what changed (with paths), what was kept and why, the spec files changed for the user to review, the files not covered by a spec (with "Use create-spec to spec them"), and the Claude cost. `--json` must print the same as JSON on stdout. The update must never commit or stage anything. | docs-only | `user request 2026-12-09` |
| FR-UPD-023 | `luseen update` must accept `--yes`, `--json`, `--quiet`, `--dry-run` (plan only: no install, no file write, no Claude call), `--force`, `--no-self-update`, `--no-skills` (skips step 2), `--no-specs` (skips step 3), `-m/--model`, `--effort` and `--max-budget-usd`. | docs-only | `src/cli/main.ts:100-160` |
| FR-UPD-024 | The update must take the project's run lock, so it refuses, like generation does, while another luseen run holds it. | docs-only | `src/adapters/storage/document-store.ts:218` |
| FR-UPD-025 | In a project that is set up, `workflow_status` must include `update: { "running", "latest", "project" }` when npm has a higher version than the running one, or when the project was last set up or updated by an older version (`update.json`'s version, otherwise `manifest.json`'s). The npm check must be cached for 24 hours in luseen's user config folder, and an offline check must leave the field out. | docs-only | `user request 2026-12-09` ("additional option in luseen") |
| FR-UPD-026 | luseen's `AGENTS.md` and global sections must tell the agent: when `workflow_status` returns `update`, ask once per conversation, on a card, "Update luseen for this project?", with "Update now" (it runs `npx -y luseen@latest update --yes` in the project root and reports the result) and "Not now". After that, it carries on with the prompt. | docs-only | `user request 2026-12-09`, `.luseen/sdd/specs/agent-instructions/spec.md` |
| FR-UPD-027 | The Claude Code plugin must have a `/luseen:update` command that runs `npx -y luseen@latest update` in the project root and shows its plan and result. | docs-only | `.luseen/sdd/specs/claude-plugin/spec.md` |

## Edge cases

- The project's `.luseen/sdd` has hand edits: the update still runs, and never refuses because of them (the edits are why it refines in place).
- The project is set up by a newer luseen than the one running: no self-update, and luseen files are reported as "newer than this luseen", not downgraded.
- A file was renamed: the old path counts as removed and the new one as added. Specs that cite the old path are affected.
- An analysed file is now excluded (for example by `.luseenignore`): it counts as removed.
- The running luseen is installed by a manager other than npm (pnpm, yarn, Homebrew, Volta): see open questions. Until then, the install is treated as failed (FR-UPD-008), with the manual command.
- `npm install -g` needs `sudo`: luseen never runs `sudo`. It is the failure path (FR-UPD-008).
- The new version's handoff (`npx -y luseen@<latest>`) fails to start: the running version does steps 2 and 3, and the result warns.
- claude-toolkit isn't built yet: the toolkit part of step 2 is left out of the plan, without an error.
- No git repository: the changed files' diffs are left out, and their content is sent alone.

## Non-goals

- Creating new specs automatically for files no spec covers. They are listed for `create-spec`.
- Committing, staging or pushing.
- Updating other npm packages, or the project's own dependencies.
- Removing toolkit entries the stack no longer needs. They are listed as "no longer recommended" and kept.
- A GUI button for the update.
- Updating luseen automatically without asking (beyond `--yes`).
