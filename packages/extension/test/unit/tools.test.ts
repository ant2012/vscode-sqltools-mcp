import { describe, expect, it, vi } from 'vitest';
import { json } from '../../src/fit';
import { DEFAULT_LIMITS, describeTable, distinctNames, findTable, nullable, listConnections, listTables, runQuery, sampleRows, type ToolBackend } from '../../src/tools';
import { ExpectedError } from '../../src/limited';
import { ItemType, SqlToolsBridge, type SqlToolsApi, type SqlToolsConnection, type SqlToolsItem, type SqlToolsResult, type TableList } from '../../src/sqltools';

const pg: SqlToolsConnection = { name: 'Local PG', driver: 'PostgreSQL', server: 'localhost', database: 'shop' };

const TABLES: SqlToolsItem[] = [
  { label: 'customers', type: ItemType.table, schema: 'public', database: 'shop' },
  { label: 'customers', type: ItemType.table, schema: 'archive', database: 'shop' },
  { label: 'orders', type: ItemType.table, schema: 'public', database: 'shop' },
  { label: 'customer_revenue', type: ItemType.view, schema: 'public', database: 'shop' },
];
const COLUMNS: SqlToolsItem[] = [
  { label: 'id', type: ItemType.column, dataType: 'integer', isNullable: false, isPk: true, isFk: false, defaultValue: null },
  { label: 'name', type: ItemType.column, dataType: 'varchar', detail: 'VARCHAR(100), NOT NULL', isNullable: false, isPk: false, isFk: false },
];

function backend(results: SqlToolsResult[] | Error | Promise<never> = [], allow = true) {
  const audit: string[] = [];
  const b = {
    listConnections: async () => [pg],
    findConnection: async (n: string) => (n === 'Local PG' ? pg : undefined),
    connect: vi.fn(async (c: SqlToolsConnection) => c),
    query: vi.fn(async () => {
      if (results instanceof Error) throw results;
      return results;
    }),
    listTables: vi.fn(async (): Promise<TableList> => ({ tables: TABLES })),
    columns: vi.fn(async () => COLUMNS),
    showRecords: vi.fn(async () => [result({ query: 'SELECT * FROM "public"."customers" LIMIT 2', cols: ['id'], results: [{ id: 1 }, { id: 2 }], total: 5 })]),
    accessOf: () => 'read' as const,
    authorize: vi.fn(async () => allow),
    audit: (line: string) => void audit.push(line),
    report: vi.fn(),
  } satisfies ToolBackend;
  return { b, audit };
}

const result = (over: Partial<SqlToolsResult>): SqlToolsResult => ({
  requestId: 'r',
  resultId: 'x',
  connId: 'c',
  cols: [],
  results: [],
  query: 'q',
  ...over,
});

const parse = (r: { content: { text: string }[] }) => JSON.parse(r.content[0].text);

describe('list_connections', () => {
  it('lists name, ID, driver, database, server and current access', async () => {
    expect(parse(await listConnections(backend().b))).toEqual([
      { name: 'Local PG', id: 'Local PG|PostgreSQL|localhost|shop', driver: 'PostgreSQL', database: 'shop', server: 'localhost', access: 'read' },
    ]);
  });
});

describe('run_query', () => {
  it('asks for read access for read-only SQL, runs it and logs it', async () => {
    const { b, audit } = backend([result({ query: 'select 1 as n', cols: ['n'], results: [{ n: 1 }] })]);
    const r = await runQuery(b, { connection: 'Local PG', sql: 'select 1 as n' });
    expect(b.authorize).toHaveBeenCalledWith(pg, 'read', { sql: 'select 1 as n' }, undefined);
    expect(r.isError).toBeUndefined();
    expect(parse(r)).toEqual([{ query: 'select 1 as n', columns: ['n'], rows: [{ n: 1 }], rowCount: 1 }]);
    expect(audit).toEqual(['RUN read on "Local PG": select 1 as n', 'DONE on "Local PG": 1 rows']);
  });

  it('asks for write access for anything else', async () => {
    const { b } = backend([result({ query: 'delete from t' })]);
    await runQuery(b, { connection: 'Local PG', sql: 'DELETE FROM t' });
    expect(b.authorize).toHaveBeenCalledWith(pg, 'write', { sql: 'DELETE FROM t' }, undefined);
    expect(b.query).toHaveBeenCalled();
  });

  it('does not run SQL the user did not allow', async () => {
    const { b, audit } = backend([], false);
    const r = await runQuery(b, { connection: 'Local PG', sql: 'DELETE FROM t' });
    expect(r.isError).toBe(true);
    expect(r.content[0].text).toMatch(/did not allow write access/);
    expect(b.query).not.toHaveBeenCalled();
    expect(audit).toEqual(['DENIED write on "Local PG": DELETE FROM t']);
  });

  it('reports an unknown connection without asking', async () => {
    const { b } = backend();
    const r = await runQuery(b, { connection: 'nope', sql: 'select 1' });
    expect(r.isError).toBe(true);
    expect(r.content[0].text).toMatch(/list_connections/);
    expect(b.authorize).not.toHaveBeenCalled();
  });

  it(`truncates to ${DEFAULT_LIMITS.maxRows} rows`, async () => {
    const rows = Array.from({ length: DEFAULT_LIMITS.maxRows + 10 }, (_, i) => ({ i }));
    const [statement] = parse(await runQuery(backend([result({ cols: ['i'], results: rows })]).b, { connection: 'Local PG', sql: 'select i' }));
    expect(statement.rows).toHaveLength(DEFAULT_LIMITS.maxRows);
    expect(statement.rowCount).toBe(DEFAULT_LIMITS.maxRows + 10);
    expect(statement.truncated).toBeDefined();
  });

  it('cuts rows to keep the result under the size limit', async () => {
    const rows = Array.from({ length: 100 }, (_, i) => ({ i, pad: 'x'.repeat(100) }));
    const r = await runQuery(backend([result({ cols: ['i', 'pad'], results: rows })]).b, { connection: 'Local PG', sql: 'select i' }, { ...DEFAULT_LIMITS, maxResultChars: 3000 });
    expect(r.content[0].text.length).toBeLessThanOrEqual(3000);
    const [statement] = parse(r);
    expect(statement.rows.length).toBeLessThan(100);
    expect(statement.rowCount).toBe(100);
    expect(statement.truncated).toMatch(/cut/);
  });

  it('gives up waiting after the timeout', async () => {
    const never = new Promise<never>(() => undefined);
    const { b } = backend();
    b.query.mockReturnValueOnce(never);
    const r = await runQuery(b, { connection: 'Local PG', sql: 'select 1' }, { ...DEFAULT_LIMITS, queryTimeoutMs: 20 });
    expect(r.isError).toBe(true);
    expect(r.content[0].text).toMatch(/outcome on Local PG is unknown: no answer from SQLTools/);
    expect(r.content[0].text).not.toMatch(/before you run it again/);
    expect(b.report).not.toHaveBeenCalled();
  });

  it('keeps the result under the size limit when there are no rows to cut', async () => {
    const limits = { ...DEFAULT_LIMITS, maxResultChars: 1000 };
    const run = async (r: SqlToolsResult[] | Error) => (await runQuery(backend(r).b, { connection: 'Local PG', sql: 'select 1' }, limits)).content[0].text;
    const long = 'x'.repeat(5000);
    for (const [what, r] of Object.entries({
      query: [result({ query: long })],
      error: [result({ error: true, messages: [long] })],
      messages: [result({ messages: Array.from({ length: 500 }, () => 'note') })],
      columns: [result({ cols: Array.from({ length: 500 }, (_, i) => `column_${i}`) })],
      statements: Array.from({ length: 200 }, () => result({ query: long })),
    })) {
      const text = await run(r);
      expect(text.length, what).toBeLessThanOrEqual(1000);
      expect(text, what).toMatch(/\[cut, 5000 characters in all\]|more\]|left out/);
      expect(() => JSON.parse(text), what).not.toThrow();
    }
    const thrown = await run(new Error(long));
    expect(thrown.length).toBeLessThanOrEqual(1000);
    expect(thrown).toMatch(/^SQLTools could not run the query on Local PG: x+… \[cut/);
  });

  it('cuts a long query before it cuts rows', async () => {
    const r = await runQuery(
      backend([result({ query: 'x'.repeat(5000), cols: ['i'], results: [{ i: 1 }, { i: 2 }] })]).b,
      { connection: 'Local PG', sql: 'select i' },
      { ...DEFAULT_LIMITS, maxResultChars: 1000 },
    );
    expect(parse(r)[0].rows).toEqual([{ i: 1 }, { i: 2 }]);
  });

  it('marks the call as failed when every statement failed', async () => {
    const r = await runQuery(backend([result({ error: true, messages: [{ message: 'no such table' }] })]).b, {
      connection: 'Local PG',
      sql: 'select * from t',
    });
    expect(r.isError).toBe(true);
    expect(parse(r)).toEqual([{ query: 'q', error: 'no such table' }]);
  });

  it('reports SQLTools failures', async () => {
    const r = await runQuery(backend(new Error('Connection not found')).b, { connection: 'Local PG', sql: 'select 1' });
    expect(r.isError).toBe(true);
    expect(r.content[0].text).toMatch(/Connection not found/);
  });
});

describe('json', () => {
  it('handles BigInt and Buffers', () => {
    expect(JSON.parse(json({ a: 10n, b: Buffer.from('abc') }))).toEqual({ a: '10', b: '<3 bytes>' });
  });
});

describe('findTable', () => {
  const mysql: SqlToolsConnection = { name: 'My', driver: 'MySQL', database: 'shop' };
  const my: SqlToolsItem[] = [
    { label: 'customers', type: ItemType.table, schema: 'shop', database: 'shop' },
    { label: 'customers', type: ItemType.table, schema: 'old', database: 'old' },
  ];
  it('takes a bare name, preferring the connection\'s database', () => {
    expect(findTable({ tables: my }, 'customers', mysql)).toEqual({ table: my[0] });
    expect(findTable({ tables: my }, 'old.customers', mysql)).toEqual({ table: my[1] });
  });
  it('asks for a qualified name when a bare name is ambiguous, and falls back to any case', () => {
    expect(findTable({ tables: TABLES }, 'customers', pg)).toEqual({ error: expect.stringContaining('public.customers, archive.customers') });
    expect(findTable({ tables: TABLES }, 'ARCHIVE.Customers', pg)).toEqual({ table: TABLES[1] });
    expect(findTable({ tables: TABLES }, 'shop.public.orders', pg)).toEqual({ table: TABLES[2] });
  });
  it('says when nothing matches', () => {
    expect(findTable({ tables: TABLES }, 'nope', pg)).toEqual({ error: expect.stringContaining('No table or view named "nope"') });
  });
  it('does not claim a table is missing when the list was cut', () => {
    expect(findTable({ tables: TABLES, truncated: true }, 'nope', pg)).toEqual({ error: expect.stringContaining('It may still exist') });
  });
});

describe('distinctNames', () => {
  const inTwo: SqlToolsItem[] = ['a', 'b'].map((database) => ({ label: 'users', type: ItemType.table, schema: 'dbo', database }));
  const mssql: SqlToolsConnection = { name: 'MS', driver: 'MSSQL', database: 'main' };

  it('adds the database only when another table answers to the same name', () => {
    expect(TABLES.map(distinctNames(TABLES))).toEqual(['public.customers', 'archive.customers', 'public.orders', 'public.customer_revenue']);
    expect(inTwo.map(distinctNames(inTwo))).toEqual(['a.dbo.users', 'b.dbo.users']);
    // "dbo" is a schema of one and the database of the other.
    const crossed: SqlToolsItem[] = [inTwo[0]!, { label: 'users', type: ItemType.table, schema: 'x', database: 'dbo' }];
    expect(crossed.map(distinctNames(crossed))).toEqual(['a.dbo.users', 'x.users']);
  });

  it('gives names that lead back to the table, in the list and in suggestions', async () => {
    expect(findTable({ tables: inTwo }, 'dbo.users', mssql)).toEqual({ error: expect.stringContaining('a.dbo.users, b.dbo.users') });
    const { b } = backend();
    b.listTables.mockResolvedValue({ tables: inTwo });
    const { tables } = parse(await listTables(b, { connection: 'Local PG' })) as { tables: { qualifiedName: string; database: string }[] };
    for (const [i, t] of tables.entries()) expect(findTable({ tables: inTwo }, t.qualifiedName, mssql)).toEqual({ table: inTwo[i] });
    expect(parse(await describeTable(b, { connection: 'Local PG', table: 'b.dbo.users' }))).toMatchObject({ qualifiedName: 'b.dbo.users', database: 'b' });
  });
});

describe('schema tools', () => {
  it('list_tables asks for read access and lists tables and views with their schema', async () => {
    const { b, audit } = backend();
    const r = parse(await listTables(b, { connection: 'Local PG' }));
    expect(b.authorize).toHaveBeenCalledWith(pg, 'read', { tool: 'list the tables and views' }, undefined);
    expect(r.tables[3]).toEqual({ name: 'customer_revenue', qualifiedName: 'public.customer_revenue', type: 'view', schema: 'public', database: 'shop' });
    expect(audit).toEqual(['RUN read on "Local PG": list_tables', 'DONE on "Local PG": list_tables']);
  });

  it('list_tables says when the list was cut', async () => {
    const { b } = backend();
    b.listTables.mockResolvedValueOnce({ tables: [], truncated: true });
    expect(parse(await listTables(b, { connection: 'Local PG' })).truncated).toMatch(/Not every table/);
  });

  it('describe_table returns the columns of the table the driver listed', async () => {
    const { b } = backend();
    const r = parse(await describeTable(b, { connection: 'Local PG', table: 'public.customers' }));
    expect(b.columns).toHaveBeenCalledWith(pg, TABLES[0], expect.any(AbortSignal));
    expect(b.authorize).toHaveBeenCalledWith(pg, 'read', { tool: 'describe the columns of "public.customers"' }, undefined);
    expect(r.qualifiedName).toBe('public.customers');
    expect(r.columns).toEqual([
      { name: 'id', dataType: 'integer', nullable: false, default: null, primaryKey: true, foreignKey: false },
      { name: 'name', dataType: 'varchar', detail: 'VARCHAR(100), NOT NULL', nullable: false, default: null, primaryKey: false, foreignKey: false },
    ]);
  });

  it('describe_table errors on an unknown table without calling the driver with it', async () => {
    const { b } = backend();
    const r = await describeTable(b, { connection: 'Local PG', table: 'x`; DROP TABLE t; --' });
    expect(r.isError).toBe(true);
    expect(b.columns).not.toHaveBeenCalled();
  });

  it('sample_rows returns rows and the total, and keeps the limit within maxRows', async () => {
    const { b } = backend();
    const r = parse(await sampleRows(b, { connection: 'Local PG', table: 'orders', limit: 2 }));
    expect(b.showRecords).toHaveBeenCalledWith(pg, TABLES[2], 2, expect.any(AbortSignal));
    expect(r).toMatchObject({ qualifiedName: 'public.orders', columns: ['id'], rows: [{ id: 1 }, { id: 2 }], totalRows: 5 });
    await sampleRows(b, { connection: 'Local PG', table: 'orders', limit: 10_000 });
    expect(b.showRecords).toHaveBeenLastCalledWith(pg, TABLES[2], DEFAULT_LIMITS.maxRows, expect.any(AbortSignal));
  });

  it('sample_rows does not pass off the sample size as the total', async () => {
    const { b } = backend();
    b.showRecords.mockResolvedValueOnce([result({ cols: ['id'], results: [{ id: 1 }, { id: 2 }] })]);
    const r = parse(await sampleRows(b, { connection: 'Local PG', table: 'orders', limit: 2 }));
    expect(r.rows).toHaveLength(2);
    expect(r.totalRows).toBeNull();
    b.showRecords.mockResolvedValueOnce([result({ total: 0 })]);
    expect(parse(await sampleRows(b, { connection: 'Local PG', table: 'orders' })).totalRows).toBe(0);
  });

  it('sample_rows keeps the whole result under the size limit', async () => {
    const { b } = backend();
    b.showRecords.mockResolvedValueOnce([result({ cols: Array.from({ length: 500 }, (_, i) => `c${i}`), results: [{ pad: 'x'.repeat(5000) }], total: 1 })]);
    const r = await sampleRows(b, { connection: 'Local PG', table: 'orders' }, { ...DEFAULT_LIMITS, maxResultChars: 1000 });
    expect(r.content[0].text.length).toBeLessThanOrEqual(1000);
  });

  it('a denied schema tool never reaches SQLTools', async () => {
    const { b, audit } = backend([], false);
    const r = await sampleRows(b, { connection: 'Local PG', table: 'orders' });
    expect(r.isError).toBe(true);
    expect(b.listTables).not.toHaveBeenCalled();
    expect(audit).toEqual(['DENIED read on "Local PG": sample_rows orders (10)']);
  });

  it('reports SQLTools errors', async () => {
    const { b } = backend();
    b.listTables.mockRejectedValueOnce(new Error('boom'));
    const r = await listTables(b, { connection: 'Local PG' });
    expect(r).toMatchObject({ isError: true, content: [{ text: 'SQLTools could not list the tables and views on Local PG: boom' }] });
  });
});

describe('nullable', () => {
  it('reads booleans, numbers and YES/NO, the ways drivers report it', () => {
    expect([true, false, 1, 0, 'YES', 'NO', 'no ', undefined, 'maybe'].map(nullable)).toEqual([true, false, true, false, true, false, false, null, null]);
  });
});

describe('error reports', () => {
  it('reports a SQLTools failure with the tool, the driver and the connection\'s strings to scrub', async () => {
    const { b } = backend(new Error('boom'));
    await runQuery(b, { connection: 'Local PG', sql: 'select 1' });
    expect(b.report).toHaveBeenCalledWith(expect.any(Error), {
      where: 'run_query',
      driver: 'PostgreSQL',
      secrets: expect.arrayContaining(['Local PG', 'localhost', 'shop']),
    });
  });

  it('reports schema tool failures under the tool name', async () => {
    const { b } = backend();
    b.listTables.mockRejectedValueOnce(new Error('boom'));
    await describeTable(b, { connection: 'Local PG', table: 'orders' });
    expect(b.report).toHaveBeenCalledWith(expect.any(Error), expect.objectContaining({ where: 'describe_table' }));
  });

  it('does not report expected outcomes: denials, unknown connections or tables, SQL errors', async () => {
    const denied = backend([], false);
    await runQuery(denied.b, { connection: 'Local PG', sql: 'select 1' });
    const { b } = backend([result({ error: true, messages: ['syntax error'] })]);
    await runQuery(b, { connection: 'Local PG', sql: 'selec 1' });
    await runQuery(b, { connection: 'nope', sql: 'select 1' });
    await describeTable(b, { connection: 'Local PG', table: 'nope' });
    expect(denied.b.report).not.toHaveBeenCalled();
    expect(b.report).not.toHaveBeenCalled();
  });
});

describe('time limit and cancelling', () => {
  const locked: SqlToolsConnection = { ...pg, askForPassword: true };

  /** The real bridge over a fake SQLTools, so these tests see what would reach the database. */
  function withBridge(askPassword: () => Promise<string | undefined>, answer: () => Promise<SqlToolsResult[]> = async () => []) {
    const sent: unknown[] = [];
    const methods: string[] = [];
    const api = {
      client: {
        sendRequest: async (method: string, params: { args: unknown[] }) => {
          methods.push(method);
          if (method === 'connection/ConnectRequest') return { ...locked };
          if (method !== 'connection/RunCommandRequest') return undefined;
          sent.push(params.args[0]);
          return answer();
        },
      },
    } as unknown as SqlToolsApi;
    const bridge = new SqlToolsBridge(api, askPassword);
    const { b, audit } = backend();
    const real: ToolBackend = { ...b, findConnection: async () => locked, connect: (c, o) => bridge.connect(c, o), query: (c, sql, s) => bridge.query(c, sql, s) };
    return { real, audit, sent, methods, report: b.report };
  }
  const later = (ms: number) => new Promise((r) => setTimeout(r, ms));

  it('gives the user more time for the password than SQLTools has for the query', async () => {
    const t = withBridge(async () => (await later(60), 'secret'));
    const r = await runQuery(t.real, { connection: 'Local PG', sql: 'DELETE FROM t' }, { ...DEFAULT_LIMITS, queryTimeoutMs: 20 });
    expect(r.isError).toBeUndefined();
    expect(t.sent).toEqual(['DELETE FROM t']);
  });

  it.each([
    ['finishes', async () => [result({ results: [{ n: 1 }] })], /FINISHED LATE .*: 1 rows/],
    ['fails', async () => Promise.reject(new Error('gone')), /FAILED LATE .*: gone/],
  ])('says a write may still finish after the timeout, then logs and releases it when it %s', async (_how, end, logged) => {
    const t = withBridge(async () => 'secret', async () => (await later(60), end()));
    const r = await runQuery(t.real, { connection: 'Local PG', sql: 'DELETE FROM t' }, { ...DEFAULT_LIMITS, queryTimeoutMs: 20 });
    expect(r.isError).toBe(true);
    expect(r.content[0].text).toMatch(/may still be running.*check whether it took effect before you run it again/);
    expect(t.audit.at(-1)).toMatch(/TIMED OUT/);
    expect(t.methods).not.toContain('connection/ReleaseResultsRequest');
    await vi.waitFor(() => expect(t.audit.at(-1)).toMatch(logged));
    expect(t.methods.at(-1)).toBe('connection/ReleaseResultsRequest');
    expect(t.report).not.toHaveBeenCalled();
  });

  it('runs nothing when the agent cancels while the password box is open', async () => {
    const agent = new AbortController();
    const t = withBridge(async () => (agent.abort(), 'secret'));
    const r = await runQuery(t.real, { connection: 'Local PG', sql: 'DELETE FROM t' }, DEFAULT_LIMITS, agent.signal);
    expect(r.isError).toBe(true);
    expect(t.sent).toEqual([]);
    expect(t.audit.at(-1)).toMatch(/CANCELLED/);
    expect(t.report).not.toHaveBeenCalled();
  });

  it('does not report a password box the user closed', async () => {
    const t = withBridge(async () => undefined);
    const r = await runQuery(t.real, { connection: 'Local PG', sql: 'SELECT 1' });
    expect(r.content[0].text).toMatch(/No password given/);
    expect(t.report).not.toHaveBeenCalled();
  });

  it('stops a schema tool before its next request after the timeout', async () => {
    const { b } = backend();
    let signal: AbortSignal | undefined;
    b.listTables.mockImplementationOnce(((_c: unknown, s: AbortSignal) => ((signal = s), new Promise(() => undefined))) as never);
    const r = await listTables(b, { connection: 'Local PG' }, { ...DEFAULT_LIMITS, queryTimeoutMs: 20 });
    expect(r.isError).toBe(true);
    expect(signal?.reason).toBeInstanceOf(ExpectedError);
  });
});
