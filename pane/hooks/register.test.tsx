import { expect, mock, test, type TestBody } from "claude-code/testing";
import type { On } from "claude-code";

import type { Snapshot } from "../types";

const CWD = "/project";
const RUN = "20261212-100000";
const PANE = {
  plugin: "luseen-pane",
  component: "Pane",
  requestId: "luseen",
  props: {
    title: "luseen",
    isFocused: false,
    bodyColumns: 100,
    placement: "dock",
    scroll: { offset: 0, bodyRows: 60 },
    view: {},
  },
} as const;

const SNAPSHOT: Snapshot = {
  version: 1,
  generatedAt: "2026-12-13T10:00:00.000Z",
  workflow: "on",
  change: null,
  changes: [
    {
      key: "branch-main",
      title: "Live process pane",
      taskId: null,
      spec: "process-pane",
      status: "open",
      step: "review",
      reason: null,
      waiting: {
        question: 'Approve the spec change for spec "process-pane"?\nMore',
        answers: ["Approve", "Ask for changes"],
      },
      flow: {
        source: "workflow",
        runId: null,
        steps: [
          {
            step: "spec",
            state: "passed",
            roles: ["developer", "you"],
            rounds: [],
            documents: [
              { label: "spec.md", path: ".luseen/sdd/specs/process-pane/spec.md", detail: "FR-PANE-001" },
              { label: "Review doc", path: ".luseen/reviews/process-pane/review.md", detail: null },
            ],
          },
          { step: "implement", state: "passed", roles: ["developer"], rounds: [], documents: [] },
          {
            step: "qa",
            state: "passed",
            roles: ["qa"],
            rounds: [
              {
                round: 1,
                state: "failed",
                at: null,
                roles: ["qa"],
                passed: false,
                failures: ["TC-X-001"],
                loopsBackTo: "implement",
              },
              { round: 2, state: "passed", at: null, roles: ["qa"], passed: true, failures: [], loopsBackTo: null },
            ],
            documents: [],
          },
          {
            step: "review",
            state: "running",
            roles: ["reviewer"],
            rounds: [
              {
                round: 1,
                state: "sent-back",
                at: null,
                roles: ["reviewer"],
                verdict: "changes",
                findings: { blocking: 1, shouldFix: 0, nit: 2 },
                items: [{ severity: "blocking", text: "Unchecked input", file: "src/a.ts", line: 3 }],
                loopsBackTo: "implement",
              },
              { round: 2, state: "running", at: null, roles: ["reviewer"], loopsBackTo: null },
            ],
            documents: [],
          },
          { step: "preview", state: "not-started", roles: ["devops"], rounds: [], documents: [] },
        ],
      },
    },
  ],
  roadmaps: [
    {
      id: 1,
      title: "First roadmap",
      done: 0,
      total: 1,
      milestones: [
        {
          id: 1,
          title: "M1",
          tasks: [
            {
              id: 5,
              title: "Build the pane",
              status: "in-progress",
              spec: "process-pane",
              dependsOn: [],
              now: { step: "review", state: "running", role: "reviewer" },
              flow: {
                source: "run",
                runId: "20261212-100000",
                steps: [{ step: "implement", state: "passed", roles: ["developer"], rounds: [], documents: [] }],
              },
            },
          ],
        },
      ],
    },
  ],
  unassigned: [],
  planning: [
    {
      id: "plan-1",
      target: "new-project",
      status: "open",
      summary: "A shop",
      phases: [
        { name: "interview", state: "done", startedAt: null },
        { name: "brief", state: "done", startedAt: null },
        { name: "specs", state: "current", startedAt: null },
        { name: "roadmap", state: "not-started", startedAt: null },
        { name: "design", state: "not-started", startedAt: null },
      ],
      waiting: null,
    },
  ],
  timeline: [{ at: "2026-12-13T09:59:00.000Z", role: "qa", step: "qa", text: "QA run 2 passed" }],
  omitted: { events: 0, changes: 0 },
  skippedEventLines: 0,
  problems: [],
};
SNAPSHOT.change = SNAPSHOT.changes[0] ?? null;

type World = {
  runs: string[][];
  opens: number;
  isPaneOpen: boolean;
  isSetUp: boolean;
  /** What the next runs of luseen answer, in order; the last one repeats. */
  answers: { exitCode: number; stdout: string; stderr: string }[];
  mtime: number;
  /** Whether the window is wide enough for a pane opened unasked. */
  isPlaceable: boolean;
  /** When the live run's `sessions/` last changed. */
  sessionsMtime: number;
};

function world(on: On, overrides: Partial<World> = {}): World {
  const state: World = {
    runs: [],
    opens: 0,
    isPaneOpen: true,
    isSetUp: true,
    answers: [{ exitCode: 0, stdout: JSON.stringify(SNAPSHOT), stderr: "" }],
    mtime: 1,
    isPlaceable: true,
    sessionsMtime: 1,
    ...overrides,
  };
  on("session.start", (_, e) => ({ cwd: e.cwd }));
  on("command.register", () => ({ value: { command: "process" } }));
  on("ui.open", () => {
    state.opens += 1;
    if (!state.isPlaceable) return { value: { isPlaced: false, reason: "too narrow" } };
    state.isPaneOpen = true;
    return { value: { isPlaced: true } };
  });
  on("ui.panes", () => ({
    value: state.isPaneOpen ? [{ id: "luseen", title: "luseen", isShown: true, isFocused: false, isPlaced: true }] : [],
  }));
  on("fs.stat", (_, e) =>
    state.isSetUp && e.path === `${CWD}/.luseen/sdd`
      ? { value: { kind: "dir", size: 0, mtimeMs: 0, isLink: false } }
      : { deny: "no such file" },
  );
  on("fs.list", (_, e) => {
    if (e.path === `${CWD}/.luseen/auto`)
      return { value: [{ name: RUN, kind: "dir", size: 0, mtimeMs: 1, isLink: false }] };
    const mtimeMs = e.path === `${CWD}/.luseen/auto/${RUN}/sessions` ? state.sessionsMtime : state.mtime;
    return {
      value: [{ name: `state-of-${e.path.split("/").pop() ?? ""}`, kind: "file", size: 1, mtimeMs, isLink: false }],
    };
  });
  on("process.run", (_, e) => {
    state.runs.push([...e.argv]);
    const answer = (state.answers.length > 1 ? state.answers.shift() : state.answers[0]) ?? NO_ANSWER;
    return { value: { ...answer, isStdoutTruncated: false, isStderrTruncated: false } };
  });
  on("session.machine", () => ({
    value: { sysname: "Darwin", release: "24.1.0", machine: "arm64", packageManagers: ["npm"], runtimes: ["node"] },
  }));
  return state;
}

const PROCESS_COMMAND = {
  command: "process",
  args: "",
  origin: { kind: "composer" },
  presentation: { isFullscreen: false, columns: 160 },
} as const;

const NO_ANSWER = { exitCode: 0, stdout: "", stderr: "" };

const luseenRuns = (state: World) => state.runs.filter((argv) => argv[0] === "npx");

test("TC-PANE-006: /process is registered and opens the pane, and brings it forward the second time", async ($, on) => {
  const clock = mock.clock(on);
  const state = world(on, { isPaneOpen: false });
  await $.session.start({ cwd: CWD, surface: "desktop", isInteractive: true });
  const opensAtStart = state.opens;
  await $.command.run(PROCESS_COMMAND);
  await $.command.run(PROCESS_COMMAND);
  await clock.settle();
  expect(state.opens).toBe(opensAtStart + 2);
});

test("TC-PANE-007: opened unasked once a session, and not again when the mod reloads after the person closed it", async ($, on) => {
  mock.clock(on);
  const state = world(on, { isPaneOpen: false });
  await $.session.start({ cwd: CWD, surface: "desktop", isInteractive: true });
  expect(state.opens).toBe(1);
  state.isPaneOpen = false;
  await $.session.start({ cwd: CWD, surface: "desktop", isInteractive: true });
  expect(state.opens).toBe(1);
});

test("TC-PANE-008: a folder without luseen says how to set it up and runs nothing", async ($, on) => {
  const clock = mock.clock(on);
  const state = world(on, { isSetUp: false });
  await $.session.start({ cwd: CWD, surface: "desktop", isInteractive: true });
  await $.command.run(PROCESS_COMMAND);
  await clock.advance(5000);
  const ui = await $.ui.mount({ ...PANE, surface: "desktop" });
  expect((await ui.find({ type: "Text", text: /isn't set up/ }))?.text).toContain("isn't set up");
  expect((await ui.find({ type: "Text", text: /luseen:init/ }))?.text).toContain("/luseen:init");
  expect(luseenRuns(state)).toHaveLength(0);
  await ui.unmount();
});

test("TC-PANE-034: changes on disk run luseen once, then once more 2 seconds later, never two at a time", async ($, on) => {
  const clock = mock.clock(on);
  const state = world(on);
  await $.session.start({ cwd: CWD, surface: "desktop", isInteractive: true });
  await clock.advance(1000);
  expect(luseenRuns(state)).toHaveLength(1);
  expect(luseenRuns(state)[0]).toEqual(["npx", "-y", "luseen@0.0.0-luseen-version", "process", "--json"]);
  state.mtime = 2;
  await clock.advance(1000);
  state.mtime = 3;
  await clock.advance(1000);
  expect(luseenRuns(state)).toHaveLength(2);
  state.mtime = 4;
  await clock.advance(1000);
  expect(luseenRuns(state)).toHaveLength(2);
  await clock.advance(1000);
  expect(luseenRuns(state)).toHaveLength(3);
});

test("TC-PANE-048: a session file of the live run, renamed into its sessions folder, runs luseen again", async ($, on) => {
  const clock = mock.clock(on);
  const state = world(on);
  await $.session.start({ cwd: CWD, surface: "desktop", isInteractive: true });
  await clock.advance(1000);
  expect(luseenRuns(state)).toHaveLength(1);
  state.sessionsMtime = 2;
  await clock.advance(2000);
  expect(luseenRuns(state)).toHaveLength(2);
});

test("TC-PANE-035: nothing changing on disk runs nothing after the first snapshot", async ($, on) => {
  const clock = mock.clock(on);
  const state = world(on);
  await $.session.start({ cwd: CWD, surface: "desktop", isInteractive: true });
  await clock.advance(10_000);
  expect(luseenRuns(state)).toHaveLength(1);
});

test("TC-PANE-036: a closed pane runs nothing", async ($, on) => {
  const clock = mock.clock(on);
  const state = world(on, { isPaneOpen: false, isPlaceable: false });
  await $.session.start({ cwd: CWD, surface: "desktop", isInteractive: true });
  for (let tick = 0; tick < 10; tick += 1) {
    state.mtime += 1;
    await clock.advance(1000);
  }
  expect(luseenRuns(state)).toHaveLength(0);
});

async function loaded($: Parameters<TestBody>[0], on: On, overrides: Partial<World> = {}) {
  const clock = mock.clock(on);
  const state = world(on, overrides);
  await $.session.start({ cwd: CWD, surface: "desktop", isInteractive: true });
  await clock.advance(1000);
  return { clock, state };
}

test("TC-PANE-037: opens on Change; Roadmap, a task and Timeline switch what it shows", async ($, on) => {
  await loaded($, on);
  const ui = await $.ui.mount({ ...PANE, surface: "desktop" });
  expect(await ui.find({ type: "Text", text: /Live process pane/ })).toBeDefined();
  await ui.press({ key: "view:roadmap" });
  expect(await ui.find({ type: "Text", text: /Planning plan-1/ })).toBeDefined();
  expect(await ui.find({ type: "Text", text: /Roadmap 1: First roadmap/ })).toBeDefined();
  await ui.press({ key: "task:5" });
  expect(await ui.find({ type: "Text", text: /Task 5: Build the pane/ })).toBeDefined();
  await ui.press({ key: "view:timeline" });
  expect(await ui.find({ type: "Text", text: /QA run 2 passed/ })).toBeDefined();
  await ui.unmount();
});

test("TC-PANE-038: on desktop the flow is one Svg with a node per step and round, and two arrows back", async ($, on) => {
  await loaded($, on);
  const ui = await $.ui.mount({ ...PANE, surface: "desktop" });
  const svg = await ui.find({ type: "Svg" });
  const source = String((svg?.props as { source?: string } | undefined)?.source ?? "");
  expect(source.match(/<rect /g)?.length).toBe(7);
  expect(source).toContain("QA 1");
  expect(source).toContain("sent back");
  expect(source).toContain("Reviewer");
  expect(source.match(/stroke-dasharray/g)?.length).toBe(2);
  await ui.unmount();
});

test("TC-PANE-039: on vscode the planning phases are drawn in order with their state words", async ($, on) => {
  await loaded($, on);
  const ui = await $.ui.mount({ ...PANE, surface: "vscode" });
  await ui.press({ key: "view:roadmap" });
  const svg = await ui.find({ type: "Svg" });
  const alt = String((svg?.props as { alt?: string } | undefined)?.alt ?? "");
  expect(alt).toBe(
    "Interview passed (PM, You) → Brief passed → Specs running → Roadmap not started → Design not started",
  );
  await ui.unmount();
});

test("TC-PANE-040: in the terminal, rows with marks and words, and a back row after each loop", async ($, on) => {
  await loaded($, on);
  const ui = await $.ui.mount({ ...PANE, surface: "terminal" });
  expect(await ui.find({ type: "Svg" })).toBeUndefined();
  expect((await ui.find({ type: "Text", text: /QA 1 — failed/ }))?.text).toContain("✗ QA 1 — failed · QA: TC-X-001");
  expect((await ui.find({ type: "Text", text: /Review 1 — sent back/ }))?.text).toContain("↺");
  expect((await ui.find({ type: "Text", text: /blocking: Unchecked input/ }))?.text).toContain("src/a.ts:3");
  await ui.unmount();
});

test("TC-PANE-041: documents open from desktop, show their path in the terminal, and the question is answered in the chat", async ($, on) => {
  const { state } = await loaded($, on);
  const desktop = await $.ui.mount({ ...PANE, surface: "desktop" });
  await desktop.press({ key: "open:0:.luseen/sdd/specs/process-pane/spec.md" });
  expect(state.runs.at(-1)).toEqual(["open", `${CWD}/.luseen/sdd/specs/process-pane/spec.md`]);
  expect((await desktop.find({ type: "Text", text: /Answer it in the chat/ }))?.text).toBe("Answer it in the chat.");
  expect(await desktop.find({ type: "Button", text: /^Approve$/ })).toBeUndefined();
  await desktop.unmount();
  const terminal = await $.ui.mount({ ...PANE, surface: "terminal" });
  expect((await terminal.find({ type: "Text", text: /spec\.md — / }))?.text).toContain(
    ".luseen/sdd/specs/process-pane/spec.md",
  );
  expect(await terminal.find({ type: "Button", text: /Open/ })).toBeUndefined();
  await terminal.unmount();
});

test("TC-PANE-042: a failed refresh keeps the last snapshot and says why, until a run works", async ($, on) => {
  const { clock, state } = await loaded($, on, {
    answers: [
      { exitCode: 0, stdout: JSON.stringify(SNAPSHOT), stderr: "" },
      { exitCode: 1, stdout: "", stderr: "boom\nmore" },
      { exitCode: 0, stdout: "not json", stderr: "" },
      {
        exitCode: 0,
        stdout: JSON.stringify({
          ...SNAPSHOT,
          change: { ...SNAPSHOT.change, title: "Newer" },
          changes: [{ ...SNAPSHOT.changes[0], title: "Newer" }],
        }),
        stderr: "",
      },
    ],
  });
  const ui = await $.ui.mount({ ...PANE, surface: "desktop" });
  for (const expected of [/Couldn't refresh: boom$/, /isn't a snapshot/]) {
    state.mtime += 1;
    await clock.advance(2000);
    expect(await ui.find({ type: "Text", text: expected })).toBeDefined();
    expect(await ui.find({ type: "Text", text: /Live process pane/ })).toBeDefined();
  }
  state.mtime += 1;
  await clock.advance(2000);
  expect(await ui.find({ type: "Text", text: /Couldn't refresh/ })).toBeUndefined();
  expect(await ui.find({ type: "Text", text: /Newer/ })).toBeDefined();
  await ui.unmount();
});

test("TC-PANE-043: before the first snapshot it says Loading, and draws no diagram", async ($, on) => {
  mock.clock(on);
  world(on);
  await $.session.start({ cwd: CWD, surface: "desktop", isInteractive: true });
  const ui = await $.ui.mount({ ...PANE, surface: "desktop" });
  expect((await ui.find({ type: "Text", text: /Loading/ }))?.text).toBe("Loading luseen…");
  expect(await ui.find({ type: "Svg" })).toBeUndefined();
  await ui.unmount();
});

test("TC-PANE-044: with no change and no roadmap, both views say so", async ($, on) => {
  const empty = { ...SNAPSHOT, change: null, changes: [], roadmaps: [], planning: [] };
  await loaded($, on, { answers: [{ exitCode: 0, stdout: JSON.stringify(empty), stderr: "" }] });
  const ui = await $.ui.mount({ ...PANE, surface: "terminal" });
  expect(await ui.find({ type: "Text", text: /No change yet/ })).toBeDefined();
  await ui.press({ key: "view:roadmap" });
  expect(await ui.find({ type: "Text", text: /No roadmap yet/ })).toBeDefined();
  await ui.unmount();
});
