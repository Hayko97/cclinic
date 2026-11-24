import { describe, expect, it } from "vitest";
import { LOCAL_FILES_HEADER } from "./constants/git.js";
import {
  describeProjectCommit,
  ignoreLineFor,
  isToolLocalFile,
  localOnlyFiles,
  withIgnoreLines,
} from "./project-commit.js";

describe("committing the project", () => {
  it("FR-AUTO-045: secrets and Claude Code's local settings stay out; example env files and shared settings don't", () => {
    expect(
      localOnlyFiles([
        ".env",
        ".env.local",
        ".env.example",
        "certs/server.pem",
        "keys/id_rsa",
        ".ssh/config",
        ".claude/settings.local.json",
        ".claude/settings.json",
        ".mcp.json",
        "src/index.ts",
      ]),
    ).toEqual([".env", ".env.local", "certs/server.pem", "keys/id_rsa", ".ssh/config", ".claude/settings.local.json"]);
  });

  it("FR-AUTO-045: the task database, its side files and review docs are the tool folder's local files", () => {
    for (const file of [".luseen/tasks.db", ".luseen/tasks.db-wal", ".luseen/reviews/gui/review.md"]) {
      expect(isToolLocalFile(file), file).toBe(true);
    }
    for (const file of [".luseen/sdd/README.md", ".luseen/tasks.dbx", "tasks.db"]) {
      expect(isToolLocalFile(file), file).toBe(false);
    }
  });

  it("FR-AUTO-045: missing lines are added under the header, keeping other lines, and never twice", () => {
    expect(withIgnoreLines("", [".env"], LOCAL_FILES_HEADER)).toBe(`${LOCAL_FILES_HEADER}\n.env\n`);
    const first = withIgnoreLines("node_modules/\n", [".env", "a.pem"], LOCAL_FILES_HEADER) ?? "";
    expect(first).toBe(`node_modules/\n\n${LOCAL_FILES_HEADER}\n.env\na.pem\n`);
    expect(withIgnoreLines(first, [".env", "a.pem"], LOCAL_FILES_HEADER)).toBeUndefined();
    expect(withIgnoreLines(`${first}\ndist/\n`, ["b.key"], LOCAL_FILES_HEADER)).toBe(
      `node_modules/\n\n${LOCAL_FILES_HEADER}\n.env\na.pem\nb.key\n\ndist/\n`,
    );
    expect(withIgnoreLines("*.log", ["tasks.db"])).toBe("*.log\ntasks.db\n");
    expect(withIgnoreLines("", [], LOCAL_FILES_HEADER)).toBeUndefined();
  });

  it("FR-AUTO-044: the summary names the files, what was kept out and the run identity", () => {
    const text = describeProjectCommit({
      commit: "abc1234",
      files: ["a", "b"],
      keptOut: [".env"],
      hasCreatedRepository: true,
      usesRunIdentity: true,
    });
    expect(text).toContain("Created a Git repository.");
    expect(text).toContain("Committed 2 files (abc1234).");
    expect(text).toContain("Kept out of Git, in .gitignore: .env.");
    expect(text).toContain("luseen <luseen@localhost>");
    expect(
      describeProjectCommit({
        commit: null,
        files: [],
        keptOut: [],
        hasCreatedRepository: false,
        usesRunIdentity: false,
      }),
    ).toBe("There was nothing to commit.");
  });

  it("QA run 1 (DEF-2): an ignore line matches only its own file, whatever characters its name holds", () => {
    expect(ignoreLineFor(".env")).toBe("/.env");
    expect(ignoreLineFor("#odd.pem")).toBe("/\\#odd.pem");
    expect(ignoreLineFor("[x].pem")).toBe("/\\[x].pem");
    expect(ignoreLineFor("!a*b?.key")).toBe("/\\!a\\*b\\?.key");
    expect(ignoreLineFor("certs/c.pem  ")).toBe("/certs/c.pem\\ \\ ");
  });
});
