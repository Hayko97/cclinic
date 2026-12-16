import { defineConfig } from "tsup";

export const tsupConfig = defineConfig({
  // build-plugin writes the Claude Code plugin from the same sources; it isn't published (FR-PLUG-012).
  entry: { main: "src/cli/main.ts", "build-plugin": "src/cli/build-plugin.ts" },
  format: ["esm"],
  target: "node22",
  outDir: "dist",
  clean: true,
  splitting: false,
  sourcemap: false,
  // Keeps "node:sqlite", which only exists with the prefix.
  removeNodeProtocol: false,
});

// tsup loads its configuration through the default export.
// eslint-disable-next-line no-restricted-exports
export default tsupConfig;
