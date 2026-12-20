import * as vscode from 'vscode';
import { SQLTOOLS_EXTENSION_ID, SqlToolsBridge, type SqlToolsApi } from './sqltools';

export interface ExtensionApi {
  sqltools: SqlToolsBridge;
}

export async function activate(context: vscode.ExtensionContext): Promise<ExtensionApi> {
  const sqltoolsExtension = vscode.extensions.getExtension<SqlToolsApi>(SQLTOOLS_EXTENSION_ID);
  if (!sqltoolsExtension) {
    throw new Error('MCP for SQLTools needs the SQLTools extension (mtxr.sqltools).');
  }
  const api = await sqltoolsExtension.activate();
  const sqltools = new SqlToolsBridge(api, (conn) =>
    Promise.resolve(
      vscode.window.showInputBox({ prompt: `Password for ${conn.name} (SQLTools)`, password: true, ignoreFocusOut: true }),
    ),
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('sqltoolsMcp.listConnections', async () => {
      const connections = await sqltools.listConnections();
      if (connections.length === 0) {
        void vscode.window.showInformationMessage('SQLTools has no connections in this window.');
        return;
      }
      await vscode.window.showQuickPick(
        connections.map((c) => ({ label: c.name, description: c.driver, detail: c.database })),
        { title: 'SQLTools connections', canPickMany: false },
      );
    }),
  );

  return { sqltools };
}

export function deactivate(): void {}
