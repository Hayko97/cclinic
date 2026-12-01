# mcp-server: validation

Acceptance criteria from the user's point of view.

| ID | Covers | User need | Accepted when |
|---|---|---|---|
| VAL-MCP-001 | FR-MCP-001, FR-MCP-002, FR-MCP-003 | The server starts by itself and fails clearly | Opening the project in Claude Code starts the server with no command from me; a wrong option or a project without luseen docs tells me how to set it up instead of a broken session |
| VAL-MCP-002 | FR-MCP-004, FR-MCP-005 | Setting it up takes nothing extra | Running `luseen` adds the server to `.mcp.json` without touching my other servers, and shows me what to add for Codex |
| VAL-MCP-003 | FR-MCP-006 | The new dependency is justified and contained | The MCP library is listed with its reason, and only one part of luseen uses it |
| VAL-MCP-004 | FR-MCP-007, FR-MCP-008, FR-MCP-016 | The agent has the tools it needs, and bad calls do no harm | The agent sees the listed tools and resources, and a tool called with wrong input explains what's wrong and changes nothing |
| VAL-MCP-005 | FR-MCP-009, FR-MCP-038 | The agent always knows where the work stands | After `/clear` or a new session, the agent carries on from the same step, with the same counts and approvals |
| VAL-MCP-006 | FR-MCP-010 | Each change starts in the right place | A feature or bug starts at the spec, a refactor starts at implementation, and a second change can't start while one is open |
| VAL-MCP-007 | FR-MCP-011, FR-MCP-012, FR-MCP-013 | Tasks are tracked without the agent remembering to | Tasks look the same as with `luseen tasks`, the next ready task is found for me, a task an auto run holds can't be taken, and a task is done only when I approve the change |
| VAL-MCP-008 | FR-MCP-014 | QA gets what it needs to test independently | A separate QA agent gets the spec, its test cases and the changed files in one call |
| VAL-MCP-009 | FR-MCP-015 | I can check an auto run from my coding tool | Asking the agent about the auto run shows its progress, task by task, and its cost, and changes nothing |
| VAL-MCP-010 | FR-MCP-017, FR-MCP-027 | Steps can't be skipped or done out of order | The agent can't start coding before the spec is approved or reach approval before QA and review, and a wrong spec can be sent back for approval again |
| VAL-MCP-011 | FR-MCP-018 | I decide on the spec exactly as today | I'm asked to approve, refine or get a review doc; refine sends my notes to the agent; after a review doc I'm asked only approve or refine |
| VAL-MCP-012 | FR-MCP-019, FR-MCP-020 | QA can't loop forever | After 3 failing QA runs the agent stops and reports, and goes on only if I agree |
| VAL-MCP-013 | FR-MCP-021, FR-MCP-022 | Code is reviewed before I see it, and fixes are tested | I only reach the preview after a review approves the change, every review fix is tested again, and review stops after 3 rounds |
| VAL-MCP-014 | FR-MCP-023 | I always get a preview, or know why not | Before I approve, the project's local environment is started and I get a link, or I'm told why it couldn't start |
| VAL-MCP-015 | FR-MCP-024 | My approval or change request is acted on | Approving marks the task done; requesting changes sends my notes to the agent and the change goes through QA and review again |
| VAL-MCP-016 | FR-MCP-025, FR-MCP-040 | Nothing is committed without me | The change is committed only if I say yes, only its own files are included, luseen itself never commits or pushes, and it changes only its own state files |
| VAL-MCP-017 | FR-MCP-026 | Only I can skip a step | A step is skipped only when I confirm it, and the skip is recorded |
| VAL-MCP-018 | FR-MCP-028, FR-MCP-029, FR-MCP-030 | The agent can't approve for me | Approval questions come to me, not the agent; if my tool can't show them I answer in a terminal, which an agent can't do; every decision is recorded with who made it |
| VAL-MCP-019 | FR-MCP-031, FR-MCP-034 | Auto runs still get approved, by the PM agent | In an auto run, the PM agent approves the spec and the finished change, no preview is needed, and nobody is asked |
| VAL-MCP-020 | FR-MCP-032, FR-MCP-033 | Auto runs are tested and reviewed independently | The developer agent can't report its own QA or review; separate QA and reviewer agents do it |
| VAL-MCP-021 | FR-MCP-035, FR-MCP-036, FR-MCP-037 | Auto runs stay within limits | A task that can't get approved, tested or reviewed within 3 rounds is blocked with the reason, bad agent replies count as rejections, and no new agent starts once Claude's usage limit is reached, without blocking the task |
| VAL-MCP-022 | FR-MCP-039 | Secrets don't leak into saved state | No secret appears in the workflow state, feedback or logs |
| VAL-MCP-023 | FR-MCP-041 | The new state doesn't disturb luseen | Cleaning keeps the workflow state, and it never changes analysis or generated docs |
| VAL-MCP-024 | FR-MCP-042 | Adding the server doesn't cost me a re-analysis | After luseen adds itself to `.mcp.json`, running `luseen` again doesn't treat the project as changed |
| VAL-MCP-025 | FR-MCP-043 | A change I stop doesn't block my next one | After QA stops a change and I choose not to continue, the agent can start a new change right away, and my task is left as it was |
| VAL-MCP-026 | FR-MCP-044, FR-MCP-045 | The Claude Code sessions I work on a change in are linked to it without extra steps | After I use luseen's tools in a Claude Code session, that session is listed on the change's task or spec, and my session is never slowed or broken by it |
| VAL-MCP-027 | FR-MCP-007, FR-MCP-040, FR-MCP-045, FR-MCP-046 | I can plan a roadmap with the PM inside Claude Code, and it's saved only when I approve | The PM skill uses luseen's planning tools, my Claude Code session is linked to the planning session, and only an approved proposal reaches my roadmap |
| VAL-MCP-028 | FR-MCP-047 | When QA finds a bug, it's fixed before QA runs again, and I'm not asked about it | After a failed QA run, the developer fixes what QA reported and QA runs again on its own, until it passes or the 3rd run fails; I'm asked nothing in between |
| VAL-MCP-029 | FR-MCP-048 | The PM can hand me its brief to approve | The brief the PM writes appears for me to approve, and nothing is written to my project until I do |
| VAL-MCP-030 | FR-MCP-010, FR-MCP-049, FR-MCP-050, FR-MCP-051, FR-MCP-052 | An old change never blocks my next one for no reason | A change whose work I already committed is closed by itself; any other open change is shown to me with a question to end it, and every "still open" message tells me how to get past it |
| VAL-MCP-031 | FR-MCP-053, FR-MCP-054, FR-MCP-055, FR-MCP-056, FR-MCP-058 | When I'm asked to approve, I can see what I'm approving | The spec question names the requirements added, changed and removed and where to read them; the implementation question shows QA, review and preview results; the commit question lists the files; each includes the agent's summary, or says there is none |
| VAL-MCP-032 | FR-MCP-057 | I know what each answer does before I pick it | Every answer, in Claude, the terminal and the GUI, has a plain label and says what happens next |
| VAL-MCP-033 | FR-MCP-059, FR-MCP-060, FR-MCP-061 | In Claude Code, I answer every approval with a question card | Each approval, skip, resume or open-change question appears as a Claude card with plain labels, and my pick moves the change on |
| VAL-MCP-034 | FR-MCP-061, FR-MCP-062, FR-MCP-063 | The agent still can't approve for me | Only a pick I made on the card in a session working on the change counts; an answer the agent makes up, or one not in Claude Code's transcript, is refused |
| VAL-MCP-035 | FR-MCP-064, FR-MCP-065, FR-MCP-066 | When I come back, I see what's uncommitted and which work it belongs to | At the start of a session, the agent tells me each change or task with uncommitted work, how far it got (QA, review, approval) and how many files, and which files belong to no change; a change I ended without committing is still listed until its files are committed |
| VAL-MCP-036 | FR-MCP-050, FR-MCP-056, FR-MCP-068 | A commit holds only the change I approved | The commit question lists only this change's files and says how many other uncommitted files stay out; the commit made contains only those files |
| VAL-MCP-037 | FR-MCP-051, FR-MCP-067 | Starting new work never loses the old work | When I start something new while a change has uncommitted files, I'm asked whether to commit them first, save them as a task, leave them, or keep the change open |
| VAL-MCP-038 | FR-MCP-010, FR-MCP-069, FR-MCP-070, FR-MCP-072 | Work I approve in Claude Code shows up as a task | After I approve a spec change I asked for in a prompt, the board shows a task for it, in progress, which is marked done when I approve the implementation |
| VAL-MCP-039 | FR-MCP-071 | A task keeps up with what I approved | When I approve a spec change for a planned task, the task's description records what the approved change covers, and its title and place in the roadmap stay |
| VAL-MCP-040 | FR-MCP-073 | Unfinished work isn't lost | A change I stop before committing leaves its task open on the board |
| VAL-MCP-041 | FR-MCP-003 | The server is useful before setup | In a folder that isn't set up, the agent learns whether it's empty or has code, and how to set it up in the same conversation |
| VAL-MCP-042 | FR-MCP-074 | Updating luseen doesn't break a session still running the older version | An older luseen server still reads a change started by the newer one, until the change uses a new field |
