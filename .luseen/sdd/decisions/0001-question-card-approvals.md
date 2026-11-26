# 0001: Approvals answered with Claude's question card, checked by a hook

- Status: accepted (task #47, 2026-11-27); points 2 and 3 simplified in task #48 to reuse luseen's existing hook
- Spec: [mcp-server](../specs/mcp-server/spec.md), FR-MCP-028, FR-MCP-029, FR-MCP-044, FR-MCP-045, FR-MCP-053 to FR-MCP-058
- Next: task #48 (gates), task #49 (plugin hook)

## Context

luseen's approvals (G1 spec, G5 implementation, G6 commit) are asked by the MCP server through MCP elicitation, or `luseen approve` when the host can't show it (FR-MCP-028, FR-MCP-029). No tool input counts as an approval, so the agent can't approve its own work. Users want every question as Claude's question card (`AskUserQuestion`). With a card, the agent asks and then tells luseen what was picked, so luseen needs proof that the user picked it.

## What we found (Claude Code CLI 2.1.332, macOS, 2026-11-27)

Checked in a real session with a temporary `PostToolUse` hook on `AskUserQuestion` that saved its stdin, and by reading the session's transcript.

| Question | Finding |
|---|---|
| Does a `PostToolUse` hook on `AskUserQuestion` fire? | Yes, once per card, after the user answers and before the model continues. |
| What does it get? | `session_id`, `transcript_path`, `cwd`, `tool_use_id`, `prompt_id`, `permission_mode`, `tool_input` and `tool_response`. Both hold `questions` (header, question, options with label and description, multiSelect), `answers` (a map from question text to the label picked, or the user's own text) and `annotations` (the user's notes per question). |
| Is the answer in the transcript too? | Yes. The `tool_result` entry has a structured `toolUseResult` with the same `questions` and `answers`, plus `sessionId` and `entrypoint` (`cli`). |
| Can the agent fake the answer by sending `answers` in its call? | No, in the interactive CLI. A card sent with `answers` pre-filled ("Ask for changes") was still shown to the user. The hook and the transcript got the user's real pick ("I can see it"), not the pre-filled one. |
| Can the agent fake it another way? | It could write a fake record file itself, with its file or shell tools, because the hook and the agent run as the same user. No secret can be kept from it on the same machine. |

Not checked (open questions): the Claude desktop app, claude.ai/code cloud sessions, `claude -p` and the Agent SDK (where `AskUserQuestion` may be unavailable or answered by the host program), and `bypassPermissions` mode.

## Decision

1. **The card is the first choice in Claude Code.** At G1, G5 and G6 in manual mode, when the client is Claude Code, `workflow_advance` doesn't ask by elicitation. It returns `ask-user` with the exact card to show: header, the FR-MCP-054 to FR-MCP-056 question text, and the FR-MCP-057 labels and descriptions as options, recommended first. It records the question as waiting, with the time it was asked.
2. **luseen's hook records each answer.** luseen's existing hook (FR-MCP-044) also runs on `AskUserQuestion`: its matcher becomes `mcp__luseen__.*|AskUserQuestion`. One entry and one command (`npx luseen session-link`) in the user's settings, not two. For a card, the command records the user's pick on the change's waiting question, in the same place where an answer from `luseen approve` goes, with the card's `tool_use_id` and the session. Notes come from `annotations`. It never blocks the session, and it gives up after `SESSION_LINK_TIMEOUT_MS`.
3. **Only a matching answer counts.** The hook records an answer only when the card's question has exactly the waiting question's text, the question was asked by card and has no answer yet, and the session is linked to this change (FR-MCP-045). The picked label is turned back into the answer value (FR-MCP-057). Text the user typed instead of an option counts as `refine` at G1 and `request changes` at G5, with the text as notes. At G6 it isn't an answer, so the question is asked again. A waiting question holds one answer, which is cleared once applied, so no card answer counts twice.
4. **The transcript is a second check.** The server also requires the record's `toolUseId` to appear in the linked session's transcript as an `AskUserQuestion` result with the same answer. A fake therefore has to change two files, one of them outside the project.
5. **Agents may not write the answers folder.** The installed `.claude/settings.json` denies `Edit(.luseen/workflow/**)`. The `AGENTS.md` rule that agents never answer for the user stays (FR-INSTR-037).
6. **Fallbacks stay.** A host without `AskUserQuestion` still gets MCP elicitation (FR-MCP-028), then `luseen approve` (FR-MCP-029). Auto mode is unchanged: the PM agent answers.

## Alternatives

| Option | Why not |
|---|---|
| Trust the agent's report of the card answer | Simple, but nothing stops an agent from approving its own work, which FR-MCP-028 forbids. |
| Card, then luseen's elicitation to confirm | Safe, but the user is asked twice for every approval. |
| Read only the transcript, no hook | No install needed (the session-link hook already gives `transcript_path`). But it depends on Claude Code's transcript format and on the transcript being written before the next tool call; neither is a documented contract. Kept as the second check instead. |
| A signed record (HMAC) | A key the hook can read, the agent can read too, so signing adds nothing on one machine. |

## Consequences

- In Claude Code, every approval is a card with a plain label per answer, and the user is asked once.
- Approvals are as safe as the agent's file permissions. An agent that bypasses the deny rule with the shell, and also changes Claude Code's transcript, could still fake one. That needs deliberate tampering, so the risk is accepted, as it was for the `.env` rules (automated-mode FR-AUTO-017).
- New: the wider hook matcher, the card mode, the transcript check and the deny rule (task #48, FR-MCP-059 to FR-MCP-063); the plugin's hook (task #49).
- If Claude Code changes the hook's input (`tool_response.answers`), approvals fall back to elicitation, and `luseen doctor` should say why.
