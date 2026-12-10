# project-update: validation

Acceptance criteria from the user's point of view.

| ID | Covers | User need | Accepted when |
|---|---|---|---|
| VAL-UPD-001 | FR-UPD-001, FR-UPD-024 | Update only projects luseen set up, never two runs at once. | In a folder luseen didn't set up, I'm told to run `luseen` first, and nothing changes. While another luseen run is going, the update refuses. |
| VAL-UPD-002 | FR-UPD-002, FR-UPD-004 | See everything the update will do, and its cost, before it does anything. | One checklist shows the new luseen version, the skills and setup to change, the specs to refine and the cost, all ticked, and I can untick any item or group. |
| VAL-UPD-003 | FR-UPD-003 | Not be bothered when nothing is out of date. | I'm told luseen and the project are up to date, and no file changes and nothing is spent. |
| VAL-UPD-004 | FR-UPD-004, FR-UPD-023 | Run it in scripts. | With `--yes`, it runs without asking. With `--json` and no `--yes`, it refuses and changes nothing. With `--dry-run`, it only shows the plan. |
| VAL-UPD-005 | FR-UPD-005, FR-UPD-006, FR-UPD-007 | Get the newest luseen, and have it set up my project. | After I accept, the newest luseen is installed, and the skills and specs are written by that new version. |
| VAL-UPD-006 | FR-UPD-006 | Never be moved to an older luseen. | When I already have the newest luseen, or a newer one, no luseen update is offered. |
| VAL-UPD-007 | FR-UPD-005, FR-UPD-008 | Still update my project when luseen itself can't be updated. | Offline, or without permission to install, I'm told how to update luseen myself, and my skills and specs are still updated. |
| VAL-UPD-008 | FR-UPD-009, FR-UPD-010, FR-UPD-011, FR-UPD-012 | Get luseen's newest skills, agents, instructions, MCP server and hook without losing my own setup. | They're replaced with the new version's. My own text, settings, servers, hooks and the luseen files I edited stay as they were, and I'm told which ones were kept. |
| VAL-UPD-009 | FR-UPD-013, FR-UPD-014 | Get the skills and tools my project needs now, as it grows. | After I add React to a Python project, the update offers the React tools. Tools I removed aren't offered again. A problem with the skills doesn't stop the spec update. |
| VAL-UPD-010 | FR-UPD-015, FR-UPD-016 | Refine only the specs whose code changed. | Only specs that cite changed or removed files are refined. Changed files no spec covers are listed for me to spec. |
| VAL-UPD-011 | FR-UPD-017, FR-UPD-018, FR-UPD-021 | Bring specs up to date without losing my edits or breaking their IDs. | The refined specs match the code. My own wording stays unless the code contradicts it, no ID changes, and running `luseen` afterwards still protects my edits. |
| VAL-UPD-012 | FR-UPD-019, FR-UPD-020 | Never be left with a half-written spec, or overspend. | If Claude fails or I stop it, each spec is either fully refined or unchanged. Once my budget is reached, it stops and tells me what's left. |
| VAL-UPD-013 | FR-UPD-022 | Know what changed, so I can review and commit it. | The result lists each changed file by step, what was kept and why, and the cost. Nothing is committed. |
| VAL-UPD-014 | FR-UPD-025, FR-UPD-026, FR-UPD-027 | Be told in Claude Code when luseen is out of date, and update it from there. | In a conversation, I'm asked once whether to update luseen for the project, and "Update now" runs it. `/luseen:update` also runs it. |
