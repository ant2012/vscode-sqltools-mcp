#!/usr/bin/env node
import { SHIM_PROTOCOL_VERSION } from '@vscode-sqltools-mcp/mcp';

// M0: placeholder entry point. Forwarding to the running extension arrives in M2.
const args = process.argv.slice(2);
if (args.includes('--version')) {
  process.stdout.write(`sqltools-mcp (protocol ${SHIM_PROTOCOL_VERSION})\n`);
} else {
  process.stderr.write('sqltools-mcp: not implemented yet\n');
  process.exitCode = 1;
}
