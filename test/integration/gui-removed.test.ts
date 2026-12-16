/** luseen has no GUI: no files, dependency, plugin skill or text for one (spec: gui FR-GUI-115 to FR-GUI-118). */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { buildPluginFiles, findPluginDrift } from "../../src/adapters/storage/plugin-files.js";

const REPO = fileURLToPath(new URL("../..", import.meta.url));
const at = (...parts: string[]) => path.join(REPO, ...parts);
const filesIn = (folder: string) => readdirSync(at(folder), { recursive: true, encoding: "utf8" });
const GUI_WORDS = /\bgui\b|\bboard\b|\bdashboard\b/i;

describe("no GUI", () => {
  it("TC-GUI-192: the build and the source hold no GUI files, HTTP server or browser opener", () => {
    expect(existsSync(at("dist/main.js"))).toBe(true);
    expect(existsSync(at("dist/gui"))).toBe(false);
    expect(filesIn("dist").filter((name) => /\.(html|css)$/.test(name))).toEqual([]);
    for (const folder of ["src/gui", "src/adapters/http", "src/adapters/browser"])
      expect(existsSync(at(folder)), folder).toBe(false);
    for (const file of ["src/core/gui.ts", "src/core/gui-setup.ts", "src/cli/gui-command.ts"])
      expect(existsSync(at(file)), file).toBe(false);
    expect(readdirSync(at("src/application")).filter((name) => name.startsWith("gui-"))).toEqual([]);
  });

  it("TC-GUI-193: the architecture rules forbid HTTP everywhere and name no GUI folder", () => {
    const rules = readFileSync(at(".dependency-cruiser.cjs"), "utf8");
    expect(rules).not.toMatch(/src\/gui|adapters\/http|adapters\/browser/);
    expect(rules).toMatch(
      /name: "no-http-server",\s+severity: "error",\s+from: \{\},\s+to: \{[^}]*"\^\(node:\)\?https\?\$"/,
    );
  });

  it("TC-GUI-194: no browser test dependency and no setup:browsers script", () => {
    const pkg = JSON.parse(readFileSync(at("package.json"), "utf8")) as Record<string, Record<string, string>>;
    expect(Object.keys({ ...pkg["dependencies"], ...pkg["devDependencies"] })).not.toContain("@playwright/test");
    expect(Object.keys(pkg["scripts"] ?? {})).not.toContain("setup:browsers");
  });

  it("TC-GUI-195: the plugin has init, plan and status, and no gui skill, and the plugin is up to date", async () => {
    const skills = readdirSync(at("plugins/luseen/skills"));
    expect(skills).not.toContain("gui");
    expect(skills).toEqual(expect.arrayContaining(["init", "plan", "status"]));
    expect(await findPluginDrift(REPO, await buildPluginFiles(REPO))).toEqual([]);
  });

  it("TC-GUI-196: no user-facing text names a GUI, the board or a dashboard, and there's no GUI_FLOW.md", () => {
    const sources = [
      ...readdirSync(at("src/application")).map((name) => `src/application/${name}`),
      ...readdirSync(at("src/cli")).map((name) => `src/cli/${name}`),
      "src/core/agent-skills.ts",
      "src/core/claude-plugin.ts",
      "src/core/global-instructions.ts",
    ].filter((file) => file.endsWith(".ts") && !file.endsWith(".test.ts"));
    const docs = ["README.md", ...readdirSync(REPO).filter((name) => name.endsWith("_FLOW.md"))];
    for (const file of [...sources, ...docs]) {
      const found = readFileSync(at(file), "utf8")
        .split("\n")
        .filter((line) => GUI_WORDS.test(line));
      expect(found, file).toEqual([]);
    }
    expect(existsSync(at("GUI_FLOW.md"))).toBe(false);
  });
});
