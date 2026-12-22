import * as assert from 'node:assert';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import * as vscode from 'vscode';
import type { AccessRequest, Choice } from '../../src/access';
import type { ExtensionApi } from '../../src/extension';

suite('MCP for SQLTools extension', () => {
  let api: ExtensionApi;

  suiteSetup(async () => {
    const extension = vscode.extensions.getExtension<ExtensionApi>('ant2012.vscode-sqltools-mcp');
    assert.ok(extension, 'extension is installed');
    api = await extension.activate();
  });

  test('registers its commands', async () => {
    const commands = await vscode.commands.getCommands(true);
    for (const id of ['listConnections', 'connectAgent', 'manageAccess', 'showActivity']) {
      assert.ok(commands.includes(`sqltoolsMcp.${id}`), `sqltoolsMcp.${id} is registered`);
    }
  });

  test('reads the connections SQLTools has in this window', async () => {
    const connections = await api.sqltools.listConnections();
    assert.deepStrictEqual(
      connections.map((c) => [c.name, c.driver]).sort(),
      [
        ['Dev PostgreSQL', 'PostgreSQL'],
        ['Fixture SQLite', 'SQLite'],
      ],
    );
  });
});

suite('Queries through SQLTools (needs the dev database; DB_TESTS=1)', () => {
  let api: ExtensionApi;

  suiteSetup(async function () {
    if (!process.env.DB_TESTS) {
      this.skip();
    }
    const driver = vscode.extensions.getExtension('mtxr.sqltools-driver-pg');
    assert.ok(driver, 'the SQLTools PostgreSQL driver is installed');
    await driver.activate();
    api = await vscode.extensions.getExtension<ExtensionApi>('ant2012.vscode-sqltools-mcp')!.activate();
  });

  async function devDb() {
    const conn = await api.sqltools.findConnection('Dev PostgreSQL');
    assert.ok(conn, 'Dev PostgreSQL connection is listed');
    return conn;
  }

  test('runs a query and returns rows', async () => {
    const [result] = await api.sqltools.query(await devDb(), 'SELECT COUNT(*) AS n FROM customers');
    assert.ok(!result.error, `no error: ${JSON.stringify(result.messages)}`);
    assert.deepStrictEqual(result.cols, ['n']);
    assert.strictEqual(Number(result.results[0].n), 5);
  });

  test('returns one result per statement', async () => {
    const results = await api.sqltools.query(
      await devDb(),
      'SELECT name FROM customers ORDER BY id LIMIT 2; SELECT COUNT(*) AS n FROM orders',
    );
    assert.strictEqual(results.length, 2);
    assert.strictEqual(results[0].results.length, 2);
    assert.strictEqual(Number(results[1].results[0].n), 200);
  });

  test('reports SQL errors as an error result', async () => {
    const [result] = await api.sqltools.query(await devDb(), 'SELECT * FROM no_such_table');
    assert.strictEqual(result.error, true);
    assert.ok(
      JSON.stringify(result.messages).includes('no_such_table'),
      `message names the table: ${JSON.stringify(result.messages)}`,
    );
  });
});

suite('Schema through SQLTools (needs the dev database; DB_TESTS=1)', () => {
  let api: ExtensionApi;

  suiteSetup(async function () {
    if (!process.env.DB_TESTS) {
      this.skip();
    }
    await vscode.extensions.getExtension('mtxr.sqltools-driver-pg')!.activate();
    api = await vscode.extensions.getExtension<ExtensionApi>('ant2012.vscode-sqltools-mcp')!.activate();
  });

  // The shop data: four tables and a view.
  test('lists tables, describes one and shows its records', async () => {
    const conn = (await api.sqltools.findConnection('Dev PostgreSQL'))!;
    const { tables, truncated } = await api.sqltools.listTables(conn);
    assert.ok(!truncated);
    const shop = tables.filter((t) => t.schema === 'public');
    assert.deepStrictEqual(
      shop.map((t) => [t.label, t.type]).sort(),
      [
        ['customer_revenue', 'connection.view'],
        ['customers', 'connection.table'],
        ['order_items', 'connection.table'],
        ['orders', 'connection.table'],
        ['products', 'connection.table'],
      ],
    );
    const orderItems = shop.find((t) => t.label === 'order_items')!;
    const columns = await api.sqltools.columns(conn, orderItems);
    assert.deepStrictEqual(columns.map((c) => c.label), ['order_id', 'product_id', 'quantity', 'unit_price']);
    assert.deepStrictEqual(columns.map((c) => !!c.isPk), [true, true, false, false]);
    assert.deepStrictEqual(columns.map((c) => !!c.isFk), [true, true, false, false]);
    const view = await api.sqltools.columns(conn, shop.find((t) => t.label === 'customer_revenue')!);
    assert.deepStrictEqual(view.map((c) => c.label), ['id', 'name', 'country', 'orders', 'revenue']);
    const [names] = await api.sqltools.query(conn, 'SELECT name FROM customers WHERE id = 5');
    assert.strictEqual(names.results[0].name, 'Elena García', 'the seed is loaded as UTF-8');
    const [records] = await api.sqltools.showRecords(conn, shop.find((t) => t.label === 'orders')!, 3);
    assert.ok(!records.error, JSON.stringify(records.messages));
    assert.strictEqual(records.results.length, 3);
    assert.strictEqual(Number(records.total), 200);
  });
});

suite('MCP over the socket, through the pipe script', () => {
  let api: ExtensionApi;
  let client: Client;

  suiteSetup(async () => {
    api = await vscode.extensions.getExtension<ExtensionApi>('ant2012.vscode-sqltools-mcp')!.activate();
    // Never show a real modal dialog in tests: it would wait for a click.
    api.access.prompt = async () => 'deny';
    const folder = vscode.workspace.workspaceFolders![0].uri.fsPath;
    client = new Client({ name: 'test', version: '0.0.0' });
    // Like an agent started in the project folder: the script finds this window by its folder.
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: [api.shimPath],
        cwd: path.join(folder, '.vscode'),
        env: { ELECTRON_RUN_AS_NODE: '1', SQLTOOLS_MCP_HOME: process.env.SQLTOOLS_MCP_HOME ?? '' },
      }),
    );
  });

  suiteTeardown(async () => {
    await client?.close();
  });

  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const result = (await client.callTool({ name, arguments: args })) as { content: { text: string }[]; isError?: boolean };
    return { text: result.content[0].text, isError: result.isError === true };
  };

  test('writes an instance file with this window folder and socket', () => {
    const dir = path.join(process.env.SQLTOOLS_MCP_HOME!, 'instances');
    const infos = fs
      .readdirSync(dir)
      .filter((f) => f.endsWith('.json'))
      .map((f) => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')));
    const mine = infos.find((i) => i.socketPath === api.socketPath);
    assert.ok(mine, 'instance file for this window');
    assert.deepStrictEqual(mine.folders, [vscode.workspace.workspaceFolders![0].uri.fsPath]);
  });

  test('the Copilot server definition reaches this window directly', async () => {
    const def = api.copilotServer;
    const copilot = new Client({ name: 'copilot-test', version: '0.0.0' });
    const env = Object.fromEntries(Object.entries(def.env).filter(([, v]) => v !== null).map(([k, v]) => [k, String(v)]));
    // Started outside any project folder: only SQLTOOLS_MCP_SOCKET can lead it here.
    await copilot.connect(new StdioClientTransport({ command: def.command, args: def.args, env, cwd: os.tmpdir() }));
    try {
      const { tools } = await copilot.listTools();
      assert.ok(tools.some((t) => t.name === 'run_query'));
    } finally {
      await copilot.close();
    }
  });

  test('lists the tools', async () => {
    const { tools } = await client.listTools();
    assert.deepStrictEqual(tools.map((t) => t.name).sort(), ['describe_table', 'list_connections', 'list_tables', 'run_query', 'sample_rows']);
  });

  test('list_connections returns the SQLTools connections', async () => {
    const { text, isError } = await call('list_connections');
    assert.ok(!isError, text);
    assert.deepStrictEqual(
      (JSON.parse(text) as { name: string }[]).map((c) => c.name).sort(),
      ['Dev PostgreSQL', 'Fixture SQLite'],
    );
  });

  /** Answers the access dialogs in place of the user, and records what was asked. */
  function answer(...choices: Choice[]): AccessRequest[] {
    const asked: AccessRequest[] = [];
    api.access.prompt = async (request) => {
      asked.push(request);
      return choices.shift() ?? 'deny';
    };
    return asked;
  }

  test('run_query asks for read access and does nothing on Deny', async () => {
    await api.access.revoke();
    const asked = answer('deny');
    const { text, isError } = await call('run_query', { connection: 'Fixture SQLite', sql: 'SELECT 1' });
    assert.ok(isError);
    assert.match(text, /did not allow read access/);
    assert.deepStrictEqual(asked.map((a) => [a.connection.name, a.level, a.action]), [['Fixture SQLite', 'read', { sql: 'SELECT 1' }]]);
  });

  test('run_query asks for write access for SQL that may write', async () => {
    await api.access.revoke();
    const asked = answer('deny');
    const { isError } = await call('run_query', { connection: 'Dev PostgreSQL', sql: 'DELETE FROM customers' });
    assert.ok(isError);
    assert.deepStrictEqual(asked.map((a) => a.level), ['write']);
  });

  test('run_query asks for write access for a statement hidden behind another dialect', async () => {
    await api.access.revoke();
    const asked = answer('deny');
    const { isError } = await call('run_query', { connection: 'Dev PostgreSQL', sql: 'SELECT 1 # 1; DELETE FROM customers' });
    assert.ok(isError);
    assert.deepStrictEqual(asked.map((a) => a.level), ['write']);
  });

  test('a call the agent cancels grants nothing, even if the user allows it later', async () => {
    await api.access.revoke();
    let allow: () => void = () => undefined;
    const cancelled = new Promise<void>((resolve) => {
      api.access.prompt = (_request, signal) =>
        new Promise((r) => {
          allow = () => r('always');
          signal!.addEventListener('abort', () => resolve());
          agent.abort();
        });
    });
    // The SDK never cancels request 0, but this client has already sent others.
    const agent = new AbortController();
    const running = client.callTool({ name: 'run_query', arguments: { connection: 'Dev PostgreSQL', sql: 'DELETE FROM customers' } }, undefined, { signal: agent.signal });
    await assert.rejects(running);
    await cancelled;
    allow();
    // The next call waits for the cancelled one to finish.
    answer('deny');
    await call('run_query', { connection: 'Dev PostgreSQL', sql: 'SELECT 1' });
    assert.deepStrictEqual(api.access.grants(), []);
  });

  test('"Always" is remembered and shown by list_connections', async () => {
    await api.access.revoke();
    answer('always');
    // The query fails (the SQLite driver isn't installed), but access was granted first.
    await call('run_query', { connection: 'Fixture SQLite', sql: 'SELECT 1' });
    const connections = JSON.parse((await call('list_connections')).text) as { name: string; access: string }[];
    assert.deepStrictEqual(
      Object.fromEntries(connections.map((c) => [c.name, c.access])),
      { 'Dev PostgreSQL': 'none', 'Fixture SQLite': 'read' },
    );
    await api.access.revoke();
  });

  test('run_query returns rows after the user allows reads (needs the dev database; DB_TESTS=1)', async function () {
    if (!process.env.DB_TESTS) {
      this.skip();
    }
    await api.access.revoke();
    await vscode.extensions.getExtension('mtxr.sqltools-driver-pg')!.activate();
    const asked = answer('session');
    const { text, isError } = await call('run_query', { connection: 'Dev PostgreSQL', sql: 'SELECT COUNT(*) AS n FROM customers' });
    assert.ok(!isError, text);
    const [statement] = JSON.parse(text) as { columns: string[]; rows: { n: unknown }[] }[];
    assert.deepStrictEqual(statement.columns, ['n']);
    assert.strictEqual(Number(statement.rows[0].n), 5);
    // The session grant covers the next read without asking.
    await call('run_query', { connection: 'Dev PostgreSQL', sql: 'SELECT 1' });
    assert.strictEqual(asked.length, 1);
  });

  test('schema tools ask for read once and return tables, columns and rows (needs the dev database; DB_TESTS=1)', async function () {
    if (!process.env.DB_TESTS) {
      this.skip();
    }
    await api.access.revoke();
    await vscode.extensions.getExtension('mtxr.sqltools-driver-pg')!.activate();
    const asked = answer('session');
    const tables = await call('list_tables', { connection: 'Dev PostgreSQL' });
    assert.ok(!tables.isError, tables.text);
    assert.ok((JSON.parse(tables.text) as { tables: { qualifiedName: string }[] }).tables.some((t) => t.qualifiedName === 'public.orders'));
    const described = await call('describe_table', { connection: 'Dev PostgreSQL', table: 'customers' });
    assert.ok(!described.isError, described.text);
    const { columns } = JSON.parse(described.text) as { columns: { name: string; primaryKey: boolean; nullable: boolean }[] };
    assert.deepStrictEqual(columns.filter((c) => c.primaryKey).map((c) => c.name), ['id']);
    assert.strictEqual(columns.find((c) => c.name === 'id')!.nullable, false);
    const sample = await call('sample_rows', { connection: 'Dev PostgreSQL', table: 'products', limit: 2 });
    assert.ok(!sample.isError, sample.text);
    assert.deepStrictEqual(JSON.parse(sample.text), {
      ...JSON.parse(sample.text),
      totalRows: 5,
    });
    assert.strictEqual((JSON.parse(sample.text) as { rows: unknown[] }).rows.length, 2);
    assert.deepStrictEqual(asked.map((a) => [a.level, a.action]), [['read', { tool: 'list the tables and views' }]]);
    await api.access.revoke();
  });

  test('run_query runs a write once the user allows it (needs the dev database; DB_TESTS=1)', async function () {
    if (!process.env.DB_TESTS) {
      this.skip();
    }
    await api.access.revoke();
    const asked = answer('once');
    const { text, isError } = await call('run_query', { connection: 'Dev PostgreSQL', sql: 'UPDATE customers SET name = name WHERE id = 1' });
    assert.ok(!isError, text);
    assert.deepStrictEqual(asked.map((a) => a.level), ['write']);
    await api.access.revoke();
  });
});
