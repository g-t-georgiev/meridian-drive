import { defineConfig } from 'vite-plus';

// Workspace-wide Vite+ config: format (Oxfmt), lint + type check (Oxlint, tsrs), tests
// (Vitest) and staged-file checks for the pre-commit hook. App-specific Vite settings
// (build, dev server) stay in each app's own vite.config.ts, e.g. apps/sandbox.
export default defineConfig({
  fmt: {
    singleQuote: true,
    printWidth: 120,
    // The world editor writes the edits files in its own layout (one point per line).
    ignorePatterns: [
      '**/pkg/**',
      '**/vendor/**',
      'target/**',
      '**/test-output/**',
      'bun.lock',
      'content/worlds/*/edits.json',
      // Agent skills are kept exactly as supplied; the repo's own rules are in AGENTS.md.
      '.claude/skills/**',
      '.agent/skills/**',
    ],
  },
  lint: {
    ignorePatterns: ['**/pkg/**', '**/vendor/**', 'target/**'],
    jsPlugins: [{ name: 'vite-plus', specifier: 'vite-plus/oxlint-plugin' }],
    rules: { 'vite-plus/prefer-vite-plus-imports': 'error' },
    options: { typeAware: true, typeCheck: true },
    overrides: [
      // node:test's test() returns a promise the runner awaits itself.
      { files: ['packages/physics/test/**'], rules: { 'typescript/no-floating-promises': 'off' } },
    ],
  },
  test: {
    include: ['packages/*/test/**/*.test.ts', 'apps/*/test/**/*.test.ts'],
    // Needs the built WASM module (bun run --filter @meridian/physics build:wasm) and the
    // native reference hash, so it runs on its own: bun run --filter @meridian/physics test:wasm.
    exclude: ['packages/physics/**', '**/node_modules/**'],
  },
  staged: {
    '*': 'vp check --fix',
  },
});
