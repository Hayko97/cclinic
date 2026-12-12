# luseen-pane

A live pane beside the Claude Code chat that shows how luseen's agents work on your project:

- **Change:** each step of the current change (spec, implement, QA, review, preview, approval, commit), who does it (PM, Developer, Designer, QA, Reviewer, DevOps or you), every QA and review round with the loops back to the developer, and what each step produced (spec files with the changed requirement IDs, the review doc, the preview and the commit).
- **Roadmap:** the PM's planning flow, and each task's current step and agent. Pick a task to see its steps.
- **Timeline:** who did what, and when.

It opens by itself in a project set up with luseen, when the window is wide enough; `/process` opens it again. It only reads: questions are answered in the chat.

It needs the `luseen` plugin or luseen from npm in the project, and runs `npx luseen process --json` at its own version whenever luseen's files change.

Install: `/plugin marketplace add luseen-repository-slug`, then `/plugin install luseen-pane@luseen`.
