import * as fs from 'node:fs';
import * as net from 'node:net';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { listConnections, runQuery, type ToolBackend } from './tools';

/** One MCP server per client connection, with the tools wired to SQLTools. */
export function createMcpServer(backend: ToolBackend, version: string): McpServer {
  const server = new McpServer({ name: 'sqltools', version });
  server.registerTool(
    'list_connections',
    {
      title: 'List SQLTools connections',
      description:
        'Lists the database connections configured in SQLTools for this project in VS Code: name, ID, driver, database, server, ' +
        'and the access agents have now without asking (none, read or write). Pass a name or ID to run_query.',
      inputSchema: {},
      annotations: { readOnlyHint: true },
    },
    () => listConnections(backend),
  );
  server.registerTool(
    'run_query',
    {
      title: 'Run SQL',
      description:
        'Runs SQL on a SQLTools connection with its SQLTools driver and returns columns and rows for each statement ' +
        '(at most 500 rows each). The user approves access in a VS Code dialog: read access for SQL that only reads ' +
        '(SELECT, WITH, SHOW, EXPLAIN, DESCRIBE), write access for anything else. The call waits until the user answers.',
      inputSchema: {
        connection: z.string().describe('Connection name or ID, from list_connections.'),
        sql: z.string().describe('The SQL to run. Several statements may be separated by semicolons.'),
      },
      annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
    },
    (args) => runQuery(backend, args),
  );
  return server;
}

export interface SocketServer {
  /** Stops listening and ends every open session. */
  close(): Promise<void>;
}

/**
 * Listens on a Unix socket or Windows named pipe and runs an MCP session for each client,
 * speaking newline-delimited JSON-RPC, the same framing as MCP over stdio.
 */
export async function listen(socketPath: string, newServer: () => McpServer): Promise<SocketServer> {
  if (process.platform !== 'win32') {
    fs.rmSync(socketPath, { force: true });
  }
  const sockets = new Set<net.Socket>();
  const server = net.createServer((socket) => {
    sockets.add(socket);
    const mcp = newServer();
    socket.on('error', () => undefined);
    socket.on('close', () => {
      sockets.delete(socket);
      void mcp.close();
    });
    mcp.connect(new StdioServerTransport(socket, socket)).catch(() => socket.destroy());
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(socketPath, () => {
      server.off('error', reject);
      resolve();
    });
  });
  return {
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        sockets.forEach((s) => s.destroy());
      }),
  };
}
