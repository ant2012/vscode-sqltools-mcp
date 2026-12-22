import * as fs from 'node:fs';
import * as net from 'node:net';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { describeTable, listConnections, listTables, runQuery, sampleRows, type ToolBackend, type ToolResult } from './tools';

/**
 * Runs a tool so that an unexpected exception becomes an error result for the agent and an
 * error report, instead of a JSON-RPC failure the agent can only work around. The signal it
 * passes on aborts when the agent cancels the call or disconnects.
 */
function guarded<A>(
  backend: ToolBackend,
  name: string,
  run: (args: A, signal: AbortSignal) => Promise<ToolResult>,
): (args: A, extra: { signal: AbortSignal }) => Promise<ToolResult> {
  return async (args, { signal }) => {
    try {
      return await run(args, signal);
    } catch (e) {
      backend.report(e, { where: name });
      return { content: [{ type: 'text', text: `${name} failed inside MCP for SQLTools: ${e instanceof Error ? e.message : String(e)}` }], isError: true };
    }
  };
}

/** One MCP server per client connection, with the tools wired to SQLTools. */
export function createMcpServer(backend: ToolBackend, version: string): McpServer {
  const server = new McpServer({ name: 'sqltools', version });
  server.registerTool(
    'list_connections',
    {
      title: 'List SQLTools connections',
      description:
        'Lists the database connections configured in SQLTools for this project in VS Code: name, ID, driver, database, server, ' +
        'and the access agents have now without asking (none, read or write). Pass a name or ID to the other tools.',
      inputSchema: {},
      annotations: { readOnlyHint: true },
    },
    guarded(backend, 'list_connections', () => listConnections(backend)),
  );
  const connection = z.string().describe('Connection name or ID, from list_connections.');
  const table = z
    .string()
    .describe('Table or view name from list_tables: its name, or its qualifiedName when the name is in several schemas or databases.');
  const askRead = 'Needs read access to the connection, which the user grants in a VS Code dialog; the call waits until the user answers.';
  server.registerTool(
    'list_tables',
    {
      title: 'List tables',
      description: `Lists the tables, views and materialized views of a SQLTools connection, as the SQLTools explorer shows them. ${askRead}`,
      inputSchema: { connection },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    guarded(backend, 'list_tables', (args: { connection: string }, signal) => listTables(backend, args, undefined, signal)),
  );
  server.registerTool(
    'describe_table',
    {
      title: 'Describe a table',
      description: `Lists a table's or view's columns: name, data type, nullability, default, and whether it is part of a primary or foreign key. ${askRead}`,
      inputSchema: { connection, table },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    guarded(backend, 'describe_table', (args: { connection: string; table: string }, signal) => describeTable(backend, args, undefined, signal)),
  );
  server.registerTool(
    'sample_rows',
    {
      title: 'Sample rows',
      description: `Returns the first rows of a table or view, and its total row count (null if the driver doesn't give one). ${askRead}`,
      inputSchema: {
        connection,
        table,
        limit: z.number().int().min(1).max(500).optional().describe('How many rows, 1 to 500. Default 10.'),
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    guarded(backend, 'sample_rows', (args: { connection: string; table: string; limit?: number }, signal) =>
      sampleRows(backend, args, undefined, signal),
    ),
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
        connection,
        sql: z.string().describe('The SQL to run. Several statements may be separated by semicolons.'),
      },
      annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
    },
    guarded(backend, 'run_query', (args: { connection: string; sql: string }, signal) => runQuery(backend, args, undefined, signal)),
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
