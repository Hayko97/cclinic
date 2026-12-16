import tseslint from "typescript-eslint";

const config = tseslint.config(
  {
    ignores: [
      "dist/",
      "coverage/",
      "reports/",
      ".stryker-tmp/",
      "bin/",
      "test/fixtures/",
      // Claude Code's agent worktrees are other checkouts of this repository, as in .prettierignore.
      ".claude/",
      "*.cjs",
      "*.config.js",
      // The process pane is a Claude Code mod, typed by Claude Code's own API and checked with
      // `claude plugin validate --strict` and `claude plugin test` (process-pane FR-PANE-003).
      "pane/",
      "plugins/luseen-pane/",
    ],
  },
  ...tseslint.configs.strictTypeChecked,
  {
    languageOptions: {
      parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname },
    },
    rules: {
      "no-restricted-exports": ["error", { restrictDefaultExports: { direct: true, named: true, defaultFrom: true } }],
      "@typescript-eslint/restrict-template-expressions": ["error", { allowNumber: true }],
    },
  },
  {
    // Values belong in src/core/constants (see "Hardcoded values" in the developer guidelines).
    files: ["src/**/*.ts"],
    ignores: ["src/**/*.test.ts", "src/core/constants/**"],
    rules: {
      "@typescript-eslint/no-magic-numbers": [
        "error",
        { ignore: [0, 1, -1], ignoreEnums: true, ignoreArrayIndexes: true, enforceConst: true },
      ],
    },
  },
);

// ESLint loads its flat configuration through the default export.
export default config;
