import { describe, expect, it, vi } from 'vitest';
import { MAX_ROWS, json, listConnections, runQuery, type ToolBackend } from '../../src/tools';
import type { SqlToolsConnection, SqlToolsResult } from '../../src/sqltools';

const pg: SqlToolsConnection = { name: 'Local PG', driver: 'PostgreSQL', server: 'localhost', database: 'shop' };

function backend(results: SqlToolsResult[] | Error = []): ToolBackend & { query: ReturnType<typeof vi.fn> } {
  return {
    listConnections: async () => [pg],
    findConnection: async (n) => (n === 'Local PG' ? pg : undefined),
    query: vi.fn(async () => {
      if (results instanceof Error) throw results;
      return results;
    }),
  };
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
  it('lists name, ID, driver, database and server', async () => {
    expect(parse(await listConnections(backend()))).toEqual([
      { name: 'Local PG', id: 'Local PG|PostgreSQL|localhost|shop', driver: 'PostgreSQL', database: 'shop', server: 'localhost' },
    ]);
  });
});

describe('run_query', () => {
  it('returns columns and rows per statement', async () => {
    const b = backend([result({ query: 'select 1 as n', cols: ['n'], results: [{ n: 1 }] })]);
    const r = await runQuery(b, { connection: 'Local PG', sql: 'select 1 as n' });
    expect(r.isError).toBeUndefined();
    expect(parse(r)).toEqual([{ query: 'select 1 as n', columns: ['n'], rows: [{ n: 1 }], rowCount: 1 }]);
  });

  it('refuses SQL that is not provably read-only, without running it', async () => {
    const b = backend();
    const r = await runQuery(b, { connection: 'Local PG', sql: 'DELETE FROM customers' });
    expect(r.isError).toBe(true);
    expect(r.content[0].text).toMatch(/read-only/);
    expect(b.query).not.toHaveBeenCalled();
  });

  it('reports an unknown connection', async () => {
    const r = await runQuery(backend(), { connection: 'nope', sql: 'select 1' });
    expect(r.isError).toBe(true);
    expect(r.content[0].text).toMatch(/list_connections/);
  });

  it(`truncates to ${MAX_ROWS} rows`, async () => {
    const rows = Array.from({ length: MAX_ROWS + 10 }, (_, i) => ({ i }));
    const [statement] = parse(await runQuery(backend([result({ cols: ['i'], results: rows })]), { connection: 'Local PG', sql: 'select i' }));
    expect(statement.rows).toHaveLength(MAX_ROWS);
    expect(statement.rowCount).toBe(MAX_ROWS + 10);
    expect(statement.truncated).toBeDefined();
  });

  it('marks the call as failed when every statement failed', async () => {
    const r = await runQuery(backend([result({ error: true, messages: [{ message: 'no such table' }] })]), {
      connection: 'Local PG',
      sql: 'select * from t',
    });
    expect(r.isError).toBe(true);
    expect(parse(r)).toEqual([{ query: 'q', error: 'no such table' }]);
  });

  it('reports SQLTools failures', async () => {
    const r = await runQuery(backend(new Error('Connection not found')), { connection: 'Local PG', sql: 'select 1' });
    expect(r.isError).toBe(true);
    expect(r.content[0].text).toMatch(/Connection not found/);
  });
});

describe('json', () => {
  it('handles BigInt and Buffers', () => {
    expect(JSON.parse(json({ a: 10n, b: Buffer.from('abc') }))).toEqual({ a: '10', b: '<3 bytes>' });
  });
});
