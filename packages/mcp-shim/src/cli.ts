#!/usr/bin/env node
import { SHIM_PROTOCOL_VERSION } from '@vscode-sqltools-mcp/mcp';
import { run } from './pipe';

declare const SQLTOOLS_MCP_VERSION: string | undefined;
const version = typeof SQLTOOLS_MCP_VERSION === 'string' ? SQLTOOLS_MCP_VERSION : '0.0.0';

if (process.argv.includes('--version')) {
  process.stdout.write(`sqltools-mcp ${version} (protocol ${SHIM_PROTOCOL_VERSION})\n`);
} else {
  run({ cwd: process.cwd(), env: process.env, input: process.stdin, output: process.stdout, version }).then(
    () => process.exit(0),
    (e: unknown) => {
      process.stderr.write(`sqltools-mcp: ${e instanceof Error ? e.message : String(e)}\n`);
      process.exit(1);
    },
  );
}
