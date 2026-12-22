import { isReadOnlySql } from '@vscode-sqltools-mcp/mcp';
import type { Access, Action, Level } from './access';
import { connectionStrings, type ReportContext } from './error-reports';
import { Cancelled, ExpectedError, limited } from './limited';
import { connectionId, ItemType, resultMessages, type ConnectOptions, type SqlToolsConnection, type SqlToolsItem, type SqlToolsResult, type TableList } from './sqltools';

/** What the tools need: SQLTools (through the bridge), access control and the audit log. */
export interface ToolBackend {
  listConnections(): Promise<SqlToolsConnection[]>;
  findConnection(nameOrId: string): Promise<SqlToolsConnection | undefined>;
  /** Opens the connection, asking the user for a password if it needs one. */
  connect(conn: SqlToolsConnection, options: ConnectOptions): Promise<SqlToolsConnection>;
  query(conn: SqlToolsConnection, sql: string, signal: AbortSignal): Promise<SqlToolsResult[]>;
  listTables(conn: SqlToolsConnection, signal: AbortSignal): Promise<TableList>;
  columns(conn: SqlToolsConnection, table: SqlToolsItem, signal: AbortSignal): Promise<SqlToolsItem[]>;
  showRecords(conn: SqlToolsConnection, table: SqlToolsItem, limit: number, signal: AbortSignal): Promise<SqlToolsResult[]>;
  accessOf(conn: SqlToolsConnection): Access;
  /** Asks the user in VS Code when no grant covers this access. Throws Cancelled if `signal` aborts first. */
  authorize(conn: SqlToolsConnection, level: Level, action: Action, signal?: AbortSignal): Promise<boolean>;
  audit(line: string): void;
  /** Sends an error report for a failure in this extension or SQLTools (not for expected outcomes). */
  report(error: unknown, context: ReportContext): void;
}

/** What an error report may say about a connection: its driver, and the strings to scrub. */
export const reportContext = (where: string, conn: SqlToolsConnection): ReportContext => ({
  where,
  driver: conn.driver,
  secrets: connectionStrings(conn),
});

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

const noConnection = (name: string) =>
  error(`No SQLTools connection named "${name}". Call list_connections to see the available ones.`);

/** Logs a call that threw, reports it unless the outcome is an expected one, and tells the agent. */
function failed(backend: ToolBackend, conn: SqlToolsConnection, tool: string, action: string, e: unknown): ToolResult {
  const reason = e instanceof Error ? e.message : String(e);
  if (e instanceof Cancelled) backend.audit(`CANCELLED by the agent on "${conn.name}": ${tool}. SQL already sent to SQLTools may still finish.`);
  else backend.audit(`FAILED on "${conn.name}": ${reason}`);
  if (!(e instanceof ExpectedError)) backend.report(e, reportContext(tool, conn));
  return error(`SQLTools could not ${action} on ${conn.name}: ${reason}`);
}

export async function runQuery(
  backend: ToolBackend,
  args: { connection: string; sql: string },
  limits: Limits = DEFAULT_LIMITS,
  signal?: AbortSignal,
): Promise<ToolResult> {
  const conn = await backend.findConnection(args.connection);
  if (!conn) return noConnection(args.connection);
  const level: Level = isReadOnlySql(args.sql) ? 'read' : 'write';
  let results: SqlToolsResult[];
  try {
    if (!(await backend.authorize(conn, level, { sql: args.sql }, signal))) {
      backend.audit(`DENIED ${level} on "${conn.name}": ${oneLine(args.sql)}`);
      return error(`The user did not allow ${level} access to "${conn.name}" for this query.`);
    }
    backend.audit(`RUN ${level} on "${conn.name}": ${oneLine(args.sql)}`);
    // Connecting may ask the user for a password, so it doesn't count toward the query's time.
    const open = await backend.connect(conn, { signal, timeoutMs: limits.queryTimeoutMs });
    results = await limited(limits.queryTimeoutMs, signal, (s) => backend.query(open, args.sql, s));
  } catch (e) {
    return failed(backend, conn, 'run_query', 'run the query', e);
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
  const allFailed = statements.length > 0 && statements.every((s) => s.error);
  return { ...text(fit(statements, limits.maxResultChars)), ...(allFailed ? { isError: true } : {}) };
}

/**
 * Runs a schema tool: asks for read access, then calls SQLTools with the timeout, writing the
 * call and its outcome to the audit log.
 */
async function readTool(
  backend: ToolBackend,
  args: { connection: string },
  tool: { name: string; action: string },
  limits: Limits,
  signal: AbortSignal | undefined,
  work: (conn: SqlToolsConnection, signal: AbortSignal) => Promise<ToolResult>,
): Promise<ToolResult> {
  const conn = await backend.findConnection(args.connection);
  if (!conn) return noConnection(args.connection);
  try {
    if (!(await backend.authorize(conn, 'read', { tool: tool.action }, signal))) {
      backend.audit(`DENIED read on "${conn.name}": ${tool.name}`);
      return error(`The user did not allow read access to "${conn.name}".`);
    }
    backend.audit(`RUN read on "${conn.name}": ${tool.name}`);
    const open = await backend.connect(conn, { signal, timeoutMs: limits.queryTimeoutMs });
    const result = await limited(limits.queryTimeoutMs, signal, (s) => work(open, s));
    backend.audit(`DONE on "${conn.name}": ${tool.name}${result.isError ? ' (error)' : ''}`);
    return result;
  } catch (e) {
    return failed(backend, conn, tool.name.split(' ')[0]!, tool.action, e);
  }
}

const TABLE_KIND: Record<string, string> = {
  [ItemType.table]: 'table',
  [ItemType.view]: 'view',
  [ItemType.materializedView]: 'materialized view',
};

/** The name to show for a table: schema-qualified, or database-qualified when the driver has no schemas. */
export function qualifiedName(t: SqlToolsItem): string {
  const prefix = t.schema || t.database;
  return prefix ? `${prefix}.${t.label}` : t.label;
}

/** Drivers report nullability as a boolean, 0/1 or 'YES'/'NO'. */
export function nullable(value: unknown): boolean | null {
  if (typeof value === 'string') return /^(yes|true|1)$/i.test(value.trim()) ? true : /^(no|false|0)$/i.test(value.trim()) ? false : null;
  if (typeof value === 'number' || typeof value === 'boolean') return !!value;
  return null;
}

const describeItem = (t: SqlToolsItem) => ({
  name: t.label,
  qualifiedName: qualifiedName(t),
  type: TABLE_KIND[t.type] ?? t.type,
  ...(t.schema ? { schema: t.schema } : {}),
  ...(t.database ? { database: t.database } : {}),
});

/**
 * Finds `name` among the tables the driver listed. Only the driver's own items reach SQLTools,
 * never the agent's text, because drivers put table names into SQL without escaping them.
 */
export function findTable(
  { tables, truncated }: TableList,
  name: string,
  conn: SqlToolsConnection,
): { table: SqlToolsItem } | { error: string } {
  const names = (t: SqlToolsItem) =>
    [t.label, qualifiedName(t), t.schema && `${t.schema}.${t.label}`, t.database && `${t.database}.${t.label}`, t.database && t.schema && `${t.database}.${t.schema}.${t.label}`].filter(
      (n): n is string => !!n,
    );
  let found = tables.filter((t) => names(t).includes(name));
  if (!found.length) found = tables.filter((t) => names(t).some((n) => n.toLowerCase() === name.toLowerCase()));
  if (found.length > 1) {
    const inDefault = found.filter((t) => !t.database || t.database === conn.database);
    if (inDefault.length) found = inDefault;
  }
  const [table] = found;
  if (!table && truncated) {
    return {
      error: `"${name}" is not among the first ${tables.length} tables of ${conn.name}, and the database has more than this tool can list. It may still exist: use run_query to read it or the database's catalog.`,
    };
  }
  if (!table) return { error: `No table or view named "${name}" on ${conn.name}. Call list_tables to see them.` };
  if (found.length > 1) {
    return { error: `"${name}" matches several tables on ${conn.name}: ${found.map(qualifiedName).join(', ')}. Pass one of these names.` };
  }
  return { table };
}

export async function listTables(backend: ToolBackend, args: { connection: string }, limits: Limits = DEFAULT_LIMITS, signal?: AbortSignal): Promise<ToolResult> {
  return readTool(backend, args, { name: 'list_tables', action: 'list the tables and views' }, limits, signal, async (conn, s) => {
    const { tables, truncated } = await backend.listTables(conn, s);
    return text({
      tables: tables.map(describeItem),
      ...(truncated ? { truncated: 'Not every table is listed: the database has too many. Use run_query on its catalog to see the rest.' } : {}),
    });
  });
}

export async function describeTable(
  backend: ToolBackend,
  args: { connection: string; table: string },
  limits: Limits = DEFAULT_LIMITS,
  signal?: AbortSignal,
): Promise<ToolResult> {
  const action = `describe the columns of "${args.table}"`;
  return readTool(backend, args, { name: `describe_table ${args.table}`, action }, limits, signal, async (conn, s) => {
    const found = findTable(await backend.listTables(conn, s), args.table, conn);
    if ('error' in found) return error(found.error);
    const columns = await backend.columns(conn, found.table, s);
    return text({
      ...describeItem(found.table),
      columns: columns.map((c) => ({
        name: c.label,
        dataType: c.dataType ?? null,
        ...(c.detail ? { detail: c.detail } : {}),
        nullable: nullable(c.isNullable),
        default: c.defaultValue ?? null,
        primaryKey: !!c.isPk,
        foreignKey: !!c.isFk,
      })),
    });
  });
}

export async function sampleRows(
  backend: ToolBackend,
  args: { connection: string; table: string; limit?: number },
  limits: Limits = DEFAULT_LIMITS,
  signal?: AbortSignal,
): Promise<ToolResult> {
  const limit = Math.max(1, Math.min(args.limit ?? 10, limits.maxRows));
  const action = `read the first ${limit} rows of "${args.table}"`;
  return readTool(backend, args, { name: `sample_rows ${args.table} (${limit})`, action }, limits, signal, async (conn, s) => {
    const found = findTable(await backend.listTables(conn, s), args.table, conn);
    if ('error' in found) return error(found.error);
    const [result] = await backend.showRecords(conn, found.table, limit, s);
    if (!result || result.error) return error(resultMessages(result ?? ({} as SqlToolsResult)).join('\n') || 'SQLTools returned no rows.');
    const [statement] = fit(
      [{ query: result.query, columns: result.cols ?? [], rows: (result.results ?? []).slice(0, limit), rowCount: result.total ?? result.results?.length ?? 0 }],
      limits.maxResultChars,
    );
    return text({ ...describeItem(found.table), columns: statement!.columns, rows: statement!.rows, totalRows: statement!.rowCount, ...(statement!.truncated ? { truncated: statement!.truncated } : {}) });
  });
}
