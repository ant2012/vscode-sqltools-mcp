import * as assert from 'node:assert';
import * as vscode from 'vscode';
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
    assert.ok(commands.includes('sqltoolsMcp.listConnections'));
  });

  test('reads the connections SQLTools has in this window', async () => {
    const connections = await api.sqltools.listConnections();
    assert.deepStrictEqual(
      connections.map((c) => [c.name, c.driver]).sort(),
      [
        ['Dev MySQL', 'MySQL'],
        ['Fixture SQLite', 'SQLite'],
      ],
    );
  });
});

suite('Queries through SQLTools (needs the dev MySQL; DB_TESTS=1)', () => {
  let api: ExtensionApi;

  suiteSetup(async function () {
    if (!process.env.DB_TESTS) {
      this.skip();
    }
    const driver = vscode.extensions.getExtension('mtxr.sqltools-driver-mysql');
    assert.ok(driver, 'the SQLTools MySQL driver is installed');
    await driver.activate();
    api = await vscode.extensions.getExtension<ExtensionApi>('ant2012.vscode-sqltools-mcp')!.activate();
  });

  async function devMySql() {
    const conn = await api.sqltools.findConnection('Dev MySQL');
    assert.ok(conn, 'Dev MySQL connection is listed');
    return conn;
  }

  test('runs a query and returns rows', async () => {
    const [result] = await api.sqltools.query(await devMySql(), 'SELECT COUNT(*) AS n FROM customers');
    assert.ok(!result.error, `no error: ${JSON.stringify(result.messages)}`);
    assert.deepStrictEqual(result.cols, ['n']);
    assert.strictEqual(Number(result.results[0].n), 5);
  });

  test('returns one result per statement', async () => {
    const results = await api.sqltools.query(
      await devMySql(),
      'SELECT name FROM customers ORDER BY id LIMIT 2; SELECT COUNT(*) AS n FROM orders',
    );
    assert.strictEqual(results.length, 2);
    assert.strictEqual(results[0].results.length, 2);
    assert.strictEqual(Number(results[1].results[0].n), 200);
  });

  test('reports SQL errors as an error result', async () => {
    const [result] = await api.sqltools.query(await devMySql(), 'SELECT * FROM no_such_table');
    assert.strictEqual(result.error, true);
    assert.ok(
      JSON.stringify(result.messages).includes('no_such_table'),
      `message names the table: ${JSON.stringify(result.messages)}`,
    );
  });
});
