import { defineConfig } from '@vscode/test-cli';

export default defineConfig({
  files: 'out/test/**/*.test.js',
  // A folder whose .vscode/settings.json defines SQLTools connections.
  workspaceFolder: './test/vscode/fixture',
  // SQLTools and its MySQL driver, installed from the Marketplace into the test VS Code.
  installExtensions: ['mtxr.sqltools', 'mtxr.sqltools-driver-mysql'],
  mocha: { ui: 'tdd', timeout: 60000 },
});
