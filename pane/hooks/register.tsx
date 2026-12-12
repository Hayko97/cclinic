// luseen's process pane: who does each step of a change, what it produced, every QA and review round, the planning
// flow and a timeline, live beside the chat (spec: process-pane). It holds no logic of luseen's own: it runs
// `luseen process --json` when luseen's files change, and draws what that prints. It never answers anything.
import { atom, read, update } from "claude-code";
import type { EngineInterface, Register } from "claude-code";

import type {
  ChangeSnapshot,
  FlowStep,
  Pick,
  ProcessDocument,
  ProcessFlow,
  Role,
  SetUp,
  Snapshot,
  StepState,
  View,
} from "../types";

/** The luseen version this plugin was built with; the build writes it in (FR-PANE-005). */
export const LUSEEN_VERSION = "0.0.0-luseen-version";
export const PANE = "luseen";
export const COMMAND = "process";
/** FR-PANE-023: how often luseen's files are checked, and the least time between two runs of `luseen process`. */
export const CHECK_MS = 1000;
export const MIN_RUN_GAP_MS = 2000;
/** The first run may download luseen with npx. */
const RUN_TIMEOUT_MS = 120_000;
const SNAPSHOT_VERSION = 1;
/** The folders whose entries change when luseen writes its state, runs, plans or tasks. */
const WATCHED = [".luseen", ".luseen/workflow", ".luseen/workflow/events", ".luseen/plans", ".luseen/auto"];
/** A run's folder name, such as `20261212-100000` or `20261212-100000-2`; runs sort by it. */
const RUN_ID = /^\d{8}-\d{6}(-\d+)?$/;

const shape = { shape: "luseen-pane-1" };
const snapshotAtom = atom({ plugin: "luseen-pane", key: "snapshot" } as const, null, shape);
const errorAtom = atom({ plugin: "luseen-pane", key: "error" } as const, null, shape);
const viewAtom = atom({ plugin: "luseen-pane", key: "view" } as const, "change", shape);
const pickAtom = atom({ plugin: "luseen-pane", key: "pick" } as const, { kind: "current" }, shape);
const setUpAtom = atom({ plugin: "luseen-pane", key: "setUp" } as const, "unknown", shape);
const autoOpenedAtom = atom({ plugin: "luseen-pane", key: "isAutoOpened" } as const, false, shape);
const cwdAtom = atom({ plugin: "luseen-pane", key: "cwd" } as const, "", shape);

const ROLE_NAMES: Record<Role, string> = {
  pm: "PM",
  developer: "Developer",
  designer: "Designer",
  qa: "QA",
  reviewer: "Reviewer",
  devops: "DevOps",
  diagnosis: "Diagnosis",
  you: "You",
};
const STEP_NAMES: Record<string, string> = {
  spec: "Spec",
  "spec-review": "Spec review",
  implement: "Implement",
  qa: "QA",
  review: "Review",
  preview: "Preview",
  approval: "Approval",
  commit: "Commit",
  work: "Work",
  diagnosis: "Diagnosis",
  "missing-work": "Missing work",
  merge: "Merge",
};
/** FR-PANE-026: each state's mark, as `luseen process` prints it. */
export const MARKS: Record<StepState, string> = {
  passed: "✓",
  running: "●",
  waiting: "…",
  failed: "✗",
  "sent-back": "↺",
  skipped: "–",
  "not-started": "○",
};
/** FR-PANE-025: fills dark text reads on in both themes; the state is always written in words too. */
const FILLS: Record<StepState, string> = {
  passed: "#bfe8c9",
  running: "#bcd7f5",
  waiting: "#f7e3a6",
  failed: "#f5c2c0",
  "sent-back": "#f7d1a8",
  skipped: "#e3e3e3",
  "not-started": "#f4f4f4",
};

const roleNames = (roles: readonly Role[]): string => roles.map((role) => ROLE_NAMES[role]).join(", ");
const stepName = (step: string): string => STEP_NAMES[step] ?? step;
const words = (state: StepState): string => state.replace("-", " ");

// What the module keeps between checks; a reload starts them over, which only means one more run.
let lastSignature: string | undefined;
let isDirty = true;
let isRunning = false;
let lastRunAt = Number.NEGATIVE_INFINITY;

async function listed($: EngineInterface, cwd: string, folder: string): Promise<{ text: string; dirs: string[] }> {
  return $.fs.list(`${cwd}/${folder}`).then(
    (entries) => ({
      text: entries.map((entry) => `${folder}/${entry.name}:${entry.mtimeMs}`).join("|"),
      dirs: entries.filter((entry) => entry.kind === "dir").map((entry) => entry.name),
    }),
    () => ({ text: `${folder}:none`, dirs: [] }),
  );
}

/**
 * FR-PANE-023: the entries of luseen's folders and of the newest run's, with their modified times. A run's session
 * files are renamed into its `sessions/`, which changes no time in `.luseen/auto` itself.
 */
async function signature($: EngineInterface, cwd: string): Promise<string> {
  const parts = await Promise.all(WATCHED.map((folder) => listed($, cwd, folder)));
  const runs = parts[WATCHED.indexOf(".luseen/auto")]?.dirs.filter((name) => RUN_ID.test(name)) ?? [];
  const newest = runs.sort().at(-1);
  const run =
    newest === undefined
      ? []
      : await Promise.all(
          [`.luseen/auto/${newest}`, `.luseen/auto/${newest}/sessions`].map((folder) => listed($, cwd, folder)),
        );
  return [...parts, ...run].map((part) => part.text).join("\n");
}

async function isOpen($: EngineInterface): Promise<boolean> {
  return (await $.ui.panes()).some((pane) => pane.id === PANE);
}

function isSnapshot(value: unknown): value is Snapshot {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Partial<Snapshot>;
  return (
    candidate.version === SNAPSHOT_VERSION && Array.isArray(candidate.changes) && Array.isArray(candidate.timeline)
  );
}

const firstLine = (text: string): string => text.trim().split("\n")[0] ?? "";

/** FR-PANE-009, FR-PANE-028: one run of `luseen process --json`; a failure keeps the last snapshot. */
async function refresh($: EngineInterface, cwd: string): Promise<void> {
  let error: string | null = null;
  try {
    const ran = await $.process.run(["npx", "-y", `luseen@${LUSEEN_VERSION}`, "process", "--json"], {
      cwd,
      timeoutMs: RUN_TIMEOUT_MS,
    });
    if (ran.exitCode !== 0) error = firstLine(ran.stderr) || firstLine(ran.stdout) || `exit code ${ran.exitCode}`;
    else {
      let parsed: unknown;
      try {
        parsed = JSON.parse(ran.stdout);
      } catch {
        parsed = undefined;
      }
      if (isSnapshot(parsed)) await update($, snapshotAtom, () => parsed);
      else error = "luseen printed something that isn't a snapshot";
    }
  } catch (failure) {
    error = failure instanceof Error ? firstLine(failure.message) : String(failure);
  }
  await update($, errorAtom, () => error);
}

/** FR-PANE-023: runs luseen when its files changed, one run at a time and at most once every 2 seconds. */
export async function check($: EngineInterface): Promise<void> {
  if (!(await isOpen($))) return;
  if ((await read($, setUpAtom)) !== "yes") return;
  const cwd = await read($, cwdAtom);
  const now = await signature($, cwd);
  if (now !== lastSignature) {
    lastSignature = now;
    isDirty = true;
  }
  if (!isDirty || isRunning) return;
  const at = await $.clock.now();
  if (at - lastRunAt < MIN_RUN_GAP_MS) return;
  isDirty = false;
  isRunning = true;
  lastRunAt = at;
  try {
    await refresh($, cwd);
  } finally {
    isRunning = false;
  }
}

async function isSetUp($: EngineInterface, cwd: string): Promise<boolean> {
  return $.fs.stat(`${cwd}/.luseen/sdd`).then(
    (found) => found.kind === "dir",
    () => false,
  );
}

/** FR-PANE-027: opens a document with the system's own app, as no surface opens a local file from a link. */
async function openDocument($: EngineInterface, cwd: string, relative: string): Promise<void> {
  const { sysname } = await $.session.machine();
  const file = `${cwd}/${relative}`;
  const argv =
    sysname === "Darwin"
      ? ["open", file]
      : sysname === "Windows_NT"
        ? ["cmd", "/c", "start", "", file]
        : ["xdg-open", file];
  const ran = await $.process.run(argv, { cwd }).catch(() => undefined);
  if (ran === undefined || ran.exitCode !== 0) $.ui.toast(`Couldn't open ${relative}`);
}

const escapeXml = (text: string): string =>
  text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

type Node = { label: string; state: StepState; roles: Role[]; step: string; loopsBackTo: string | null };

/** One node per step, or per round of a step that has rounds. */
export function flowNodes(flow: ProcessFlow): Node[] {
  return flow.steps.flatMap((step) =>
    step.rounds.length === 0
      ? [{ label: stepName(step.step), state: step.state, roles: step.roles, step: step.step, loopsBackTo: null }]
      : step.rounds.map((round) => ({
          label: `${stepName(step.step)} ${round.round}`,
          state: round.state,
          roles: round.roles.length > 0 ? round.roles : step.roles,
          step: step.step,
          loopsBackTo: round.loopsBackTo,
        })),
  );
}

const NODE = { width: 116, height: 58, gap: 26, top: 46, pad: 8 };

/** FR-PANE-025: the flow left to right, a curved arrow back from each round that sent the work back. */
export function flowSvg(nodes: readonly Node[]): string {
  const x = (index: number): number => NODE.pad + index * (NODE.width + NODE.gap);
  const width = x(nodes.length) - NODE.gap + NODE.pad;
  const height = NODE.top + NODE.height + NODE.pad;
  const midY = NODE.top + NODE.height / 2;
  const parts: string[] = [];
  nodes.forEach((node, index) => {
    const left = x(index);
    if (index > 0)
      parts.push(
        `<line x1="${left - NODE.gap}" y1="${midY}" x2="${left - 3}" y2="${midY}" stroke="#555" marker-end="url(#a)"/>`,
      );
    parts.push(
      `<rect x="${left}" y="${NODE.top}" width="${NODE.width}" height="${NODE.height}" rx="8" fill="${FILLS[node.state]}" stroke="#555"/>`,
      `<text x="${left + 8}" y="${NODE.top + 17}" font-weight="bold">${escapeXml(node.label)}</text>`,
      `<text x="${left + 8}" y="${NODE.top + 34}">${MARKS[node.state]} ${escapeXml(words(node.state))}</text>`,
      `<text x="${left + 8}" y="${NODE.top + 50}" font-size="10">${escapeXml(roleNames(node.roles))}</text>`,
    );
    if (node.loopsBackTo !== null) {
      const target = nodes.findIndex((other) => other.step === node.loopsBackTo);
      if (target >= 0 && target < index) {
        const from = left + NODE.width / 2;
        const to = x(target) + NODE.width / 2;
        const lift = 10 + 8 * (index - target);
        parts.push(
          `<path d="M ${from} ${NODE.top} C ${from} ${NODE.top - lift}, ${to} ${NODE.top - lift}, ${to} ${NODE.top - 3}" fill="none" stroke="#b5542b" stroke-dasharray="4 3" marker-end="url(#b)"/>`,
        );
      }
    }
  });
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" font-family="sans-serif" font-size="12" fill="#1d1d1d">`,
    '<defs><marker id="a" markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto"><path d="M0,0 L8,4 L0,8 z" fill="#555"/></marker>',
    '<marker id="b" markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto"><path d="M0,0 L8,4 L0,8 z" fill="#b5542b"/></marker></defs>',
    ...parts,
    "</svg>",
  ].join("");
}

export function flowAlt(nodes: readonly Node[]): string {
  return nodes
    .map((node) => `${node.label} ${words(node.state)}${node.roles.length > 0 ? ` (${roleNames(node.roles)})` : ""}`)
    .join(" → ");
}

const PHASE_STATES: Record<string, StepState> = { done: "passed", current: "running", "not-started": "not-started" };

function chosenFlow(
  snapshot: Snapshot,
  pick: Pick,
): { title: string; change: ChangeSnapshot | null; flow: ProcessFlow | null } {
  if (pick.kind === "task") {
    const task = [
      ...snapshot.roadmaps.flatMap((roadmap) => roadmap.milestones.flatMap((m) => m.tasks)),
      ...snapshot.unassigned,
    ].find((one) => one.id === pick.id);
    if (task !== undefined)
      return { title: `Task ${task.id}: ${task.title} [${task.status}]`, change: null, flow: task.flow };
  }
  const change =
    (pick.kind === "change" ? snapshot.changes.find((one) => one.key === pick.key) : undefined) ?? snapshot.change;
  if (change === null) return { title: "", change: null, flow: null };
  const task = change.taskId === null ? "no task" : `task ${change.taskId}`;
  return {
    title: `${change.title ?? change.key} (spec ${change.spec}, ${task}): ${change.status} at ${change.step}`,
    change,
    flow: change.flow,
  };
}

export const register: Register = (on) => {
  on("session.start", async ($, e, next) => {
    const started = await next(e);
    await update($, cwdAtom, () => e.cwd);
    await $.command.register({ name: COMMAND, description: "Show luseen's process: who does each step, live" });
    const setUp: SetUp = (await isSetUp($, e.cwd)) ? "yes" : "no";
    await update($, setUpAtom, () => setUp);
    $.clock.every(CHECK_MS, () => {
      void check($);
    });
    // FR-PANE-007: opened unasked once a session, so a pane the person closed stays closed until /process.
    if (setUp === "yes" && !(await read($, autoOpenedAtom))) {
      await update($, autoOpenedAtom, () => true);
      void $.ui.open({ id: PANE, title: "luseen" });
    }
    return started;
  });

  on("command.run", { command: COMMAND }, async ($) => {
    const cwd = await read($, cwdAtom);
    const setUp: SetUp = (await isSetUp($, cwd)) ? "yes" : "no";
    await update($, setUpAtom, () => setUp);
    await $.ui.open({ id: PANE, title: "luseen" });
    isDirty = true;
    void check($);
    return { text: setUp === "yes" ? "luseen pane opened." : "luseen isn't set up in this folder." };
  }).catch(() => ({ text: "The luseen pane couldn't open." }));

  on("ui.render", { component: "Pane", requestId: PANE }, async ($, e) => {
    const elements = $.ui.resolve(e);
    const { Box, Text, Button } = elements;
    const Svg = "Svg" in elements ? elements.Svg : undefined;
    const isTerminal = e.surface === "terminal";
    const cwd = await read($, cwdAtom);
    const setUp = await read($, setUpAtom);
    const snapshot = await read($, snapshotAtom);
    const error = await read($, errorAtom);
    const view = await read($, viewAtom);
    const pick = await read($, pickAtom);

    if (setUp === "no")
      return (
        <Box flexDirection="column">
          <Text>luseen isn't set up in this folder.</Text>
          <Text dimColor>Set it up with /luseen:init, then run /process again.</Text>
        </Box>
      );

    const documentRows = (documents: readonly ProcessDocument[], prefix: string) =>
      documents.map((document) => (
        <Box flexDirection="row" key={`${prefix}:${document.label}`}>
          <Text dimColor>
            {"    "}
            {document.label}
            {document.path === null ? "" : ` — ${document.path}`}
            {document.detail === null ? "" : ` (${document.detail})`}
          </Text>
          {!isTerminal && document.path !== null && (
            <Button
              key={`open:${prefix}:${document.path}`}
              label="Open"
              onPress={() => openDocument($, cwd, document.path ?? "")}
            />
          )}
        </Box>
      ));

    const stepRows = (step: FlowStep, index: number) => (
      <Box flexDirection="column" key={`step:${index}:${step.step}`}>
        <Text>
          {MARKS[step.state]} {stepName(step.step)} — {words(step.state)}
          {step.roles.length > 0 ? ` · ${roleNames(step.roles)}` : ""}
        </Text>
        {documentRows(step.documents, `${index}`)}
        {step.rounds.map((round) => (
          <Box flexDirection="column" key={`round:${index}:${round.round}`}>
            <Text>
              {"  "}
              {MARKS[round.state]} {stepName(step.step)} {round.round} — {words(round.state)}
              {round.roles.length > 0 ? ` · ${roleNames(round.roles)}` : ""}
              {round.failures !== undefined && round.failures.length > 0 ? `: ${round.failures.join(", ")}` : ""}
              {round.findings === undefined
                ? ""
                : ` (${round.findings.blocking} blocking, ${round.findings.shouldFix} should-fix, ${round.findings.nit} nit)`}
            </Text>
            {(round.items ?? []).map((item, at) => (
              <Text dimColor key={`item:${index}:${round.round}:${at}`}>
                {"      "}
                {item.severity}: {item.text}
                {item.file === undefined ? "" : ` (${item.file}${item.line === undefined ? "" : `:${item.line}`})`}
              </Text>
            ))}
            {round.loopsBackTo !== null && (
              <Text color="yellow">
                {"  "}↺ back to {round.loopsBackTo === "spec" ? "Spec" : "Implement"}
              </Text>
            )}
          </Box>
        ))}
      </Box>
    );

    const tabs = (
      <Box flexDirection="row" gap={1}>
        {(["change", "roadmap", "timeline"] as const).map((name) => (
          <Button
            key={`view:${name}`}
            label={name === "change" ? "Change" : name === "roadmap" ? "Roadmap" : "Timeline"}
            variant={view === name ? "primary" : undefined}
            onPress={() => update($, viewAtom, () => name as View)}
          />
        ))}
      </Box>
    );

    const status =
      error === null ? null : (
        <Text color="yellow">
          {snapshot === null ? "Couldn't load: " : "Couldn't refresh: "}
          {error}
        </Text>
      );

    if (snapshot === null) return <Box flexDirection="column">{status ?? <Text dimColor>Loading luseen…</Text>}</Box>;

    const changeView = () => {
      if (snapshot.workflow === "off") return <Text dimColor>luseen's workflow is off for this project.</Text>;
      const chosen = chosenFlow(snapshot, pick);
      if (chosen.flow === null && chosen.change === null)
        return <Text dimColor>No change yet. Start one by asking Claude for a change.</Text>;
      const nodes = chosen.flow === null ? [] : flowNodes(chosen.flow);
      const others = snapshot.changes.filter(
        (change) => change.key !== chosen.change?.key && (change.status === "open" || change.status === "stopped"),
      );
      return (
        <Box flexDirection="column">
          <Text bold>{chosen.title}</Text>
          {pick.kind !== "current" && (
            <Button
              key="back"
              label="Back to the current change"
              onPress={() => update($, pickAtom, (): Pick => ({ kind: "current" }))}
            />
          )}
          {Svg !== undefined && nodes.length > 0 && <Svg source={flowSvg(nodes)} alt={flowAlt(nodes)} />}
          {chosen.flow === null ? <Text dimColor>No steps recorded yet.</Text> : chosen.flow.steps.map(stepRows)}
          {chosen.change?.waiting != null && (
            <Box flexDirection="column">
              <Text bold>Waiting for you: {firstLine(chosen.change.waiting.question)}</Text>
              <Text>Answers: {chosen.change.waiting.answers.join(" / ")}</Text>
              <Text dimColor>Answer it in the chat.</Text>
            </Box>
          )}
          {others.length > 0 && <Text dimColor>Other open changes:</Text>}
          {others.map((change) => (
            <Button
              key={`change:${change.key}`}
              label={`${change.title ?? change.key} (${change.step})`}
              onPress={() => update($, pickAtom, (): Pick => ({ kind: "change", key: change.key }))}
            />
          ))}
        </Box>
      );
    };

    const roadmapView = () => (
      <Box flexDirection="column">
        {snapshot.planning.map((plan) => {
          const nodes = plan.phases.map((phase) => ({
            label: phase.name[0]?.toUpperCase() + phase.name.slice(1),
            state: PHASE_STATES[phase.state] ?? "not-started",
            roles: (phase.name === "interview" || phase.name === "proposal" ? ["pm", "you"] : []) as Role[],
            step: phase.name,
            loopsBackTo: null,
          }));
          return (
            <Box flexDirection="column" key={`plan:${plan.id}`}>
              <Text bold>
                Planning {plan.id} ({plan.target}, {plan.status})
              </Text>
              {Svg !== undefined ? (
                <Svg source={flowSvg(nodes)} alt={flowAlt(nodes)} />
              ) : (
                <Text>{nodes.map((node) => `${MARKS[node.state]} ${node.label}`).join(" → ")}</Text>
              )}
              {(plan.waiting ?? []).map((question, at) => (
                <Text key={`plan:${plan.id}:q:${at}`}>
                  PM asks: {question.question} ({question.options.join(" / ")}). Answer it in the chat.
                </Text>
              ))}
            </Box>
          );
        })}
        {snapshot.roadmaps.length === 0 && <Text dimColor>No roadmap yet.</Text>}
        {snapshot.roadmaps.map((roadmap) => (
          <Box flexDirection="column" key={`roadmap:${roadmap.id}`}>
            <Text bold>
              Roadmap {roadmap.id}: {roadmap.title} ({roadmap.done}/{roadmap.total} done)
            </Text>
            {roadmap.milestones
              .flatMap((milestone) => milestone.tasks)
              .map((task) => (
                <Button
                  key={`task:${task.id}`}
                  label={`${task.id}. ${task.title} [${task.status}]${
                    task.now === null
                      ? ""
                      : ` ${MARKS[task.now.state]} ${stepName(task.now.step)}${task.now.role === null ? "" : ` · ${ROLE_NAMES[task.now.role]}`}`
                  }`}
                  onPress={async () => {
                    await update($, pickAtom, (): Pick => ({ kind: "task", id: task.id }));
                    await update($, viewAtom, (): View => "change");
                  }}
                />
              ))}
          </Box>
        ))}
      </Box>
    );

    const timelineView = () => (
      <Box flexDirection="column">
        {snapshot.timeline.length === 0 && <Text dimColor>Nothing recorded yet.</Text>}
        {snapshot.timeline.map((event, at) => (
          <Text key={`event:${at}`}>
            {event.at.slice(11, 19)} {ROLE_NAMES[event.role]}: {event.text}
          </Text>
        ))}
        {snapshot.omitted.events > 0 && <Text dimColor>{snapshot.omitted.events} older events left out.</Text>}
      </Box>
    );

    return (
      <Box flexDirection="column">
        {tabs}
        {status}
        {view === "change" ? changeView() : view === "roadmap" ? roadmapView() : timelineView()}
      </Box>
    );
  });
};
