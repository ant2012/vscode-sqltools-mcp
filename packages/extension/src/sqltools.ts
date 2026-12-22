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

import { ExpectedError, limited, throwIfCancelled } from './limited';

export const SQLTOOLS_EXTENSION_ID = 'mtxr.sqltools';

const Requests = {
  getConnections: 'connection/GetConnectionsRequest',
  getPassword: 'connection/GetConnectionPasswordRequest',
  connect: 'connection/ConnectRequest',
  runCommand: 'connection/RunCommandRequest',
  releaseResults: 'connection/ReleaseResultsRequest',
  getChildren: 'connection/GetChildrenForTreeItemRequest',
} as const;

/** The item types SQLTools drivers use in the explorer tree (ContextValue in @sqltools/types). */
export const ItemType = {
  connection: 'connection',
  connectedConnection: 'connectedConnection',
  database: 'connection.database',
  schema: 'connection.schema',
  group: 'connection.resource_group',
  table: 'connection.table',
  view: 'connection.view',
  materializedView: 'connection.materializedView',
  column: 'connection.column',
} as const;

/** An explorer tree item, as a driver returns it (NSDatabase.SearchableItem and friends). */
export interface SqlToolsItem {
  label: string;
  type: string;
  database?: string;
  schema?: string;
  childType?: string;
  [key: string]: unknown;
}

/** Items that are tables, views or materialized views. */
export const TABLE_TYPES: readonly string[] = [ItemType.table, ItemType.view, ItemType.materializedView];
/** Items the table walk opens: the connection, databases, schemas, and the groups that hold those or tables. */
const WALK_TYPES: readonly string[] = [ItemType.connection, ItemType.connectedConnection, ItemType.database, ItemType.schema];
const WALK_GROUPS: readonly string[] = [ItemType.database, ItemType.schema, ...TABLE_TYPES];

export interface TableList {
  tables: SqlToolsItem[];
  /** Set when the walk stopped at a limit before it saw every table. */
  truncated?: boolean;
}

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
  /** Resources drivers register, such as `driver/<name>/extension-id`. */
  resourcesMap?(): Map<string, unknown>;
}

/**
 * What a SQLTools driver extension exports. Before connecting, SQLTools calls its
 * resolveConnection hook, which fills in credentials, for example the password saved in
 * SQLTools' credential store (VS Code secret storage) when the connection has none in settings.
 */
export interface SqlToolsDriverExports {
  resolveConnection?(args: { connInfo: SqlToolsConnection }): Promise<SqlToolsConnection>;
}

/** The extension ID of the driver that handles `driver`, as the driver registered it. */
export function driverExtensionId(api: SqlToolsApi, driver: string): string | undefined {
  const id = api.resourcesMap?.().get(`driver/${driver}/extension-id`);
  return typeof id === 'string' ? id : undefined;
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

export interface ConnectOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
}

export class SqlToolsBridge {
  constructor(
    private readonly api: SqlToolsApi,
    /** Asks the user for a password when a connection has askForPassword and none is cached. */
    private readonly askPassword: (conn: SqlToolsConnection, signal?: AbortSignal) => Promise<string | undefined>,
    /** The driver extension's exports, for its resolveConnection hook. */
    private readonly driverExports: (extensionId: string) => Promise<SqlToolsDriverExports | undefined> = async () => undefined,
  ) {}

  /** Sends a request to SQLTools, unless the call it is for was cancelled or timed out. */
  private async send<R>(method: string, params: unknown, signal?: AbortSignal): Promise<R> {
    signal?.throwIfAborted();
    return this.api.client.sendRequest<R>(method, params);
  }

  /** Runs the driver's resolveConnection hook, as SQLTools does before it connects. */
  private async resolve(conn: SqlToolsConnection): Promise<SqlToolsConnection> {
    const id = driverExtensionId(this.api, conn.driver);
    const exports = id ? await this.driverExports(id) : undefined;
    if (!exports?.resolveConnection) return conn;
    const unresolved = conn.password;
    const resolved = await exports.resolveConnection({ connInfo: { ...conn } });
    return resolved.password !== unresolved ? { ...resolved, isPasswordResolved: true } : resolved;
  }

  /** The connections SQLTools shows in this window (user and workspace settings merged). */
  async listConnections(): Promise<SqlToolsConnection[]> {
    return (await this.api.client.sendRequest<SqlToolsConnection[]>(Requests.getConnections, { sort: 'name' })) ?? [];
  }

  async findConnection(nameOrId: string): Promise<SqlToolsConnection | undefined> {
    const all = await this.listConnections();
    return all.find((c) => connectionId(c) === nameOrId) ?? all.find((c) => c.name === nameOrId);
  }

  /**
   * Opens the connection in SQLTools if it isn't open yet, and returns it with its ID.
   * `timeoutMs` limits how long SQLTools may take to connect, not how long the user may take to
   * give a password.
   */
  async connect(conn: SqlToolsConnection, { signal, timeoutMs = 60_000 }: ConnectOptions = {}): Promise<SqlToolsConnection> {
    if (conn.isConnected) return { ...conn, id: connectionId(conn) };
    const withId = { ...(await this.resolve(conn)), id: connectionId(conn) };
    throwIfCancelled(signal);
    let password: string | undefined;
    if (conn.askForPassword) {
      password =
        (await this.api.client.sendRequest<string | undefined>(Requests.getPassword, { conn: withId })) ||
        (await this.askPassword(withId, signal));
      throwIfCancelled(signal);
      if (password === undefined) throw new ExpectedError(`No password given for ${conn.name}.`);
    }
    const connected = await limited(timeoutMs, signal, (s) =>
      this.send<SqlToolsConnection | undefined>(Requests.connect, { conn: withId, password }, s),
    );
    if (!connected) throw new Error(`SQLTools could not connect to ${conn.name}.`);
    return { ...connected, id: connectionId(connected), isConnected: true };
  }

  /** The children of an explorer tree item, as the SQLTools explorer gets them. */
  private async children(conn: SqlToolsConnection, item: SqlToolsItem, parent?: SqlToolsItem, signal?: AbortSignal): Promise<SqlToolsItem[]> {
    return (await this.send<SqlToolsItem[]>(Requests.getChildren, { conn, item, parent }, signal)) ?? [];
  }

  /**
   * The tables and views the driver shows in the SQLTools explorer, found by walking its tree
   * from the connection through databases, schemas and their Tables and Views groups. Stops at
   * `maxTables` tables or `maxRequests` requests to the driver.
   */
  async listTables(conn: SqlToolsConnection, maxTables = 1000, maxRequests = 300, signal?: AbortSignal): Promise<TableList> {
    const connected = await this.connect(conn, { signal });
    const root: SqlToolsItem = { label: conn.name, type: ItemType.connectedConnection, database: conn.database, schema: '' };
    const queue: { item: SqlToolsItem; parent?: SqlToolsItem }[] = [{ item: root }];
    const tables: SqlToolsItem[] = [];
    let requests = 0;
    while (queue.length) {
      if (tables.length >= maxTables || requests >= maxRequests) return { tables: tables.slice(0, maxTables), truncated: true };
      const { item, parent } = queue.shift()!;
      requests++;
      for (const child of await this.children(connected, item, parent, signal)) {
        if (TABLE_TYPES.includes(child.type)) tables.push(child);
        else if (WALK_TYPES.includes(child.type) || (child.type === ItemType.group && WALK_GROUPS.includes(child.childType ?? ''))) {
          queue.push({ item: child, parent: item });
        }
      }
    }
    return { tables: tables.slice(0, maxTables), ...(tables.length > maxTables ? { truncated: true } : {}) };
  }

  /** A table's columns, once each, from its Columns group in the explorer (or its own children, for drivers without one). */
  async columns(conn: SqlToolsConnection, table: SqlToolsItem, signal?: AbortSignal): Promise<SqlToolsItem[]> {
    const connected = await this.connect(conn, { signal });
    const group: SqlToolsItem = { label: 'Columns', type: ItemType.group, childType: ItemType.column };
    let columns = (await this.children(connected, group, table, signal)).filter((c) => c.type === ItemType.column);
    if (!columns.length) columns = (await this.children(connected, table, undefined, signal)).filter((c) => c.type === ItemType.column);
    // Drivers join the key usage table, so a column in a primary and a foreign key comes twice.
    const merged = new Map<string, SqlToolsItem>();
    for (const c of columns) {
      const seen = merged.get(c.label);
      merged.set(c.label, seen ? { ...seen, isPk: !!(seen.isPk || c.isPk), isFk: !!(seen.isFk || c.isFk) } : c);
    }
    return [...merged.values()];
  }

  /** The first `limit` rows of a table, with the driver's own query (SQLTools' Show Table Records). */
  async showRecords(conn: SqlToolsConnection, table: SqlToolsItem, limit: number, signal?: AbortSignal): Promise<SqlToolsResult[]> {
    return this.run(conn, 'showRecords', (requestId) => [table, { pageSize: limit, page: 0, requestId }], signal);
  }

  /** Runs a SQLTools connection command, then releases the results SQLTools keeps for its results view. */
  private async run(
    conn: SqlToolsConnection,
    command: string,
    args: (requestId: string) => unknown[],
    signal?: AbortSignal,
  ): Promise<SqlToolsResult[]> {
    const connected = await this.connect(conn, { signal });
    signal?.throwIfAborted();
    const requestId = `sqltools-mcp:${Date.now()}:${Math.random().toString(36).slice(2)}`;
    try {
      return await this.api.client.sendRequest<SqlToolsResult[]>(Requests.runCommand, { conn: connected, command, args: args(requestId) });
    } finally {
      await this.api.client
        .sendRequest(Requests.releaseResults, { connId: connected.id, requestId })
        .catch(() => undefined);
    }
  }

  /** Runs SQL through the connection's SQLTools driver and returns every result set. */
  async query(conn: SqlToolsConnection, sql: string, signal?: AbortSignal): Promise<SqlToolsResult[]> {
    return this.run(conn, 'query', (requestId) => [sql, { requestId, throwIfError: false }], signal);
  }
}
