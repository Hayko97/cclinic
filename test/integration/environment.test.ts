/** The environment step in-process, with mocked prompts and a fake `claude` on PATH. */
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { confirm } from "@clack/prompts";
import { readEnvironmentFile, snapshotFiles } from "../../src/adapters/storage/environment-store.js";
import { buildPluginFiles } from "../../src/adapters/storage/plugin-files.js";
import { installSkills } from "../../src/adapters/storage/skill-installer.js";
import type { CommandContext } from "../../src/cli/command-context.js";
import { runEnvironmentCommand } from "../../src/cli/environment-command.js";
import {
  formatEnvironmentOutcome,
  setUpAfterGenerate,
  type AfterGenerateInput,
} from "../../src/cli/environment-step.js";
import { createReporter } from "../../src/cli/reporter.js";
import { AGENT_SKILLS, devopsInstructions, withoutStamp } from "../../src/core/agent-skills.js";
import { EnvironmentStepError, UsageError, ValidationFailedError } from "../../src/core/errors.js";
import { makeTempFolder, writeProject } from "../support/helpers.js";

vi.mock("@clack/prompts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@clack/prompts")>()),
  confirm: vi.fn(),
  select: vi.fn(),
  multiselect: vi.fn(),
  text: vi.fn(),
}));
const confirmMock = vi.mocked(confirm);

const REPO = fileURLToPath(new URL("../..", import.meta.url));
const ENVIRONMENT_FILE = ".luseen/environment/environment.json";
const VALID = JSON.stringify({
  version: 1,
  alias: "tool",
  parts: [{ name: "tool", type: "cli", start: "node tool.js", review: "It prints hello" }],
});

function fakeClaudePath(withClaude = true): string {
  const folder = makeTempFolder();
  symlinkSync(process.execPath, path.join(folder, "node"));
  if (withClaude) {
    copyFileSync(path.join(REPO, "test/fixtures/fake-claude/claude"), path.join(folder, "claude"));
    chmodSync(path.join(folder, "claude"), 0o755);
  }
  return folder;
}

function harness(extra: NodeJS.ProcessEnv = {}, withClaude = true) {
  const home = makeTempFolder();
  const record = path.join(makeTempFolder(), "calls.jsonl");
  const environment: NodeJS.ProcessEnv = {
    PATH: `${fakeClaudePath(withClaude)}:/usr/bin:/bin`,
    HOME: home,
    XDG_CONFIG_HOME: path.join(home, "config"),
    FAKE_CLAUDE_RECORD: record,
    ...extra,
  };
  let out = "";
  let err = "";
  const reporter = createReporter({
    quiet: false,
    debug: false,
    color: "never",
    environment,
    stdout: { write: (text: string) => (out += text) },
    stderr: { write: (text: string) => (err += text) },
  });
  const context: CommandContext = { reporter, environment, signal: new AbortController().signal, version: "0.1.0" };
  return {
    context,
    stdout: () => out,
    stderr: () => err,
    agentCalls: () => (existsSync(record) ? readFileSync(record, "utf8").split("\n").filter(Boolean).length : 0),
  };
}

function project(files: Readonly<Record<string, string>> = {}): string {
  const root = makeTempFolder();
  writeProject(root, { "src/a.ts": "export const a = 1;\n", ...files });
  return root;
}

function afterGenerate(root: string, overrides: Partial<AfterGenerateInput> = {}): AfterGenerateInput {
  return {
    target: root,
    out: path.join(root, ".luseen/sdd"),
    model: "sonnet",
    effort: "medium",
    isClaudeCli: true,
    wereSkillsInstalled: true,
    requested: undefined,
    mayAsk: true,
    ...overrides,
  };
}

const originalIsTty = process.stdin.isTTY;
beforeEach(() => {
  process.stdin.isTTY = true;
  confirmMock.mockReset();
});
afterEach(() => {
  process.stdin.isTTY = originalIsTty;
});

describe("luseen environment", () => {
  it("TC-ENV-009: asks first, and declining starts nothing", async () => {
    confirmMock.mockResolvedValueOnce(false);
    const root = project();
    const test = harness();
    await runEnvironmentCommand(root, {}, test.context);
    expect(test.agentCalls()).toBe(0);
    expect(test.stdout()).toContain("Use the local-env skill");
    expect(existsSync(path.join(root, ".agents/skills/local-env/SKILL.md"))).toBe(true);
  });

  it("agreeing starts Claude, and shows how to review", async () => {
    confirmMock.mockResolvedValueOnce(true);
    const test = harness();
    await runEnvironmentCommand(project(), {}, test.context);
    expect(test.agentCalls()).toBe(1);
    expect(test.stdout()).toContain("http://sample.localhost:3000");
    expect(test.stdout()).toContain("about $0.25 (estimate)");
  });

  it("with no terminal and no --yes, it's a usage error", async () => {
    process.stdin.isTTY = false;
    const test = harness();
    await expect(runEnvironmentCommand(project(), {}, test.context)).rejects.toBeInstanceOf(UsageError);
    expect(test.agentCalls()).toBe(0);
  });

  it("TC-ENV-011: with the API provider, or no login, nothing starts", async () => {
    for (const test of [harness({ LUSEEN_PROVIDER: "anthropic-api" }), harness({ FAKE_CLAUDE_LOGGED_OUT: "1" })]) {
      await runEnvironmentCommand(project(), { yes: true }, test.context);
      expect(test.agentCalls()).toBe(0);
      expect(test.stdout()).toContain("Use the local-env skill");
    }
    const noClaude = harness({}, false);
    await runEnvironmentCommand(project(), { yes: true }, noClaude.context);
    expect(noClaude.stdout()).toContain("Use the local-env skill");
  });

  it("TC-ENV-021: an existing file is shown, and --json reports it", async () => {
    const root = project({ [ENVIRONMENT_FILE]: VALID });
    const test = harness();
    await runEnvironmentCommand(root, { json: true }, test.context);
    expect(test.agentCalls()).toBe(0);
    expect(confirmMock).not.toHaveBeenCalled();
    const parsed = JSON.parse(test.stdout()) as { environment: { status: string } };
    expect(parsed.environment.status).toBe("existing");
  });

  it("TC-ENV-022: --force doesn't replace an edited skill", async () => {
    const root = project();
    const first = harness();
    await runEnvironmentCommand(root, { yes: true }, first.context);
    const skill = path.join(root, ".agents/skills/local-env/SKILL.md");
    const edited = `${readFileSync(skill, "utf8")}\nMy addition.\n`;
    writeFileSync(skill, edited);
    const second = harness();
    await runEnvironmentCommand(root, { yes: true, force: true }, second.context);
    expect(second.agentCalls()).toBe(1);
    expect(readFileSync(skill, "utf8")).toBe(edited);
  });

  it("TC-ENV-002: another person's skill named local-env is left alone and reported", async () => {
    const own = "---\nname: local-env\ndescription: Mine\n---\nBody\n";
    const root = project({ ".agents/skills/local-env/SKILL.md": own });
    const test = harness();
    await runEnvironmentCommand(root, { yes: true }, test.context);
    expect(readFileSync(path.join(root, ".agents/skills/local-env/SKILL.md"), "utf8")).toBe(own);
    expect(test.stderr()).toContain("1 skipped");
  });

  it("TC-ENV-018: failures have their own error types", async () => {
    await expect(
      runEnvironmentCommand(project(), { yes: true }, harness({ FAKE_CLAUDE_ENVIRONMENT: "fail" }).context),
    ).rejects.toBeInstanceOf(EnvironmentStepError);
    const invalid = runEnvironmentCommand(
      project(),
      { yes: true },
      harness({ FAKE_CLAUDE_ENVIRONMENT: "invalid" }).context,
    );
    await expect(invalid).rejects.toBeInstanceOf(ValidationFailedError);
    const caught = (await invalid.catch((error: unknown) => error)) as ValidationFailedError;
    expect(caught.problems.join(" ")).toContain("alias");
    const none = runEnvironmentCommand(project(), { yes: true }, harness({ FAKE_CLAUDE_ENVIRONMENT: "none" }).context);
    await expect(none).rejects.toThrow("I couldn't tell what runs here");
  });

  it("TC-ENV-020: changes outside the folder are warned about", async () => {
    const test = harness({ FAKE_CLAUDE_ALSO_WRITE: "src/a.ts" });
    await runEnvironmentCommand(project(), { yes: true }, test.context);
    expect(test.stderr()).toContain("also changed: src/a.ts");
  });
});

describe("at the end of a generation run", () => {
  it("TC-ENV-007: skipped when turned off, or when the skills weren't installed", async () => {
    const root = project();
    const test = harness();
    expect(await setUpAfterGenerate(afterGenerate(root, { requested: false }), test.context)).toEqual({
      status: "skipped",
    });
    expect(await setUpAfterGenerate(afterGenerate(root, { wereSkillsInstalled: false }), test.context)).toEqual({
      status: "skipped",
    });
    expect(formatEnvironmentOutcome({ status: "skipped" })).toBeUndefined();
    expect(test.agentCalls()).toBe(0);
  });

  it("TC-ENV-004: doesn't ask when it may not, or with no terminal, or with the API provider", async () => {
    const root = project();
    const test = harness();
    const cases: Partial<AfterGenerateInput>[] = [{ mayAsk: false }, { isClaudeCli: false }];
    for (const overrides of cases) {
      const outcome = await setUpAfterGenerate(afterGenerate(root, overrides), test.context);
      expect(outcome.status).toBe("not-started");
    }
    process.stdin.isTTY = false;
    expect((await setUpAfterGenerate(afterGenerate(root), test.context)).status).toBe("not-started");
    expect(confirmMock).not.toHaveBeenCalled();
    expect(test.agentCalls()).toBe(0);
  });

  it("an existing file is reused without asking", async () => {
    const test = harness();
    const outcome = await setUpAfterGenerate(afterGenerate(project({ [ENVIRONMENT_FILE]: VALID })), test.context);
    expect(outcome.status).toBe("existing");
    expect(formatEnvironmentOutcome(outcome)).toContain("It prints hello");
    expect(confirmMock).not.toHaveBeenCalled();
  });

  it("declining reports the next step", async () => {
    confirmMock.mockResolvedValueOnce(false);
    const outcome = await setUpAfterGenerate(afterGenerate(project()), harness().context);
    expect(outcome.status).toBe("declined");
    expect(formatEnvironmentOutcome(outcome)).toContain("luseen environment");
  });

  it.each(["fail", "invalid", "none"])("TC-ENV-019: %s only warns", async (mode) => {
    const test = harness({ FAKE_CLAUDE_ENVIRONMENT: mode });
    const outcome = await setUpAfterGenerate(afterGenerate(project(), { requested: true }), test.context);
    expect(outcome.status).toBe("failed");
    expect(formatEnvironmentOutcome(outcome)).toBeUndefined();
    expect(test.stderr()).toContain("Couldn't set up the local environment");
  });

  it("stops if the run is cancelled", async () => {
    const test = harness({ FAKE_CLAUDE_MODE: "hang" });
    const controller = new AbortController();
    const running = setUpAfterGenerate(afterGenerate(project(), { requested: true }), {
      ...test.context,
      signal: controller.signal,
    });
    setTimeout(() => {
      controller.abort();
    }, 200);
    await expect(running).rejects.toThrow("Cancelled");
  });
});

describe("the environment store", () => {
  it("reports missing, malformed and invalid files", async () => {
    expect(await readEnvironmentFile(project())).toEqual({ kind: "missing" });
    expect(await readEnvironmentFile(project({ [ENVIRONMENT_FILE]: "{ not json" }))).toEqual({
      kind: "invalid",
      problems: ["It isn't valid JSON."],
    });
    const state = await readEnvironmentFile(project({ [ENVIRONMENT_FILE]: "[]" }));
    expect(state.kind).toBe("invalid");
    expect((await readEnvironmentFile(project({ [ENVIRONMENT_FILE]: VALID }))).kind).toBe("valid");
  });

  it("an unreadable path is an error, not a missing file", async () => {
    const root = project();
    mkdirSync(path.join(root, ENVIRONMENT_FILE), { recursive: true });
    await expect(readEnvironmentFile(root)).rejects.toThrow();
  });

  it("the snapshot skips Git, dependencies and the environment folder", async () => {
    const root = project({
      ".git/config": "x",
      "node_modules/a/index.js": "x",
      ".luseen/environment/compose.yaml": "x",
      ".luseen/sdd/overview.md": "x",
    });
    expect([...(await snapshotFiles(root, ".luseen/environment")).keys()].sort()).toEqual([
      ".luseen/sdd/overview.md",
      "src/a.ts",
    ]);
  });
});

describe("the devops agent", () => {
  const DEVOPS = ".claude/agents/devops.md";

  it("TC-ENV-054: luseen skills installs it, marked, and leaves an edited copy alone", async () => {
    const root = makeTempFolder();
    const out = path.join(root, ".luseen/sdd");
    expect(await installSkills({ target: root, out, isForced: false })).toContainEqual({
      path: DEVOPS,
      status: "installed",
    });
    const agent = readFileSync(path.join(root, DEVOPS), "utf8");
    expect(agent).toMatch(/^---\nname: devops\n/);
    expect(agent).toContain("tools: Read, Glob, Grep, Write, Edit, Bash, WebSearch, WebFetch\n");
    expect(agent).toMatch(/^metadata:\n {2}generated-by: luseen\n {2}content-hash: "[0-9a-f]{64}"\n/m);
    expect(agent).toContain(
      "luseen's DevOps engineer. Use it to set up, fix or explain the project's local environment",
    );
    for (const rule of [
      "Follow the project's `AGENTS.md` lifecycle for every change to the project's files",
      "Never use `sudo`",
      "Never commit or push",
      "Never read `.env` or other secret files",
      "such as Docker itself or a secret",
    ])
      expect(agent).toContain(rule);
    const localEnv = AGENT_SKILLS.find((skill) => skill.name === "local-env")?.body ?? "";
    expect(agent).toContain(localEnv.replaceAll("{{DOCS}}", ".luseen/sdd"));
    expect(agent).toContain(devopsInstructions(".luseen/sdd"));

    const edited = `${agent}\nMy own note.\n`;
    writeFileSync(path.join(root, DEVOPS), edited);
    expect(await installSkills({ target: root, out, isForced: false })).toContainEqual({
      path: DEVOPS,
      status: "skipped: edited, use --force to replace",
    });
    expect(readFileSync(path.join(root, DEVOPS), "utf8")).toBe(edited);
  });

  it("TC-ENV-055: --plugin doesn't install it, and the plugin ships the same instructions", async () => {
    const plugin = makeTempFolder();
    const pluginOut = path.join(plugin, ".luseen/sdd");
    await installSkills({ target: plugin, out: pluginOut, isForced: false, skillSource: "plugin" });
    expect(existsSync(path.join(plugin, DEVOPS))).toBe(false);

    const shipped = String((await buildPluginFiles(REPO)).get("plugins/luseen/agents/devops.md"));
    expect(readFileSync(path.join(REPO, "plugins/luseen/agents/devops.md"), "utf8")).toBe(shipped);
    const frontmatter = /^---\n([\s\S]*?)\n---\n/.exec(shipped)?.[1] ?? "";
    expect(frontmatter.split("\n").map((line) => line.split(":")[0])).toEqual(["name", "description", "tools"]);
    const root = makeTempFolder();
    await installSkills({ target: root, out: path.join(root, ".luseen/sdd"), isForced: false });
    expect(withoutStamp(readFileSync(path.join(root, DEVOPS), "utf8"))).toBe(shipped);
  });
});
