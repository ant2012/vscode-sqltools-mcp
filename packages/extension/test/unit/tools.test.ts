import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_LIMITS, json, listConnections, runQuery, type ToolBackend } from '../../src/tools';
import type { SqlToolsConnection, SqlToolsResult } from '../../src/sqltools';

const pg: SqlToolsConnection = { name: 'Local PG', driver: 'PostgreSQL', server: 'localhost', database: 'shop' };

function backend(results: SqlToolsResult[] | Error | Promise<never> = [], allow = true) {
  const audit: string[] = [];
  const b = {
    listConnections: async () => [pg],
    findConnection: async (n: string) => (n === 'Local PG' ? pg : undefined),
    query: vi.fn(async () => {
      if (results instanceof Error) throw results;
      return results;
    }),
    accessOf: () => 'read' as const,
    authorize: vi.fn(async () => allow),
    audit: (line: string) => void audit.push(line),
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
    expect(b.authorize).toHaveBeenCalledWith(pg, 'read', 'select 1 as n');
    expect(r.isError).toBeUndefined();
    expect(parse(r)).toEqual([{ query: 'select 1 as n', columns: ['n'], rows: [{ n: 1 }], rowCount: 1 }]);
    expect(audit).toEqual(['RUN read on "Local PG": select 1 as n', 'DONE on "Local PG": 1 rows']);
  });

  it('asks for write access for anything else', async () => {
    const { b } = backend([result({ query: 'delete from t' })]);
    await runQuery(b, { connection: 'Local PG', sql: 'DELETE FROM t' });
    expect(b.authorize).toHaveBeenCalledWith(pg, 'write', 'DELETE FROM t');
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
    expect(r.content[0].text).toMatch(/no answer from SQLTools/);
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
