/** `luseen enable` and `luseen disable` through the built binary (spec: cli-commands FR-CLI-041, FR-CLI-042). */
import { spawnSync } from "node:child_process";
import { readFileSync, symlinkSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { openTaskStore } from "../../src/adapters/storage/task-store.js";
import { openWorkflowStore } from "../../src/adapters/storage/workflow-store.js";
import { beginChange, stateKey } from "../../src/core/workflow.js";
import { makeTempFolder, writeProject } from "../support/helpers.js";

const REPO = fileURLToPath(new URL("../..", import.meta.url));

function luseen(...args: string[]) {
  const home = makeTempFolder();
  const bin = makeTempFolder();
  symlinkSync(process.execPath, path.join(bin, "node"));
  const result = spawnSync(process.execPath, [path.join(REPO, "bin/luseen.js"), ...args], {
    cwd: makeTempFolder(),
    encoding: "utf8",
    env: { PATH: bin, HOME: home, XDG_CONFIG_HOME: path.join(home, "c") },
    input: "",
  });
  return { code: result.status, stdout: result.stdout, stderr: result.stderr };
}

function setUpProject(): string {
  const root = makeTempFolder();
  writeProject(root, { ".luseen/sdd/README.md": "# SDD\n" });
  return root;
}

const settings = (root: string) => readFileSync(path.join(root, ".luseen/settings.json"), "utf8");

describe("luseen enable and disable", () => {
  it("TC-CLI-088: disable, disable again and enable --json, with no prompt", () => {
    const root = setUpProject();
    const first = luseen("disable", "-C", root);
    expect(first).toMatchObject({ code: 0 });
    expect(first.stdout).toContain("The workflow is off for this project.");
    const second = luseen("disable", "-C", root);
    expect(second).toMatchObject({ code: 0 });
    expect(second.stdout).toContain("already off");
    const third = luseen("enable", "-C", root, "--json");
    expect(third.code).toBe(0);
    expect(JSON.parse(third.stdout)).toMatchObject({ status: "success", workflow: "on", isChanged: true });
    expect(JSON.parse(settings(root))).toEqual({ workflow: "on" });
  });

  it("TC-CLI-089: a folder without luseen exits 2; invalid settings exit 1 and stay as they were", () => {
    const empty = makeTempFolder();
    const notSetUp = luseen("disable", "-C", empty);
    expect(notSetUp.code).toBe(2);
    expect(notSetUp.stderr).toContain("Set it up first");
    const root = setUpProject();
    writeProject(root, { ".luseen/settings.json": "not json" });
    const invalid = luseen("disable", "-C", root);
    expect(invalid.code).toBe(1);
    expect(invalid.stderr).toContain(".luseen/settings.json");
    expect(invalid.stderr).not.toContain("unexpected");
    expect(settings(root)).toBe("not json");
    const asJson = luseen("disable", "-C", root, "--json");
    expect(asJson.code).toBe(1);
    expect(JSON.parse(asJson.stdout)).toMatchObject({ status: "error", exitCode: 1 });
    expect(asJson.stdout).toContain(".luseen/settings.json");
    expect(settings(root)).toBe("not json");
  });

  it("TC-CLI-090: disabling with a change open says the change is paused at its step", async () => {
    const root = setUpProject();
    const state = beginChange(
      { changeType: "no-behaviour", spec: "gui" },
      {
        key: "branch-main",
        approverMode: "user",
        now: "2026-12-02T09:00:00.000Z",
        baseCommit: null,
        filesAtStart: null,
      },
    );
    await openWorkflowStore(root).save(state);
    const result = luseen("disable", "-C", root);
    expect(result.code).toBe(0);
    expect(state.step).toBe("implement");
    expect(result.stdout).toContain("Change branch-main is paused at the implement step");
    expect(result.stdout).toContain("resumes there when the workflow is turned back on");
  });

  it("TC-TASK-044: tasks disable --json refuses a task in an open change, naming it, and the task stays on", async () => {
    const root = setUpProject();
    const store = openTaskStore(path.join(root, ".luseen"), "create");
    store?.addTask({ title: "One" });
    store?.close();
    await openWorkflowStore(root).save(
      beginChange(
        { changeType: "feature", spec: "gui", taskId: 1 },
        { key: stateKey(1, "main"), approverMode: "user", now: "2026-12-02T09:00:00.000Z" },
      ),
    );
    const result = luseen("tasks", "disable", "1", "-C", root, "--json");
    expect(result.code).toBe(2);
    expect(JSON.parse(result.stdout)).toMatchObject({ status: "error", exitCode: 2 });
    expect(result.stdout).toContain(stateKey(1, "main"));
    const shown = luseen("tasks", "show", "1", "-C", root, "--json");
    expect(JSON.parse(shown.stdout)).toMatchObject({ task: { workflow: "on" } });
  });
});
