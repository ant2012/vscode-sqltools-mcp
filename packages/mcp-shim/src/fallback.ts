import * as readline from 'node:readline';
import type { Readable, Writable } from 'node:stream';
import { TOOL_NAMES } from '@vscode-sqltools-mcp/mcp';

interface Request {
  jsonrpc: '2.0';
  id?: string | number;
  method?: string;
  params?: { protocolVersion?: string };
}

/** The answer to one JSON-RPC message, or undefined for notifications. */
export function respond(message: Request, error: string, version: string): object | undefined {
  if (message.id === undefined || !message.method) return undefined;
  const reply = (result: object) => ({ jsonrpc: '2.0', id: message.id, result });
  switch (message.method) {
    case 'initialize':
      return reply({
        protocolVersion: message.params?.protocolVersion ?? '2025-06-18',
        capabilities: { tools: {} },
        serverInfo: { name: 'sqltools', version },
        instructions: error,
      });
    case 'ping':
      return reply({});
    case 'tools/list':
      return reply({
        tools: TOOL_NAMES.map((name) => ({ name, description: `Unavailable: ${error}`, inputSchema: { type: 'object' } })),
      });
    case 'tools/call':
      return reply({ content: [{ type: 'text', text: error }], isError: true });
    default:
      return { jsonrpc: '2.0', id: message.id, error: { code: -32601, message: `Method not found: ${message.method}` } };
  }
}

/**
 * A minimal MCP server for when VS Code can't be reached: the agent still connects, and
 * every tool call returns `error`, which says what to do.
 */
export function serveError(error: string, version: string, input: Readable, output: Writable): Promise<void> {
  const lines = readline.createInterface({ input, crlfDelay: Infinity });
  lines.on('line', (line) => {
    let message: Request;
    try {
      message = JSON.parse(line) as Request;
    } catch {
      return;
    }
    const answer = respond(message, error, version);
    if (answer) output.write(JSON.stringify(answer) + '\n');
  });
  return new Promise((resolve) => lines.once('close', resolve));
}
