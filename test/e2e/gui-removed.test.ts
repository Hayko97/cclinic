/** `luseen gui` is gone, and no help mentions a GUI (spec: gui FR-GUI-114). */
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { makeTempFolder } from "../support/helpers.js";

const REPO = fileURLToPath(new URL("../..", import.meta.url));
const GUI_WORDS = /\bgui\b|\bboard\b|\bdashboard\b/i;

function luseen(...args: string[]) {
  const home = makeTempFolder();
  const result = spawnSync(process.execPath, [path.join(REPO, "bin/luseen.js"), ...args], {
    cwd: makeTempFolder(),
    encoding: "utf8",
    env: { PATH: process.env["PATH"], HOME: home, XDG_CONFIG_HOME: path.join(home, "c") },
    input: "",
  });
  return { code: result.status, out: `${result.stdout}${result.stderr}`, stderr: result.stderr };
}

describe("no gui command", () => {
  it("TC-GUI-190: luseen gui, with or without options, exits 2 as an unknown command", () => {
    for (const args of [["gui"], ["gui", "--port", "0", "--no-open"]]) {
      const result = luseen(...args);
      expect(result.code, args.join(" ")).toBe(2);
      expect(result.stderr, args.join(" ")).toMatch(/isn't a command|unknown (command|option)/);
    }
  });

  it("TC-GUI-191: no help, and no guide, mentions a GUI, a board or a dashboard", () => {
    const help = luseen("--help");
    expect(help.code).toBe(0);
    const commands = [...help.out.matchAll(/^ {2}([a-z][a-z-]*)\b/gm)]
      .map((match) => match[1] ?? "")
      .filter((name) => name !== "help");
    expect(commands).toContain("auto");
    const outputs = [help, luseen("help"), luseen("guide"), ...commands.map((name) => luseen("help", name))];
    outputs.push(luseen("auto", "answer", "--help"));
    for (const result of outputs) expect(result.out.split("\n").filter((line) => GUI_WORDS.test(line))).toEqual([]);
  });
});
