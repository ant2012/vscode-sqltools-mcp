import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const src = (pkg: string) => fileURLToPath(new URL(`./packages/${pkg}/src/index.ts`, import.meta.url));

export default defineConfig({
  resolve: {
    alias: {
      '@vscode-sqltools-mcp/mcp': src('mcp'),
      vscode: fileURLToPath(new URL('./packages/extension/test/unit/vscode-mock.ts', import.meta.url)),
    },
  },
  test: {
    include: ['packages/*/test/**/*.test.ts'],
    // Extension tests in test/vscode run inside VS Code (npm run test:extension), not in vitest.
    exclude: ['packages/extension/test/vscode/**', '**/node_modules/**'],
  },
});
