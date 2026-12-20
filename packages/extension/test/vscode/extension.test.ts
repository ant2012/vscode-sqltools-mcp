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
      connections.map((c) => [c.name, c.driver]),
      [['Fixture SQLite', 'SQLite']],
    );
  });
});
