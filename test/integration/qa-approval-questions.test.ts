/** QA: edge cases of the approval questions that explain what's approved (spec: mcp-server FR-MCP-053 to FR-MCP-058). */
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { ElicitRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { afterEach, describe, expect, it } from "vitest";
import { readFileAtCommit } from "../../src/adapters/git/git-repository.js";
import { createProjectServer } from "../../src/cli/mcp-command.js";
import { createReporter } from "../../src/cli/reporter.js";
import { beginChange, gateQuestion, stateKey } from "../../src/core/workflow.js";
import { makeTempFolder, writeProject, isQaStartQuestion, RUN_QA_ANSWER } from "../support/helpers.js";

const SPEC = "user-login";
const SPEC_PATH = `.luseen/sdd/specs/${SPEC}/spec.md`;
const SPEC_FILES = {
  [SPEC_PATH]: "# user-login\n\n| FR-AUTH-001 | lock |\n",
  [`.luseen/sdd/specs/${SPEC}/validation.md`]: "# validation\n",
  [`.luseen/sdd/specs/${SPEC}/verification.md`]: "# verification\n",
  ".luseen/sdd/README.md": "# SDD documentation\n\n| [user-login](specs/user-login/spec.md) |\n",
};
const GIT_ENV = {
  ...process.env,
  GIT_AUTHOR_NAME: "t",
  GIT_AUTHOR_EMAIL: "t@t",
  GIT_COMMITTER_NAME: "t",
  GIT_COMMITTER_EMAIL: "t@t",
};
const context = {
  reporter: createReporter({
    quiet: true,
    debug: false,
    color: "never",
    environment: {},
    stdout: { write: () => true },
    stderr: { write: () => true },
  }),
  environment: process.env,
  signal: new AbortController().signal,
  version: "0.1.0",
};

const open: Client[] = [];
afterEach(async () => {
  await Promise.all(open.splice(0).map((client) => client.close()));
});

/** A Git repository whose luseen project is `subfolder` of it (or the repository itself), committed. */
function makeProject(subfolder = ""): { repo: string; root: string } {
  const repo = makeTempFolder();
  const root = path.join(repo, subfolder);
  mkdirSync(root, { recursive: true });
  writeProject(root, SPEC_FILES);
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: repo });
  execFileSync("git", ["add", "-A"], { cwd: repo });
  execFileSync("git", ["commit", "-q", "-m", "start"], { cwd: repo, env: GIT_ENV });
  return { repo, root };
}

async function connect(root: string, answers: string[]) {
  const server = await createProjectServer({ dir: root, approver: "user" }, context);
  const client = new Client({ name: "test", version: "1.0.0" }, { capabilities: { elicitation: {} } });
  const asked: { message: string; schema: unknown }[] = [];
  client.setRequestHandler(ElicitRequestSchema, (request) => {
    if (isQaStartQuestion(request)) return RUN_QA_ANSWER;
    if (!("requestedSchema" in request.params)) throw new Error("Expected a form question");
    asked.push({ message: request.params.message, schema: request.params.requestedSchema });
    const answer = answers.shift();
    return answer === undefined ? { action: "cancel" } : { action: "accept", content: { answer } };
  });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await server.connect(serverSide);
  await client.connect(clientSide);
  open.push(client);
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const result = await client.callTool({ name, arguments: args });
    const text = (result.content as { text: string }[])[0]?.text ?? "";
    return { text, isError: result.isError === true };
  };
  return { call, asked };
}

describe("QA: the spec question's requirement changes", () => {
  it("a project in a subfolder of its repository still finds the requirement changes", async () => {
    const { root } = makeProject("packages/app");
    const { call, asked } = await connect(root, ["approve"]);
    await call("workflow_begin", { changeType: "feature", spec: SPEC });
    writeFileSync(path.join(root, SPEC_PATH), "# user-login\n\n| FR-AUTH-001 | lock |\n| FR-AUTH-002 | unlock |\n");
    await call("workflow_advance", { to: "implement", summary: "Adds unlock." });
    expect(asked[0]?.message).toContain("+ FR-AUTH-002 unlock");
    expect(asked[0]?.message).not.toContain("FR-AUTH-001");
    expect(asked[0]?.message).not.toContain("unknown");
  });

  it("a spec created after the starting commit lists all its requirements as added", async () => {
    const { root } = makeProject();
    const { call, asked } = await connect(root, ["approve"]);
    const other = ".luseen/sdd/specs/fresh";
    writeProject(root, {
      [`${other}/spec.md`]: "| FR-NEW-001 | one |\n| FR-NEW-002 | two |\n",
      [`${other}/validation.md`]: "v\n",
      [`${other}/verification.md`]: "v\n",
    });
    await call("workflow_begin", { changeType: "feature", spec: "fresh" });
    await call("workflow_advance", { to: "implement" });
    expect(asked[0]?.message).toContain("+ FR-NEW-001 one\n+ FR-NEW-002 two");
  });

  it("a summary is trimmed, and its line breaks are kept", async () => {
    const { root } = makeProject();
    const { call, asked } = await connect(root, ["approve"]);
    await call("workflow_begin", { changeType: "feature", spec: SPEC });
    await call("workflow_advance", { to: "implement", summary: "  Line one.\nOpen: none.  \n" });
    expect(asked[0]?.message).toContain("?\n\nLine one.\nOpen: none.\n\nNo requirement changed in spec.md");
  });

  it("the elicitation's answer field is a titled single choice the SDK accepts, with a description per choice", async () => {
    const { root } = makeProject();
    const { call, asked } = await connect(root, ["approve"]);
    await call("workflow_begin", { changeType: "feature", spec: SPEC });
    await call("workflow_advance", { to: "implement" });
    expect(asked[0]?.schema).toMatchObject({
      properties: {
        answer: {
          type: "string",
          oneOf: [
            { const: "approve", title: "Approve" },
            { const: "refine", title: "Ask for changes" },
            { const: "review-doc", title: "See a visual review first" },
          ],
        },
      },
      required: ["answer"],
    });
    const answer = (asked[0]?.schema as { properties: { answer: { description: string } } }).properties.answer;
    expect(answer.description).toContain("Ask for changes: Tell the agent what to change in the spec.");
  });
});

describe("QA: reading a file at a commit", () => {
  it("is null for a file the commit didn't have, and undefined for an unknown commit", async () => {
    const { repo } = makeProject();
    const head = execFileSync("git", ["rev-parse", "HEAD"], { cwd: repo, encoding: "utf8" }).trim();
    const git = { environment: process.env };
    expect(await readFileAtCommit(repo, head, SPEC_PATH, git)).toContain("FR-AUTH-001");
    expect(await readFileAtCommit(repo, head, "missing.md", git)).toBeNull();
    expect(await readFileAtCommit(repo, "0".repeat(40), SPEC_PATH, git)).toBeUndefined();
    expect(await readFileAtCommit(makeTempFolder(), head, SPEC_PATH, git)).toBeUndefined();
  });
});

describe("QA: question length", () => {
  const state = beginChange(
    { changeType: "feature", spec: SPEC },
    { key: stateKey(null, "main"), approverMode: "user", now: "2026-11-26T00:00:00.000Z" },
  );
  const facts = {
    summary: "s".repeat(1_500),
    requirementChanges: [],
    specPaths: [],
    changedFiles: [] as string[],
    isOwnFiles: false,
    otherUncommittedFiles: 0,
  };

  it("very long changed file paths keep the commit question within 4,000 characters, the summary cut first", () => {
    const changedFiles = Array.from({ length: 20 }, (_, index) => `${String(index)}/${"p".repeat(400)}`);
    const { question } = gateQuestion(state, "G6", { ...facts, changedFiles });
    expect(question.length).toBeLessThanOrEqual(4_000);
    expect(question.startsWith(`Commit this change to spec "${SPEC}"?\n\nCommit message:\n…`)).toBe(true);
    expect(question.endsWith("…")).toBe(true);
  });

  it("a summary that fits is not cut", () => {
    const { question } = gateQuestion(state, "G1", facts);
    expect(question).toContain(`${"s".repeat(1_500)}\n\n`);
    expect(question).not.toContain("…");
  });

  it("a secret in a G6 summary is redacted", () => {
    const secret = `sk-ant-api03-${"a".repeat(40)}`;
    const { question } = gateQuestion(state, "G6", { ...facts, summary: `feat: x ${secret}` });
    expect(question).not.toContain(secret);
  });
});
