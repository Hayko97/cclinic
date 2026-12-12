# process-pane: validation

Acceptance criteria from the user's point of view.

| ID | Covers | User need | Accepted when |
|---|---|---|---|
| VAL-PANE-001 | FR-PANE-001, FR-PANE-002, FR-PANE-003, FR-PANE-005 | I can add the pane from luseen's marketplace | After `/plugin install luseen-pane@luseen`, the plugin loads with no error and runs the luseen version it was built with |
| VAL-PANE-002 | FR-PANE-004 | The main plugin stays fit for Anthropic's directory | The `luseen` plugin still has no hooks after this change |
| VAL-PANE-003 | FR-PANE-006, FR-PANE-007, FR-PANE-008 | The pane is there when I work, and easy to bring back | In a set-up project the pane opens beside the chat on a wide enough window, `/process` reopens it, and in a folder without luseen it tells me how to set luseen up |
| VAL-PANE-004 | FR-PANE-010, FR-PANE-011, FR-PANE-013, FR-PANE-025, FR-PANE-026 | I see which agent does what for my change | The pane shows my change's steps in order, each with its state in words and the agents who did it (such as QA or Reviewer), as a diagram in the desktop app and as rows in the terminal |
| VAL-PANE-005 | FR-PANE-012, FR-PANE-021 | I see every QA and review round and why work went back | Each QA and review run shows as its own step with its result, the failed tests or findings, and an arrow back to Implement when it sent the work back |
| VAL-PANE-006 | FR-PANE-014, FR-PANE-027 | I can see and open what each step produced | Each step lists its documents (spec files with the changed requirement IDs, the review doc, the preview, the commit), and I can open the files from the pane in the desktop app |
| VAL-PANE-007 | FR-PANE-015, FR-PANE-016, FR-PANE-022, FR-PANE-024 | I see how a roadmap is planned and where each task is | The Roadmap view shows the PM's planning phases (interview, brief, specs, roadmap, design) and each task with its current step and agent, and picking a task shows its flow |
| VAL-PANE-008 | FR-PANE-017, FR-PANE-019, FR-PANE-020 | Nothing the agents do is hidden | The Timeline lists who did what and when in my change, including QA hand-offs, reviews, my answers and the commit |
| VAL-PANE-009 | FR-PANE-023 | The pane stays current without me doing anything | When an agent moves to the next step, the pane shows it within 4 seconds, and when the pane is closed nothing runs |
| VAL-PANE-010 | FR-PANE-027 | The pane never acts for me | A waiting question shows in the pane with "Answer it in the chat", and nothing in the pane answers it |
| VAL-PANE-011 | FR-PANE-009, FR-PANE-018, FR-PANE-028 | The pane keeps working when something goes wrong | If luseen can't refresh, I still see the last picture and a one-line error, and a very long history doesn't break the pane |
