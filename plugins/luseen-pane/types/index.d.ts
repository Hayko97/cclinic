// The process pane's state, and the snapshot `luseen process --json` prints (spec: process-pane).

export type StepState = "not-started" | "running" | "waiting" | "passed" | "sent-back" | "failed" | "skipped";
export type Role = "pm" | "developer" | "designer" | "qa" | "reviewer" | "devops" | "diagnosis" | "you";

export type ProcessDocument = { label: string; path: string | null; detail: string | null };

export type FlowRound = {
  round: number;
  state: StepState;
  at: string | null;
  roles: Role[];
  passed?: boolean;
  failures?: string[];
  verdict?: string;
  findings?: { blocking: number; shouldFix: number; nit: number };
  items?: { severity: string; text: string; file?: string; line?: number }[];
  loopsBackTo: "implement" | "spec" | null;
};

export type FlowStep = {
  step: string;
  state: StepState;
  roles: Role[];
  rounds: FlowRound[];
  documents: ProcessDocument[];
};

export type ProcessFlow = { source: "workflow" | "run"; runId: string | null; steps: FlowStep[] };

export type ChangeSnapshot = {
  key: string;
  title: string | null;
  taskId: number | null;
  spec: string;
  status: string;
  step: string;
  reason: string | null;
  waiting: { question: string; answers: string[] } | null;
  flow: ProcessFlow | null;
};

export type TaskSnapshot = {
  id: number;
  title: string;
  status: string;
  spec: string | null;
  dependsOn: number[];
  now: { step: string; state: StepState; role: Role | null } | null;
  flow: ProcessFlow | null;
};

export type Snapshot = {
  version: 1;
  generatedAt: string;
  workflow: "on" | "off";
  change: ChangeSnapshot | null;
  changes: ChangeSnapshot[];
  roadmaps: {
    id: number;
    title: string;
    done: number;
    total: number;
    milestones: { id: number; title: string; tasks: TaskSnapshot[] }[];
  }[];
  unassigned: TaskSnapshot[];
  planning: {
    id: string;
    target: string;
    status: string;
    summary: string;
    phases: { name: string; state: "done" | "current" | "not-started"; startedAt: string | null }[];
    waiting: { question: string; options: string[] }[] | null;
  }[];
  timeline: { at: string; role: Role; step: string; text: string }[];
  omitted: { events: number; changes: number };
  skippedEventLines: number;
  problems: string[];
};

export type View = "change" | "roadmap" | "timeline";
/** What the Change view shows: the snapshot's first change, another change by key, or a task by ID. */
export type Pick = { kind: "current" } | { kind: "change"; key: string } | { kind: "task"; id: number };
export type SetUp = "unknown" | "yes" | "no";

declare module "claude-code" {
  interface PluginState {
    "luseen-pane": {
      snapshot: Shaped<Snapshot | null>;
      error: Shaped<string | null>;
      view: Shaped<View>;
      pick: Shaped<Pick>;
      setUp: Shaped<SetUp>;
      /** FR-PANE-007: opened unasked once this session, so it isn't opened unasked again. */
      isAutoOpened: Shaped<boolean>;
      cwd: Shaped<string>;
    };
  }
}
