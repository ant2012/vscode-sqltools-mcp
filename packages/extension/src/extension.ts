import * as path from 'node:path';
import * as vscode from 'vscode';
import { ENV_HOME, ENV_SOCKET } from '@vscode-sqltools-mcp/mcp';
import { Instance } from './instance';
import { createMcpServer, listen } from './mcp-server';
import { SQLTOOLS_EXTENSION_ID, SqlToolsBridge, type SqlToolsApi } from './sqltools';

export interface ExtensionApi {
  sqltools: SqlToolsBridge;
  /** This window's socket (or named pipe on Windows). */
  socketPath: string;
  /** The bundled pipe script, the same code as the `sqltools-mcp` npm package. */
  shimPath: string;
  /** What Copilot agent mode runs. */
  copilotServer: vscode.McpStdioServerDefinition;
}

const NPX_COMMAND = 'claude mcp add sqltools -- npx -y sqltools-mcp@latest';

export async function activate(context: vscode.ExtensionContext): Promise<ExtensionApi> {
  const sqltoolsExtension = vscode.extensions.getExtension<SqlToolsApi>(SQLTOOLS_EXTENSION_ID);
  if (!sqltoolsExtension) {
    throw new Error('MCP for SQLTools needs the SQLTools extension (mtxr.sqltools).');
  }
  const sqltools = new SqlToolsBridge(await sqltoolsExtension.activate(), (conn) =>
    Promise.resolve(
      vscode.window.showInputBox({ prompt: `Password for ${conn.name} (SQLTools)`, password: true, ignoreFocusOut: true }),
    ),
  );
  const version = String(context.extension.packageJSON.version ?? '0.0.0');
  const shimPath = path.join(context.extensionPath, 'dist', 'shim.js');

  // The MCP server for this window, on a local socket, and the file that lets the pipe script find it.
  const instance = new Instance();
  const server = await listen(instance.socketPath, () => createMcpServer(sqltools, version));
  const writeInstance = () => instance.write((vscode.workspace.workspaceFolders ?? []).map((f) => f.uri.fsPath));
  writeInstance();
  context.subscriptions.push(
    vscode.workspace.onDidChangeWorkspaceFolders(writeInstance),
    { dispose: () => void server.close() },
    { dispose: () => instance.dispose() },
  );

  // Copilot agent mode: the same pipe script, run with VS Code's Node and pointed at this window.
  const copilotEnv: Record<string, string> = { ELECTRON_RUN_AS_NODE: '1', [ENV_SOCKET]: instance.socketPath };
  if (process.env[ENV_HOME]) copilotEnv[ENV_HOME] = process.env[ENV_HOME];
  const copilotServer = new vscode.McpStdioServerDefinition('SQLTools', process.execPath, [shimPath], copilotEnv, version);
  context.subscriptions.push(
    vscode.lm.registerMcpServerDefinitionProvider('sqltoolsMcp', { provideMcpServerDefinitions: () => [copilotServer] }),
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
    vscode.commands.registerCommand('sqltoolsMcp.connectAgent', () => connectAgent(shimPath)),
  );

  return { sqltools, socketPath: instance.socketPath, shimPath, copilotServer };
}

async function connectAgent(shimPath: string): Promise<void> {
  const local = `claude mcp add sqltools -- node ${JSON.stringify(shimPath)}`;
  const config = JSON.stringify({ mcpServers: { sqltools: { command: 'npx', args: ['-y', 'sqltools-mcp@latest'] } } }, null, 2);
  const pick = await vscode.window.showQuickPick(
    [
      { label: 'Claude Code', detail: NPX_COMMAND, value: NPX_COMMAND },
      { label: 'Claude Code, with the script bundled in this extension', detail: local, value: local },
      { label: 'Other agents (JSON config)', detail: 'command: npx -y sqltools-mcp@latest', value: config },
    ],
    {
      title: 'Connect an agent to SQLTools',
      placeHolder: 'Run the agent in this project folder. Copilot agent mode is connected already.',
    },
  );
  if (!pick) return;
  await vscode.env.clipboard.writeText(pick.value);
  void vscode.window.showInformationMessage(`Copied to the clipboard: ${pick.label}. Use it in this project's folder.`);
}

export function deactivate(): void {}
