import { defineConfig } from '@vscode/test-cli';

export default defineConfig({
  files: 'out/test/**/*.test.js',
  // A folder whose .vscode/settings.json defines SQLTools connections.
  workspaceFolder: './test/vscode/fixture',
  // The extension depends on SQLTools; install it from the Marketplace into the test VS Code.
  installExtensions: ['mtxr.sqltools'],
  mocha: { ui: 'tdd', timeout: 60000 },
});
