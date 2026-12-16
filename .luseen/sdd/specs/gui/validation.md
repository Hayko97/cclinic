# gui: validation

Acceptance criteria from the user's point of view. VAL-GUI-001 to VAL-GUI-034 were retired with the GUI on 2026-12-14.

| ID | Covers | User need | Accepted when |
|---|---|---|---|
| VAL-GUI-035 | FR-GUI-114, FR-GUI-115, FR-GUI-116, FR-GUI-117 | luseen is one tool that works inside Claude Code and the terminal, not a separate app | `luseen gui` isn't a command, no help or skill mentions a GUI, and installing luseen downloads no GUI or browser files |
| VAL-GUI-036 | FR-GUI-118 | Nothing sends me to a GUI that doesn't exist | Every question, reply and document tells me to answer in Claude Code or run a `luseen` command, never to open a GUI |
| VAL-GUI-037 | FR-GUI-119 | Removing the GUI doesn't touch my files | luseen leaves an old `.luseen/gui/` folder alone and writes nothing new there |
| VAL-GUI-038 | FR-GUI-120 | The process pane in Claude Code still works the same | The pane and `luseen process` show the same steps, agents and roadmaps as before the removal |
