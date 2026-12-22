import { isReadOnlySql } from '@vscode-sqltools-mcp/mcp';
import type { Access, Action, Level } from './access';
import { connectionStrings, type ReportContext } from './error-reports';
import { clip, fit, json, type Statement } from './fit';
import { Cancelled, ExpectedError, TimedOut, limited } from './limited';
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

const noConnection = (name: string) =>
  error(`No SQLTools connection named "${name}". Call list_connections to see the available ones.`);

/** Logs a call that threw, reports it unless the outcome is an expected one, and tells the agent. */
function failed(backend: ToolBackend, conn: SqlToolsConnection, tool: string, action: string, e: unknown, limits: Limits): ToolResult {
  const reason = e instanceof Error ? e.message : String(e);
  if (e instanceof Cancelled) backend.audit(`CANCELLED by the agent on "${conn.name}": ${tool}. SQL already sent to SQLTools may still finish.`);
  else backend.audit(`FAILED on "${conn.name}": ${reason}`);
  if (!(e instanceof ExpectedError)) backend.report(e, reportContext(tool, conn));
  return error(clip(`SQLTools could not ${action} on ${conn.name}: ${reason}`, limits.maxResultChars));
}

const errorText = (r: SqlToolsResult) => resultMessages(r).join('\n') || 'Query failed.';

/** What a query did, for the audit log. */
const outcome = (results: SqlToolsResult[]) =>
  results.map((r) => (r.error ? `error: ${oneLine(errorText(r))}` : `${r.results?.length ?? 0} rows`)).join('; ');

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
  let sent = false;
  let gaveUp = false;
  try {
    if (!(await backend.authorize(conn, level, { sql: args.sql }, signal))) {
      backend.audit(`DENIED ${level} on "${conn.name}": ${oneLine(args.sql)}`);
      return error(`The user did not allow ${level} access to "${conn.name}" for this query.`);
    }
    backend.audit(`RUN ${level} on "${conn.name}": ${oneLine(args.sql)}`);
    // Connecting may ask the user for a password, so it doesn't count toward the query's time.
    const open = await backend.connect(conn, { signal, timeoutMs: limits.queryTimeoutMs });
    results = await limited(limits.queryTimeoutMs, signal, (s) => {
      const running = backend.query(open, args.sql, s);
      sent = true;
      // SQLTools can't cancel a query, so one we stopped waiting for may still finish: log it.
      running.then(
        (r) => gaveUp && backend.audit(`FINISHED LATE on "${conn.name}", after the agent's call ended: ${outcome(r)}`),
        (e: unknown) => gaveUp && backend.audit(`FAILED LATE on "${conn.name}", after the agent's call ended: ${e instanceof Error ? e.message : String(e)}`),
      );
      return running;
    });
  } catch (e) {
    gaveUp = sent;
    if (sent && e instanceof TimedOut) {
      backend.audit(`TIMED OUT on "${conn.name}": ${e.message}. The query may still finish.`);
      return error(
        `The outcome on ${conn.name} is unknown: ${e.message}, but the query was sent and may still be running or finish later. SQLTools can't cancel it.` +
          (level === 'write' ? ' It may change data: check whether it took effect before you run it again.' : ''),
      );
    }
    return failed(backend, conn, 'run_query', 'run the query', e, limits);
  }
  const statements: Statement[] = results.map((r) => {
    const messages = resultMessages(r);
    if (r.error) return { query: r.query, error: errorText(r) };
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
  backend.audit(`DONE on "${conn.name}": ${outcome(results)}`);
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
    return failed(backend, conn, tool.name.split(' ')[0]!, tool.action, e, limits);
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

/** The names `findTable` accepts for a table. */
const namesOf = (t: SqlToolsItem): Set<string> =>
  new Set(
    [t.label, qualifiedName(t), t.schema && `${t.schema}.${t.label}`, t.database && `${t.database}.${t.label}`, t.database && t.schema && `${t.database}.${t.schema}.${t.label}`].filter(
      (n): n is string => !!n,
    ),
  );

/**
 * Names each of `tables` so that the name leads `findTable` back to it: its qualified name, with
 * the database in front when another table answers to that name too.
 */
export function distinctNames(tables: SqlToolsItem[]): (t: SqlToolsItem) => string {
  const uses = new Map<string, number>();
  for (const t of tables) for (const n of namesOf(t)) uses.set(n, (uses.get(n) ?? 0) + 1);
  return (t) => {
    const name = qualifiedName(t);
    return (uses.get(name) ?? 0) > 1 && t.database && t.schema ? `${t.database}.${t.schema}.${t.label}` : name;
  };
}

/** Drivers report nullability as a boolean, 0/1 or 'YES'/'NO'. */
export function nullable(value: unknown): boolean | null {
  if (typeof value === 'string') return /^(yes|true|1)$/i.test(value.trim()) ? true : /^(no|false|0)$/i.test(value.trim()) ? false : null;
  if (typeof value === 'number' || typeof value === 'boolean') return !!value;
  return null;
}

const describeItem = (t: SqlToolsItem, nameOf: (t: SqlToolsItem) => string) => ({
  name: t.label,
  qualifiedName: nameOf(t),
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
  let found = tables.filter((t) => namesOf(t).has(name));
  if (!found.length) found = tables.filter((t) => [...namesOf(t)].some((n) => n.toLowerCase() === name.toLowerCase()));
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
    return { error: `"${name}" matches several tables on ${conn.name}: ${found.map(distinctNames(tables)).join(', ')}. Pass one of these names.` };
  }
  return { table };
}

export async function listTables(backend: ToolBackend, args: { connection: string }, limits: Limits = DEFAULT_LIMITS, signal?: AbortSignal): Promise<ToolResult> {
  return readTool(backend, args, { name: 'list_tables', action: 'list the tables and views' }, limits, signal, async (conn, s) => {
    const { tables, truncated } = await backend.listTables(conn, s);
    const nameOf = distinctNames(tables);
    return text({
      tables: tables.map((t) => describeItem(t, nameOf)),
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
    const list = await backend.listTables(conn, s);
    const found = findTable(list, args.table, conn);
    if ('error' in found) return error(found.error);
    const columns = await backend.columns(conn, found.table, s);
    return text({
      ...describeItem(found.table, distinctNames(list.tables)),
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
    const list = await backend.listTables(conn, s);
    const found = findTable(list, args.table, conn);
    if ('error' in found) return error(found.error);
    const [result] = await backend.showRecords(conn, found.table, limit, s);
    if (!result || result.error) return error(clip(result ? errorText(result) : 'SQLTools returned no rows.', limits.maxResultChars));
    const item = describeItem(found.table, distinctNames(list.tables));
    // Leaves room for the fields around the rows.
    const room = limits.maxResultChars - json(item).length - 50;
    const [sample] = fit([{ query: '', columns: result.cols ?? [], rows: (result.results ?? []).slice(0, limit) }], room);
    // Not every driver counts the table's rows, and the sample's size says nothing about it.
    return text({ ...item, columns: sample!.columns, rows: sample!.rows, totalRows: result.total ?? null, ...(sample!.truncated ? { truncated: sample!.truncated } : {}) });
  });
}
