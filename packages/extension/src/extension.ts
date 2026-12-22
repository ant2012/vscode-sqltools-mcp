import * as crypto from 'node:crypto';
import * as os from 'node:os';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { ENV_HOME, ENV_SOCKET } from '@vscode-sqltools-mcp/mcp';
import { AccessControl, type Grant } from './access';
import { askInVsCode, manageAccess, registerSqlDocuments } from './dialogs';
import { ErrorReporter, SENTRY_DSN, parseDsn } from './error-reports';
import { Instance } from './instance';
import { createMcpServer, listen } from './mcp-server';
import { SQLTOOLS_EXTENSION_ID, SqlToolsBridge, connectionId, driverExtensionId, type SqlToolsApi, type SqlToolsDriverExports } from './sqltools';
import type { ToolBackend } from './tools';

export interface ExtensionApi {
  sqltools: SqlToolsBridge;
  /** This window's socket (or named pipe on Windows). */
  socketPath: string;
  /** The bundled pipe script, the same code as the `sqltools-mcp` npm package. */
  shimPath: string;
  /** What Copilot agent mode runs. */
  copilotServer: vscode.McpStdioServerDefinition;
  /** Agent access grants. Tests replace `access.prompt` to answer the dialog. */
  access: AccessControl;
}

const GRANTS_KEY = 'sqltoolsMcp.grants';
const SALT_KEY = 'sqltoolsMcp.fingerprintSalt';

const NPX_COMMAND = 'claude mcp add sqltools -- npx -y sqltools-mcp@latest';

/**
 * Error reports go to Sentry only from the installed extension (not tests or F5 debugging), only
 * while VS Code's telemetry level allows error reports and `sqltoolsMcp.errorReports` is on.
 */
function createReporter(context: vscode.ExtensionContext, api: () => SqlToolsApi | undefined): ErrorReporter {
  // A logger only to read VS Code's telemetry settings, which it keeps up to date.
  const levels = vscode.env.createTelemetryLogger({ sendEventData: () => undefined, sendErrorData: () => undefined });
  context.subscriptions.push(levels);
  const versionOf = (id: string) => vscode.extensions.getExtension(id)?.packageJSON?.version as string | undefined;
  return new ErrorReporter(
    parseDsn(SENTRY_DSN),
    {
      extensionVersion: String(context.extension.packageJSON.version ?? '0.0.0'),
      vscodeVersion: vscode.version,
      sqltoolsVersion: versionOf(SQLTOOLS_EXTENSION_ID),
      driverVersion: (driver) => {
        const a = api();
        const id = a && driverExtensionId(a, driver);
        return id ? versionOf(id) : undefined;
      },
      os: `${process.platform} ${os.release()}`,
    },
    () =>
      context.extensionMode === vscode.ExtensionMode.Production &&
      levels.isErrorsEnabled &&
      vscode.workspace.getConfiguration('sqltoolsMcp').get<boolean>('errorReports', true),
  );
}

export async function activate(context: vscode.ExtensionContext): Promise<ExtensionApi> {
  let api: SqlToolsApi | undefined;
  const reporter = createReporter(context, () => api);
  try {
    return await start(context, reporter, (a) => (api = a));
  } catch (e) {
    reporter.report(e, { where: 'activate' });
    throw e;
  }
}

async function start(context: vscode.ExtensionContext, reporter: ErrorReporter, setApi: (api: SqlToolsApi) => void): Promise<ExtensionApi> {
  const sqltoolsExtension = vscode.extensions.getExtension<SqlToolsApi>(SQLTOOLS_EXTENSION_ID);
  if (!sqltoolsExtension) {
    throw new Error('MCP for SQLTools needs the SQLTools extension (mtxr.sqltools).');
  }
  const sqltoolsApi = await sqltoolsExtension.activate();
  setApi(sqltoolsApi);
  const sqltools = new SqlToolsBridge(
    sqltoolsApi,
    async (conn, signal) => {
      // Closes the box if the agent cancels the call.
      const closing = new vscode.CancellationTokenSource();
      const close = () => closing.cancel();
      signal?.addEventListener('abort', close, { once: true });
      try {
        return await vscode.window.showInputBox(
          { prompt: `Password for ${conn.name} (SQLTools)`, password: true, ignoreFocusOut: true },
          closing.token,
        );
      } finally {
        signal?.removeEventListener('abort', close);
        closing.dispose();
      }
    },
    async (extensionId) => {
      const driver = vscode.extensions.getExtension<SqlToolsDriverExports>(extensionId);
      if (!driver) return undefined;
      return driver.isActive ? driver.exports : driver.activate();
    },
  );
  const version = String(context.extension.packageJSON.version ?? '0.0.0');

  // Agent access: "Always" grants and the fingerprint salt live in workspace storage, outside the project folder.
  let salt = context.workspaceState.get<string>(SALT_KEY);
  if (!salt) {
    salt = crypto.randomBytes(16).toString('hex');
    await context.workspaceState.update(SALT_KEY, salt);
  }
  const access = new AccessControl(
    { get: () => context.workspaceState.get<Grant[]>(GRANTS_KEY, []), set: (g) => context.workspaceState.update(GRANTS_KEY, g) },
    salt,
    askInVsCode,
  );
  // A changed or removed SQLTools connection loses its grants right away.
  context.subscriptions.push(
    vscode.workspace.onDidChangeConfiguration(async (e) => {
      if (e.affectsConfiguration('sqltools.connections')) await access.dropStale(await sqltools.listConnections());
    }),
  );
  const activity = vscode.window.createOutputChannel('SQLTools MCP: Agent Activity', { log: true });
  context.subscriptions.push(activity, registerSqlDocuments());
  const answerNames = { deny: 'Deny', once: 'Allow', session: 'Allow for This Session', always: 'Always Allow', 'always-all': 'Always Allow All' } as const;
  access.onDecision = (request, choice) =>
    activity.info(`ASKED ${request.level} on "${request.connection.name}": user chose ${answerNames[choice]}`);
  const backend: ToolBackend = {
    listConnections: async () => {
      const connections = await sqltools.listConnections();
      await access.dropStale(connections);
      return connections;
    },
    findConnection: (nameOrId) => sqltools.findConnection(nameOrId),
    connect: (conn, options) => sqltools.connect(conn, options),
    query: (conn, sql, signal) => sqltools.query(conn, sql, signal),
    listTables: (conn, signal) => sqltools.listTables(conn, undefined, undefined, signal),
    columns: (conn, table, signal) => sqltools.columns(conn, table, signal),
    showRecords: (conn, table, limit, signal) => sqltools.showRecords(conn, table, limit, signal),
    accessOf: (conn) => access.accessOf(conn),
    authorize: (conn, level, action, signal) => access.authorize(conn, level, action, () => sqltools.listConnections(), signal),
    audit: (line) => activity.info(line),
    report: (error, where) => reporter.report(error, where),
  };
  const shimPath = path.join(context.extensionPath, 'dist', 'shim.js');

  // The MCP server for this window, on a local socket, and the file that lets the pipe script find it.
  const instance = new Instance();
  const server = await listen(instance.socketPath, () => createMcpServer(backend, version));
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
    vscode.commands.registerCommand('sqltoolsMcp.manageAccess', () =>
      manageAccess(access, async () => new Map((await sqltools.listConnections()).map((c) => [connectionId(c), access.fingerprint(c)]))),
    ),
    vscode.commands.registerCommand('sqltoolsMcp.showActivity', () => activity.show()),
  );

  return { sqltools, socketPath: instance.socketPath, shimPath, copilotServer, access };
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
