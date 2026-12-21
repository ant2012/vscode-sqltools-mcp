import { describe, expect, it, vi } from 'vitest';
import { ItemType, SqlToolsBridge, connectionId, resultMessages, type SqlToolsApi, type SqlToolsConnection, type SqlToolsItem } from '../../src/sqltools';

const pg: SqlToolsConnection = { name: 'Local PG', driver: 'PostgreSQL', server: 'db.local', database: 'shop/main' };

type Params = { conn: SqlToolsConnection; args: [string] };

function fakeApi(handlers: Record<string, (params: Params) => unknown>) {
  const sendRequest = vi.fn(async (method: string, params?: unknown) => handlers[method]?.(params as Params));
  return { api: { client: { sendRequest } } as unknown as SqlToolsApi, sendRequest };
}

describe('connectionId', () => {
  it('matches SQLTools: name|driver|server|database with . and / escaped', () => {
    expect(connectionId(pg)).toBe('Local PG|PostgreSQL|db:local|shop\\main');
  });
  it('prefers an explicit id and uses connectString when set', () => {
    expect(connectionId({ ...pg, id: 'x' })).toBe('x');
    expect(connectionId({ name: 'a', driver: 'b', connectString: 'c' })).toBe('a|b|c');
  });
});

describe('SqlToolsBridge', () => {
  it('connects, runs the query and releases the results', async () => {
    const { api, sendRequest } = fakeApi({
      'connection/ConnectRequest': ({ conn }) => ({ ...conn, isConnected: true }),
      'connection/RunCommandRequest': ({ args }) => [{ cols: ['n'], results: [{ n: 1 }], query: args[0] }],
    });
    const bridge = new SqlToolsBridge(api, async () => undefined);
    const [result] = await bridge.query(pg, 'select 1 as n');
    expect(result.results).toEqual([{ n: 1 }]);
    const methods = sendRequest.mock.calls.map((c) => c[0]);
    expect(methods).toEqual(['connection/ConnectRequest', 'connection/RunCommandRequest', 'connection/ReleaseResultsRequest']);
    const run = sendRequest.mock.calls[1][1] as { command: string; args: [string, { requestId: string }] };
    expect(run.command).toBe('query');
    expect(sendRequest.mock.calls[2][1]).toEqual({ connId: connectionId(pg), requestId: run.args[1].requestId });
  });

  it('asks for a password only when SQLTools has none cached', async () => {
    const ask = vi.fn(async () => 'secret');
    const { api, sendRequest } = fakeApi({
      'connection/GetConnectionPasswordRequest': () => undefined,
      'connection/ConnectRequest': ({ conn }) => conn,
    });
    await new SqlToolsBridge(api, ask).connect({ ...pg, askForPassword: true });
    expect(ask).toHaveBeenCalledOnce();
    expect(sendRequest.mock.calls[1][1]).toMatchObject({ password: 'secret' });
  });

  it('fails when the user cancels the password prompt', async () => {
    const { api } = fakeApi({});
    await expect(new SqlToolsBridge(api, async () => undefined).connect({ ...pg, askForPassword: true })).rejects.toThrow(
      'No password',
    );
  });

  it('finds a connection by id or name', async () => {
    const { api } = fakeApi({ 'connection/GetConnectionsRequest': () => [pg] });
    const bridge = new SqlToolsBridge(api, async () => undefined);
    expect(await bridge.findConnection('Local PG')).toBe(pg);
    expect(await bridge.findConnection(connectionId(pg))).toBe(pg);
    expect(await bridge.findConnection('nope')).toBeUndefined();
  });
});

describe('resultMessages', () => {
  it('accepts strings and message objects', () => {
    expect(resultMessages({ messages: ['a', { message: 'b' }] } as never)).toEqual(['a', 'b']);
  });
});

describe('resolveConnection hook', () => {
  it('lets the driver fill in the password before connecting, as SQLTools does', async () => {
    const { api, sendRequest } = fakeApi({ 'connection/ConnectRequest': ({ conn }) => conn });
    (api as { resourcesMap?: () => Map<string, unknown> }).resourcesMap = () => new Map([['driver/PostgreSQL/extension-id', 'mtxr.pg']]);
    const resolveConnection = vi.fn(async ({ connInfo }: { connInfo: SqlToolsConnection }) => ({ ...connInfo, password: 'saved' }));
    const bridge = new SqlToolsBridge(api, async () => undefined, async (id) => (id === 'mtxr.pg' ? { resolveConnection } : undefined));
    await bridge.connect(pg);
    expect(resolveConnection).toHaveBeenCalledOnce();
    expect(sendRequest.mock.calls[0][1]).toMatchObject({ conn: { password: 'saved', isPasswordResolved: true, id: connectionId(pg) } });
  });

  it('skips the hook for a connection that is already open', async () => {
    const { api } = fakeApi({});
    const driverExports = vi.fn();
    await new SqlToolsBridge(api, async () => undefined, driverExports).connect({ ...pg, isConnected: true });
    expect(driverExports).not.toHaveBeenCalled();
  });
});

describe('schema walk', () => {
  type Tree = { item: SqlToolsItem; parent?: SqlToolsItem };
  const group = (label: string, childType: string): SqlToolsItem => ({ label, type: ItemType.group, childType });
  const table = (label: string, schema: string, type: string = ItemType.table): SqlToolsItem => ({ label, type, schema, database: 'shop' });

  /** A PostgreSQL-shaped tree: databases, a Schemas group, schemas, then Tables and Views groups. */
  function pgTree({ item, parent }: Tree): SqlToolsItem[] {
    switch (item.type) {
      case ItemType.connectedConnection:
        return [{ label: 'shop', type: ItemType.database, database: 'shop' }];
      case ItemType.database:
        return [group('Schemas', ItemType.schema), group('Event triggers', 'connection.trigger')];
      case ItemType.schema:
        return [group('Tables', ItemType.table), group('Views', ItemType.view), group('Functions', 'connection.function')];
      case ItemType.group:
        if (item.childType === ItemType.schema) return [{ label: 'public', type: ItemType.schema, schema: 'public', database: 'shop' }];
        if (item.childType === ItemType.table) return [table('customers', parent!.schema!), table('orders', parent!.schema!)];
        if (item.childType === ItemType.view) return [table('customer_revenue', parent!.schema!, ItemType.view)];
        if (item.childType === ItemType.column) {
          return [{ label: 'id', type: ItemType.column, isPk: true, isFk: false }, { label: 'id', type: ItemType.column, isPk: false, isFk: true }];
        }
        throw new Error(`walked into ${item.label}`);
    }
    return [];
  }

  const connected = { ...pg, isConnected: true };
  const bridge = (tree: (t: Tree) => SqlToolsItem[]) =>
    fakeApi({ 'connection/GetChildrenForTreeItemRequest': (p) => tree(p as unknown as Tree) });

  it('walks databases, schemas and their Tables and Views groups, skipping the rest', async () => {
    const { api } = bridge(pgTree);
    const { tables, truncated } = await new SqlToolsBridge(api, async () => undefined).listTables(connected);
    expect(tables.map((t) => `${t.schema}.${t.label}`)).toEqual(['public.customers', 'public.orders', 'public.customer_revenue']);
    expect(truncated).toBeUndefined();
  });

  it('stops at the table limit', async () => {
    const { api } = bridge(pgTree);
    const { tables, truncated } = await new SqlToolsBridge(api, async () => undefined).listTables(connected, 2);
    expect(tables).toHaveLength(2);
    expect(truncated).toBe(true);
  });

  it('reads columns once each from the Columns group, or from the item itself', async () => {
    const { api, sendRequest } = bridge(pgTree);
    const b = new SqlToolsBridge(api, async () => undefined);
    const t = table('customers', 'public');
    // A column in a primary and a foreign key comes once, with both flags.
    expect(await b.columns(connected, t)).toEqual([{ label: 'id', type: ItemType.column, isPk: true, isFk: true }]);
    expect(sendRequest.mock.calls[0]![1]).toMatchObject({ item: { childType: ItemType.column }, parent: t });
    const view = bridge(({ item }) => (item.type === ItemType.view ? [{ label: 'n', type: ItemType.column }] : []));
    expect(await new SqlToolsBridge(view.api, async () => undefined).columns(connected, table('v', 'public', ItemType.view))).toEqual([
      { label: 'n', type: ItemType.column },
    ]);
  });

  it('shows records with the driver and releases them', async () => {
    const { api, sendRequest } = fakeApi({ 'connection/RunCommandRequest': () => [{ results: [] }] });
    const t = table('orders', 'public');
    await new SqlToolsBridge(api, async () => undefined).showRecords(connected, t, 3);
    const run = sendRequest.mock.calls[0]![1] as { command: string; args: [SqlToolsItem, { pageSize: number; requestId: string }] };
    expect(run.command).toBe('showRecords');
    expect(run.args[0]).toBe(t);
    expect(run.args[1].pageSize).toBe(3);
    expect(sendRequest.mock.calls[1]).toEqual(['connection/ReleaseResultsRequest', { connId: connectionId(pg), requestId: run.args[1].requestId }]);
  });
});
