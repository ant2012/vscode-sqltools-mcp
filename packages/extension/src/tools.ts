import { isReadOnlySql } from '@vscode-sqltools-mcp/mcp';
import type { Access, Level } from './access';
import { connectionId, resultMessages, type SqlToolsConnection, type SqlToolsResult } from './sqltools';

/** What the tools need: SQLTools (through the bridge), access control and the audit log. */
export interface ToolBackend {
  listConnections(): Promise<SqlToolsConnection[]>;
  findConnection(nameOrId: string): Promise<SqlToolsConnection | undefined>;
  query(conn: SqlToolsConnection, sql: string): Promise<SqlToolsResult[]>;
  accessOf(conn: SqlToolsConnection): Access;
  /** Asks the user in VS Code when no grant covers this access. */
  authorize(conn: SqlToolsConnection, level: Level, sql: string): Promise<boolean>;
  audit(line: string): void;
}

/** An MCP tool result: text content, flagged as an error when the call failed. */
export interface ToolResult {
  [key: string]: unknown;
  content: { type: 'text'; text: string }[];
  isError?: boolean;
}

export interface Limits {
  /** Rows returned per statement. */
  maxRows: number;
  /** Size of the whole result, in characters of JSON. */
  maxResultChars: number;
  /** How long to wait for SQLTools to answer. */
  queryTimeoutMs: number;
}

export const DEFAULT_LIMITS: Limits = { maxRows: 500, maxResultChars: 1_000_000, queryTimeoutMs: 60_000 };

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

const oneLine = (sql: string) => sql.replace(/\s+/g, ' ').trim();

export async function listConnections(backend: ToolBackend): Promise<ToolResult> {
  const connections = await backend.listConnections();
  return text(
    connections.map((c) => ({
      name: c.name,
      id: connectionId(c),
      driver: c.driver,
      database: c.database ?? null,
      server: c.server ?? null,
      access: backend.accessOf(c),
    })),
  );
}

interface Statement {
  query: string;
  columns?: string[];
  rows?: Record<string, unknown>[];
  rowCount?: number;
  truncated?: string;
  messages?: string[];
  error?: string;
}

/** Cuts rows until the JSON fits in `maxChars`, halving each statement's rows each round. */
function fit(statements: Statement[], maxChars: number): Statement[] {
  let out = statements;
  while (json(out).length > maxChars && out.some((s) => (s.rows?.length ?? 0) > 0)) {
    out = out.map((s) =>
      s.rows?.length
        ? { ...s, rows: s.rows.slice(0, Math.floor(s.rows.length / 2)), truncated: 'Rows were cut to keep the result small. Narrow the query to see more.' }
        : s,
    );
  }
  return out;
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`no answer from SQLTools after ${ms / 1000} s`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

export async function runQuery(backend: ToolBackend, args: { connection: string; sql: string }, limits: Limits = DEFAULT_LIMITS): Promise<ToolResult> {
  const conn = await backend.findConnection(args.connection);
  if (!conn) {
    return error(`No SQLTools connection named "${args.connection}". Call list_connections to see the available ones.`);
  }
  const level: Level = isReadOnlySql(args.sql) ? 'read' : 'write';
  if (!(await backend.authorize(conn, level, args.sql))) {
    backend.audit(`DENIED ${level} on "${conn.name}": ${oneLine(args.sql)}`);
    return error(`The user did not allow ${level} access to "${conn.name}" for this query.`);
  }
  backend.audit(`RUN ${level} on "${conn.name}": ${oneLine(args.sql)}`);
  let results: SqlToolsResult[];
  try {
    results = await withTimeout(backend.query(conn, args.sql), limits.queryTimeoutMs);
  } catch (e) {
    const reason = e instanceof Error ? e.message : String(e);
    backend.audit(`FAILED on "${conn.name}": ${reason}`);
    return error(`SQLTools could not run the query on ${conn.name}: ${reason}`);
  }
  const statements: Statement[] = results.map((r) => {
    const messages = resultMessages(r);
    if (r.error) return { query: r.query, error: messages.join('\n') || 'Query failed.' };
    const rows = r.results ?? [];
    return {
      query: r.query,
      columns: r.cols ?? [],
      rows: rows.slice(0, limits.maxRows),
      rowCount: rows.length,
      ...(rows.length > limits.maxRows ? { truncated: `Only the first ${limits.maxRows} rows are shown.` } : {}),
      ...(messages.length ? { messages } : {}),
    };
  });
  backend.audit(
    `DONE on "${conn.name}": ${statements.map((s) => (s.error ? `error: ${oneLine(s.error)}` : `${s.rowCount} rows`)).join('; ')}`,
  );
  const failed = statements.length > 0 && statements.every((s) => s.error);
  return { ...text(fit(statements, limits.maxResultChars)), ...(failed ? { isError: true } : {}) };
}
