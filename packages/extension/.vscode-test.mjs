import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defineConfig } from '@vscode/test-cli';

export default defineConfig({
  files: 'out/test/**/*.test.js',
  // A folder whose .vscode/settings.json defines SQLTools connections.
  workspaceFolder: './test/vscode/fixture',
  // SQLTools and its MySQL and PostgreSQL drivers, installed from the Marketplace into the test VS Code.
  installExtensions: ['mtxr.sqltools', 'mtxr.sqltools-driver-mysql', 'mtxr.sqltools-driver-pg'],
  // Keep instance files and sockets out of the real ~/.vscode-sqltools-mcp.
  env: { SQLTOOLS_MCP_HOME: mkdtempSync(join(tmpdir(), 'smcp-')) },
  mocha: { ui: 'tdd', timeout: 60000 },
});
