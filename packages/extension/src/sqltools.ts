/**
 * Bridge to the SQLTools extension (mtxr.sqltools).
 *
 * SQLTools has no public query API. Its activate() returns an object whose `client` is the
 * language client of SQLTools' language server, and the connection manager in that server
 * answers the requests below (see packages/plugins/connection-manager/contracts.ts in
 * github.com/mtxr/vscode-sqltools). We send them by method name, so we don't depend on
 * SQLTools' packages. Running queries this way uses the SQLTools drivers the user has
 * installed, and never opens SQLTools' results view.
 */

export const SQLTOOLS_EXTENSION_ID = 'mtxr.sqltools';

const Requests = {
  getConnections: 'connection/GetConnectionsRequest',
  getPassword: 'connection/GetConnectionPasswordRequest',
  connect: 'connection/ConnectRequest',
  runCommand: 'connection/RunCommandRequest',
  releaseResults: 'connection/ReleaseResultsRequest',
} as const;

/** The parts of a SQLTools connection setting (`sqltools.connections`) that we use. */
export interface SqlToolsConnection {
  id?: string;
  name: string;
  driver: string;
  server?: string;
  port?: number;
  database?: string;
  username?: string;
  connectString?: string;
  askForPassword?: boolean;
  isConnected?: boolean;
  [key: string]: unknown;
}

/** One result set, as SQLTools' NSDatabase.IResult. */
export interface SqlToolsResult {
  requestId: string;
  resultId: string;
  connId: string;
  cols: string[];
  results: Record<string, unknown>[];
  query: string;
  error?: boolean;
  messages?: ({ message: string } | string)[];
  total?: number;
}

/** The subset of SQLTools' exported API (IExtension) that we call. */
export interface SqlToolsApi {
  client: {
    sendRequest<R>(method: string, params?: unknown): Promise<R>;
  };
}

/** The same ID SQLTools computes in util/connection getConnectionId(). */
export function connectionId(c: SqlToolsConnection): string {
  if (c.id) return c.id;
  const parts = [c.name, c.driver, ...(c.connectString ? [c.connectString] : [c.server, c.database])];
  return parts.join('|').replace(/\./g, ':').replace(/\//g, '\\');
}

/** Turns SQLTools' result messages into plain text. */
export function resultMessages(result: SqlToolsResult): string[] {
  return (result.messages ?? []).map((m) => (typeof m === 'string' ? m : m.message));
}

export class SqlToolsBridge {
  constructor(
    private readonly api: SqlToolsApi,
    /** Asks the user for a password when a connection has askForPassword and none is cached. */
    private readonly askPassword: (conn: SqlToolsConnection) => Promise<string | undefined>,
  ) {}

  /** The connections SQLTools shows in this window (user and workspace settings merged). */
  async listConnections(): Promise<SqlToolsConnection[]> {
    return (await this.api.client.sendRequest<SqlToolsConnection[]>(Requests.getConnections, { sort: 'name' })) ?? [];
  }

  async findConnection(nameOrId: string): Promise<SqlToolsConnection | undefined> {
    const all = await this.listConnections();
    return all.find((c) => connectionId(c) === nameOrId) ?? all.find((c) => c.name === nameOrId);
  }

  /** Opens the connection in SQLTools if it isn't open yet, and returns it with its ID. */
  async connect(conn: SqlToolsConnection): Promise<SqlToolsConnection> {
    const withId = { ...conn, id: connectionId(conn) };
    if (conn.isConnected) return withId;
    let password: string | undefined;
    if (conn.askForPassword) {
      password =
        (await this.api.client.sendRequest<string | undefined>(Requests.getPassword, { conn: withId })) ||
        (await this.askPassword(withId));
      if (password === undefined) throw new Error(`No password given for ${conn.name}.`);
    }
    const connected = await this.api.client.sendRequest<SqlToolsConnection | undefined>(Requests.connect, {
      conn: withId,
      password,
    });
    if (!connected) throw new Error(`SQLTools could not connect to ${conn.name}.`);
    return { ...connected, id: connectionId(connected) };
  }

  /** Runs SQL through the connection's SQLTools driver and returns every result set. */
  async query(conn: SqlToolsConnection, sql: string): Promise<SqlToolsResult[]> {
    const connected = await this.connect(conn);
    const requestId = `sqltools-mcp:${Date.now()}:${Math.random().toString(36).slice(2)}`;
    try {
      return await this.api.client.sendRequest<SqlToolsResult[]>(Requests.runCommand, {
        conn: connected,
        command: 'query',
        args: [sql, { requestId, throwIfError: false }],
      });
    } finally {
      // SQLTools keeps results for its results view until released.
      await this.api.client
        .sendRequest(Requests.releaseResults, { connId: connected.id, requestId })
        .catch(() => undefined);
    }
  }
}
