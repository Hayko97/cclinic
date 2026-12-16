# How automated mode works with `luseen`

How `luseen auto` hands a whole roadmap to a team of Claude CLI agents that build it with no human in the loop, and what you get back when it finishes.

Source of truth: the automated-mode spec in [`.luseen/sdd/specs/automated-mode/`](.luseen/sdd/specs/automated-mode/spec.md), roadmap planning in [`.luseen/sdd/specs/roadmap-planning/`](.luseen/sdd/specs/roadmap-planning/spec.md), and task storage in [`.luseen/sdd/specs/task-tracking/`](.luseen/sdd/specs/task-tracking/spec.md). For how roadmaps are planned, see [PLANNING_FLOW.md](PLANNING_FLOW.md). For the normal, human-approved lifecycle, see [DEVELOPMENT_FLOW.md](DEVELOPMENT_FLOW.md). To watch a run from Claude Code, see [section 12](#12-watching-a-run).

---

## 1. The big picture

You plan a roadmap with the PM agent, then hand it to `luseen auto`. Developer, PM and QA agents build each task on their own branches. You get a notification and a report, and you decide whether to merge.

```mermaid
flowchart LR
    P([luseen plan]) --> R[(Roadmap in<br/>.luseen/tasks.db)]
    R --> A[luseen auto<br/>--roadmap id]
    A --> T[Agents build tasks<br/>in dependency order]
    T --> B[Run branch<br/>luseen/auto/run-id/run]
    B --> N([Notification<br/>+ report.md])
    N --> M{You review<br/>and merge}
```

Automated mode only runs a **whole roadmap**. It never pushes, never opens pull requests, and never touches your checked-out branch.

---

## 2. Before you start

```mermaid
flowchart LR
    S1[1. Plan a roadmap<br/>luseen plan] --> S2[2. Check it<br/>luseen tasks roadmaps]
    S2 --> S3[3. Commit skills<br/>and specs]
    S3 --> S4[4. Run it<br/>luseen auto]
```

1. **Plan a roadmap.** Only the PM agent creates roadmaps: run `luseen plan`, answer its questions, and approve its proposal. `luseen plan --roadmap <id>` adds to an existing one.
2. **Pick it.** `luseen tasks roadmaps` lists them; `luseen tasks roadmap show <id>` shows one with its milestones, tasks and dependencies.
3. **Commit.** Agents work from the last commit, in their own worktrees. Commit the luseen skills (`.agents/skills/`, `.claude/skills/`) and your specs, or the agents won't see them.
4. **Run it:**

```bash
luseen auto --roadmap 1
```

### Options

| Option                     | Meaning                                                                                                                                            | Default        |
| -------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- | -------------- |
| `--roadmap <id>`           | The roadmap to run. Without it, a menu (TTY only)                                                                                                  | menu           |
| `--developers <n>`         | Tasks worked on at the same time, 1 to 8                                                                                                           | 2              |
| `-m, --model` / `--effort` | Model and effort for every agent                                                                                                                   | Claude's own   |
| `--timeout-minutes <n>`    | Time limit for each agent call                                                                                                                     | 30             |
| `--max-attempts <n>`       | Failed attempts at a task before it asks you, 1 to 50                                                                                              | 8              |
| `--keep-going`             | Work until every task is done or you stop it: pick up new and reopened tasks, retry blocked ones once something changed, wait through usage limits | off            |
| `-y, --yes`                | Skip the confirmation (needed with no TTY)                                                                                                         |                |
| `--json`                   | Print one JSON result on stdout                                                                                                                    |                |
| `-C, --dir <path>`         | Run on another project                                                                                                                             | current folder |

---

## 3. Checks before anything starts

Each failed check exits 2, says how to fix it, and changes nothing.

```mermaid
flowchart TD
    S([luseen auto]) --> C1{Claude CLI<br/>installed?}
    C1 -- yes --> C2{Git repo with<br/>a commit?}
    C2 -- yes --> C3{No uncommitted changes<br/>to tracked files?}
    C3 -- yes --> C4{Skills committed?}
    C4 -- yes --> C5{No other run<br/>going?}
    C5 -- yes --> C6{Tasks to run?<br/>open or blocked}
    C6 -- yes --> C7{No dependency<br/>cycle?}
    C7 -- yes --> Plan[Show the plan<br/>and ask to confirm]
    C1 & C2 & C3 & C4 & C5 & C6 & C7 -- no --> X([Exit 2, nothing changed])
```

- New untracked files are fine, and so are changes to `.luseen/tasks.db`, which luseen updates itself.
- Only one run may work on a project at a time. A lock left by a crashed run is replaced.

### Which tasks run

| Task status   | What happens                                                                                                                                       |
| ------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `open`        | Runs                                                                                                                                               |
| `blocked`     | Runs again from the start, on a new branch                                                                                                         |
| `done`        | Left alone; counts as a finished dependency                                                                                                        |
| `in-progress` | Skipped and reported while someone works on it by hand (an open workflow change). Otherwise taken back as `open` and run, and listed as taken back |

A task that depends on a task that's neither `done` nor in this run is reported as blocked before the run starts, along with everything that depends on it.

### The plan you confirm

```text
Roadmap #1: Launch
Run branch: luseen/auto/20261109-080503/run
Developers: 2

Tasks in run order:
  #1 Lock an account after 5 failed logins
  #2 Email the user when locked (after #1)
  #3 Show login history

Won't run:
  #5: Blocked by task #4, which is open

? Start the automated run? (y/N)
```

---

## 4. The team

| Role             | Runs as                                       | Can                                                                                                                     |
| ---------------- | --------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| **Orchestrator** | luseen itself, no LLM                         | Picks tasks, makes every branch, commit and merge, updates `tasks.db`, enforces limits, writes the report, notifies you |
| **Developer**    | `claude -p` in the task's worktree            | Writes the spec, then the code and tests; fixes what QA or the PM reports                                               |
| **PM**           | A separate `claude -p`, read-only             | Approves or sends back the spec, then the finished work                                                                 |
| **QA**           | A separate `claude -p` in the task's worktree | Tests the change against the spec with `test-spec`, including end-to-end tests                                          |
| **DevOps**       | `claude -p` in a DevOps task's worktree       | Sets up what the project needs to build, test and run, following `local-env`, in place of the developer                 |
| **Diagnosis**    | A separate `claude -p`, read-only             | Finds why a failed attempt failed, with evidence from its logs, and says how to fix it                                  |

Every agent runs with `--permission-mode dontAsk`, `--safe-mode` and its own `--session-id`, recorded in `.luseen/auto/<run-id>/sessions/`, so the process pane can show which agent works on each step. Developer, DevOps and QA agents may run any shell command in their worktree, including chained and piped commands and read-only Git such as `git status` and `git diff`, and write only inside it. No agent may run a Git command that changes the repository or its settings (such as `commit`, `push`, `reset`, `checkout` or `branch`), run `sudo`, or read `.env` and other secret files. The PM and the diagnosis can only read files (Read, Glob, Grep). Only luseen commits.

---

## 5. One task, step by step

```mermaid
flowchart TD
    St([Task starts<br/>status: in-progress]) --> WT[New worktree on<br/>branch .../task-N]
    WT --> D1[Developer: spec<br/>refine-spec or create-spec]
    D1 --> PM1{PM: spec review}
    PM1 -- refine + feedback --> D1
    PM1 -- approve --> D2[Developer: implement<br/>implement-spec + write-code]
    D2 --> QA{QA: test-spec<br/>incl. end-to-end}
    QA -- fail + failures --> D3[Developer: fix]
    D3 --> QA
    QA -- pass --> PM2{PM: implementation<br/>review of diff + QA result}
    PM2 -- changes + feedback --> D4[Developer: fix]
    D4 --> QA
    PM2 -- approve + requirement IDs --> C[luseen commits<br/>to the task branch]
    C --> M[luseen merges into<br/>the run branch, --no-ff]
    M --> Dn([status: done])
```

- Code is never written before the PM approves the spec.
- The commit message is `#<id> <title>`, followed by the requirement IDs the PM reported.
- A step whose agent couldn't do its work (it crashed, timed out, gave no valid verdict, or Claude Code denied it a command) runs again without counting a round, up to 3 times in a row. After that it counts as a rejected round, with the reason and any denied commands saved. An agent stopped by Claude's usage limit never counts.

### Limits per attempt

| Stage                    | Max rounds |
| ------------------------ | ---------- |
| PM spec review           | 3          |
| QA run                   | 3          |
| PM implementation review | 3          |

When a limit is reached without approval or a pass, or the merge conflicts, the attempt fails.

### When an attempt fails

```mermaid
flowchart TD
    F([Attempt fails]) --> W[Work kept as a WIP commit<br/>on the attempt's branch]
    W --> D{Diagnosis: why?}
    D -- environment or dependency --> PM[PM adds a DevOps or developer task<br/>to the milestone, or names an existing one]
    PM --> Wait[Task waits for it] --> N
    D -- spec, implementation, tests, permissions --> N[New attempt from the run branch,<br/>on .../task-N-attempt-K, fix first]
    D -- the attempt limit, 8 by default, is reached --> U([Needs you: blocked, with a question])
    D -- luseen's own limits 3 times in a row --> L([Blocked as a luseen problem, nothing asked])
```

- The diagnosis gets the attempt's step logs, its agents' transcripts, the denied commands, the diff and the spec, and returns the cause, the evidence quoted from the logs, and the fix. It's saved, redacted and cut to 2,000 characters, in `run.json`, its log and the report.
- Each new attempt's developer gets every earlier diagnosis, and does the latest fix first. A `spec` cause goes through the PM's spec review again.
- A task is attempted up to `--max-attempts` times (8 by default), whatever the causes: the same cause again, a diagnosis that says it needs you, no valid diagnosis, or a PM that can't add the missing work all lead to a new attempt. Only at the limit does it ask you. A missing secret or an open decision gets a placeholder, a mock or the most reasonable choice meanwhile. At the limit, the PM answers the question in your place first, and the task gets new attempts with that answer; you can still answer it yourself with `luseen auto answer`, and your answer replaces the PM's. It asks you only when 3 PM answers didn't help.
- When luseen's own settings or limits stop it 3 times in a row at the same step, it's `blocked` as a luseen problem, and you're asked nothing, since you can't change luseen.
- The PM may add at most 3 tasks for a failing task in a run, and 1 more for a task it added. Added tasks are marked as added by the run, for that task, in `tasks.db`.

---

## 6. Many developers at once

Up to `--developers` tasks run at the same time. A task starts only when every task it depends on is `done`. Ready tasks start in roadmap order: milestone position, then task ID.

```mermaid
gantt
    dateFormat X
    axisFormat %s
    section Developer 1
    #1 Lock account         :t1, 0, 4
    #2 Email when locked (after #1) :t2, 4, 7
    section Developer 2
    #3 Login history        :t3, 0, 5
    #4 Export history (after #3) :t4, 5, 8
```

Each task branches from the run branch's tip **when it starts**, so it already contains the work of the tasks it depends on. Merges into the run branch happen one at a time.

### When a task needs you

```mermaid
flowchart LR
    T1[#1 needs you] -.-> T2[#2 depends on #1<br/>waiting]
    T2 -.-> T3[#3 depends on #2<br/>waiting]
    T4[#4 independent] --> Ok([keeps running])
```

A task needs you only after it has failed `--max-attempts` attempts (8 by default). It's `blocked` in `tasks.db`, with its question in `run.json`. Everything that depends on it, directly or not, waits for it and is reported as waiting, not failed. Other tasks carry on. The run's output and `report.md` show the question and the command that answers it:

```bash
luseen auto answer 2 "Use a mock payment provider for now"
```

It uses no Claude, and prints `Sent your answer to task #2 (run <run-id>).`. When you answer while the run is going, the task gets a new attempt with your answer. The answer is saved as `.luseen/auto/<run-id>/answers/task-<id>.json`; an answer saved after the run ended is used by the next run, which continues it.

---

## 7. Branches and files

```mermaid
gitGraph
    commit id: "your HEAD"
    branch "luseen/auto/<run-id>/run"
    branch "luseen/auto/<run-id>/task-1"
    commit id: "#1 Lock account"
    checkout "luseen/auto/<run-id>/run"
    merge "luseen/auto/<run-id>/task-1"
    branch "luseen/auto/<run-id>/task-2"
    commit id: "#2 Email when locked"
    checkout "luseen/auto/<run-id>/run"
    merge "luseen/auto/<run-id>/task-2"
```

| What          | Where                                                                   |
| ------------- | ----------------------------------------------------------------------- |
| Run branch    | `luseen/auto/<run-id>/run`, from your `HEAD`                            |
| Task branch   | `luseen/auto/<run-id>/task-<id>`, kept after the run                    |
| Task worktree | `.luseen/auto/<run-id>/worktrees/task-<id>`, removed when the task ends |
| Run state     | `.luseen/auto/<run-id>/run.json`, updated after every step              |
| Agent logs    | `.luseen/auto/<run-id>/logs/`                                           |
| Report        | `.luseen/auto/<run-id>/report.md`                                       |

- The run ID is the UTC start time, `YYYYMMDD-HHMMSS`, with a suffix if it's taken.
- Your branch, index and working tree are never changed, apart from `.luseen/tasks.db` and `.luseen/auto/`. `/.luseen/auto/` is added to `.git/info/exclude`, so worktrees don't show in `git status`.
- luseen's own commits and merges use `--no-verify`, so your commit hooks don't reject its messages. They still run when you merge the run branch yourself.
- Secrets are redacted from `run.json` and the logs.

### Merge conflicts

If a task branch conflicts with the run branch, luseen aborts the merge, leaves the run branch as it was, keeps the task branch, and fails the attempt with the conflicting files as the reason.

### Earlier runs

Before any task starts, luseen merges the branches of earlier runs that `HEAD` doesn't have, oldest first, each run's work only once (a run another one already brought in comes in through it), so a run always builds on what earlier runs made, even if you didn't merge them. When one conflicts, a developer agent resolves the conflicts in its own worktree, keeping both sides, QA runs the checks, and luseen commits the merge. After 3 failed attempts, that earlier run is left out, with the reason in the report, and the run goes on.

### Unfinished work

A failed attempt, or a stopped task, keeps its work on its own task branch, in a commit marked `(WIP)`. Its worktree is removed. Unapproved work never reaches the run branch.

---

## 8. Claude's usage limits and time

There is no dollar budget. A run uses your Claude plan, and stops cleanly at the plan's usage limit.

```mermaid
flowchart TD
    N([Next agent call]) --> B{Has Claude said<br/>a usage limit is reached?}
    B -- no --> Run[Start it]
    B -- yes --> Stop[Start no new agents<br/>let running ones finish]
    Stop --> Open[Unfinished tasks<br/>back to open]
    Open --> End([Outcome: limit-reached,<br/>with when it resets])
```

- To see a limit coming before a run hits it, check your plan's use in Claude Code's own usage view.
- Each agent call stops after `--timeout-minutes` (default 30).

---

## 9. Ctrl+C or SIGTERM

luseen stops every agent, commits nothing unapproved to the run branch, sets in-progress tasks back to `open`, removes the worktrees, keeps the branches, writes the report with outcome `interrupted`, notifies you, and exits 130 (Ctrl+C) or 143 (SIGTERM).

A run isn't resumed in place. Continue it with a new run: run `luseen auto --roadmap <id>` again, with the same options. It picks up the tasks that are still `open` or `blocked`.

---

## 10. When it finishes

### Task statuses in `tasks.db`

```mermaid
stateDiagram-v2
    [*] --> open: luseen plan
    open --> in_progress: task starts
    blocked --> in_progress: next run
    in_progress --> done: merged into run branch
    in_progress --> blocked: needs your answer
    blocked --> in_progress: answered during the run
    in_progress --> open: waits for an added task, usage limit reached, or interrupted
```

### Outcome, exit code and notification

| Outcome         | When                                  | Exit code |
| --------------- | ------------------------------------- | --------- |
| `completed`     | Every selected task is `done`         | 0         |
| `partial`       | Some tasks are blocked or skipped     | 1         |
| `needs-you`     | Some tasks wait for your answer       | 1         |
| `limit-reached` | Claude's plan usage limit was reached | 1         |
| `interrupted`   | Ctrl+C or SIGTERM                     | 130 / 143 |
| —               | A usage or precondition error         | 2         |

You get a desktop notification for any outcome, such as **"luseen: Launch — Run partial: 2 done, 1 blocked."** It uses `osascript` on macOS, `notify-send` on Linux, and otherwise a terminal bell and a printed message.

With `--json`, stdout is one JSON document with the outcome, the run branch, the report path and each task's result.

### The report

`.luseen/auto/<run-id>/report.md` lists:

- first, a "Needs you" section, when tasks wait for you: each with its question, the diagnoses that led to it, its attempts, its latest branch, its logs folder, the tasks waiting for it, and the `luseen auto answer <task-id> "<answer>"` command that answers it;
- the roadmap, run branch and outcome;
- each task with its result, attempts, branch and rounds;
- every failed attempt with its diagnosis, and any command luseen's own settings wrongly denied;
- why each blocked task stopped;
- for `limit-reached`, when Claude's usage limit resets;
- tasks skipped because they were `in-progress`;
- how to review and merge the run branch.

---

## 11. Reviewing and merging

Nothing reaches your branch until you merge it:

```bash
cat .luseen/auto/<run-id>/report.md
git log --oneline luseen/auto/<run-id>/run
git diff HEAD...luseen/auto/<run-id>/run
git merge luseen/auto/<run-id>/run
```

Or ask Claude Code to review and merge the run branch the report names.

For a blocked task, inspect its branch `luseen/auto/<run-id>/task-<id>`, fix it yourself through the normal [development flow](DEVELOPMENT_FLOW.md), or run `luseen auto` again to retry it.

---

## 12. Watching a run

Start, stop and continue a run in the terminal. Watch it in Claude Code's process pane.

```mermaid
flowchart LR
    S[Start:<br/>luseen auto --roadmap id] --> W[Watch: the process pane<br/>or luseen process]
    W --> A[Answer a blocked task:<br/>luseen auto answer]
    W --> X[Stop: Ctrl+C]
    X --> C[Continue: run<br/>luseen auto --roadmap id again]
```

- The process pane (plugin `luseen-pane`, `/process` in Claude Code) shows each task of the roadmap, the step it's at, and the agent working on it. Runs show there whichever terminal started them. It only reads: it never starts, stops or answers anything.
- `luseen process` prints the same in a terminal.
- A blocked task's question is answered with `luseen auto answer <task-id> "<answer>"`, while the run is going or after it ended.
- Ctrl+C stops the run. Running `luseen auto --roadmap <id>` again continues it.
- Past runs are in `.luseen/auto/<run-id>/`, each with its `report.md` and agent logs.

---

## 13. Commands you can run yourself

| Command                                           | What it does                                        |
| ------------------------------------------------- | --------------------------------------------------- |
| `luseen plan`                                     | Plan a new roadmap with the PM agent                |
| `luseen plan --roadmap <id>`                      | Add to an existing roadmap                          |
| `luseen plan --task`                              | Plan one task, standalone or in a roadmap           |
| `luseen tasks roadmaps`                           | List roadmaps with their status and task counts     |
| `luseen tasks roadmap show <id>`                  | One roadmap with milestones, tasks and dependencies |
| `luseen tasks depend <id> --on <id>` / `undepend` | Add or remove a dependency                          |
| `luseen auto --roadmap <id>`                      | Run a roadmap with agents                           |
| `luseen auto --roadmap <id> --dry-run`            | Show the plan only, without starting anything       |
| `luseen auto answer <task-id> "<answer>"`         | Answer a blocked task's question                    |
| `luseen process`                                  | Show the run's tasks, steps and agents              |

## 14. Rules to remember

- Only the PM agent creates roadmaps, and auto mode only runs roadmaps.
- No spec is implemented before the PM approves it, and no task is merged before QA passes and the PM approves.
- Only luseen commits and merges, and only on `luseen/auto/<run-id>/` branches. Nothing is pushed.
- Each stage gets at most 3 rounds per attempt. A failed attempt is diagnosed, and the next one acts on the diagnosis; a task stops only to ask you something an agent can't answer.
- Claude's usage limit stops a run cleanly, and you continue it once the limit resets.
- You decide what gets merged into your branch.
