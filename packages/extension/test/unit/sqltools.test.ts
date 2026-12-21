import { describe, expect, it, vi } from 'vitest';
import { SqlToolsBridge, connectionId, resultMessages, type SqlToolsApi, type SqlToolsConnection } from '../../src/sqltools';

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
