import { isReadOnlySql } from '@vscode-sqltools-mcp/mcp';
import { connectionId, resultMessages, type SqlToolsConnection, type SqlToolsResult } from './sqltools';

/** The bridge calls the tools need; SqlToolsBridge implements it. */
export interface ToolBackend {
  listConnections(): Promise<SqlToolsConnection[]>;
  findConnection(nameOrId: string): Promise<SqlToolsConnection | undefined>;
  query(conn: SqlToolsConnection, sql: string): Promise<SqlToolsResult[]>;
}

/** An MCP tool result: text content, flagged as an error when the call failed. */
export interface ToolResult {
  [key: string]: unknown;
  content: { type: 'text'; text: string }[];
  isError?: boolean;
}

export const MAX_ROWS = 500;

const text = (value: unknown): ToolResult => ({ content: [{ type: 'text', text: json(value) }] });
const error = (message: string): ToolResult => ({ content: [{ type: 'text', text: message }], isError: true });

/** JSON that survives the values database drivers return (BigInt, Buffer, Date). */
export function json(value: unknown): string {
  return JSON.stringify(
    value,
    (_key, v: unknown) => {
      if (typeof v === 'bigint') return v.toString();
      if (v && typeof v === 'object' && (v as { type?: unknown }).type === 'Buffer' && Array.isArray((v as { data?: unknown }).data)) {
        return `<${(v as { data: unknown[] }).data.length} bytes>`;
      }
      return v;
    },
    2,
  );
}

export async function listConnections(backend: ToolBackend): Promise<ToolResult> {
  const connections = await backend.listConnections();
  return text(
    connections.map((c) => ({
      name: c.name,
      id: connectionId(c),
      driver: c.driver,
      database: c.database ?? null,
      server: c.server ?? null,
    })),
  );
}

export async function runQuery(backend: ToolBackend, args: { connection: string; sql: string }): Promise<ToolResult> {
  const conn = await backend.findConnection(args.connection);
  if (!conn) {
    return error(`No SQLTools connection named "${args.connection}". Call list_connections to see the available ones.`);
  }
  if (!isReadOnlySql(args.sql)) {
    return error(
      'Only read-only queries are allowed: this SQL may change data or settings, or is not a statement this server can verify as read-only. ' +
        'Use SELECT, WITH, SHOW, EXPLAIN or DESCRIBE.',
    );
  }
  let results: SqlToolsResult[];
  try {
    results = await backend.query(conn, args.sql);
  } catch (e) {
    return error(`SQLTools could not run the query on ${conn.name}: ${e instanceof Error ? e.message : String(e)}`);
  }
  const statements = results.map((r) => {
    const messages = resultMessages(r);
    if (r.error) return { query: r.query, error: messages.join('\n') || 'Query failed.' };
    const rows = r.results ?? [];
    return {
      query: r.query,
      columns: r.cols ?? [],
      rows: rows.slice(0, MAX_ROWS),
      rowCount: rows.length,
      ...(rows.length > MAX_ROWS ? { truncated: `Only the first ${MAX_ROWS} rows are shown.` } : {}),
      ...(messages.length ? { messages } : {}),
    };
  });
  const failed = statements.length > 0 && statements.every((s) => 'error' in s);
  return { ...text(statements), ...(failed ? { isError: true } : {}) };
}
