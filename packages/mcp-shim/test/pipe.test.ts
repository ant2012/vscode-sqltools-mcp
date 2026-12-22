import * as fs from 'node:fs';
import * as net from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SHIM_PROTOCOL_VERSION, socketPathFor, type InstanceInfo } from '@vscode-sqltools-mcp/mcp';
import { respond } from '../src/fallback';
import { loadInstances, resolveTarget } from '../src/index';
import { run } from '../src/pipe';

let home: string;
let env: NodeJS.ProcessEnv;

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'smcp-'));
  fs.mkdirSync(path.join(home, 'instances'));
  env = { SQLTOOLS_MCP_HOME: home };
});
afterEach(() => fs.rmSync(home, { recursive: true, force: true }));

function writeInstance(id: string, info: Partial<InstanceInfo>) {
  const full: InstanceInfo = {
    protocolVersion: SHIM_PROTOCOL_VERSION,
    folders: [],
    socketPath: socketPathFor(id, env),
    pid: process.pid,
    ...info,
  };
  fs.writeFileSync(path.join(home, 'instances', `${id}.json`), JSON.stringify(full));
  return full;
}

/** Feeds lines to `run` and collects what it writes back, one JSON message per line. */
async function exchange(cwd: string, messages: object[], runEnv = env) {
  const input = new PassThrough();
  const output = new PassThrough();
  const received: unknown[] = [];
  let buffer = '';
  output.on('data', (chunk: Buffer) => {
    buffer += chunk.toString();
    let i;
    while ((i = buffer.indexOf('\n')) >= 0) {
      received.push(JSON.parse(buffer.slice(0, i)));
      buffer = buffer.slice(i + 1);
    }
  });
  const done = run({ cwd, env: runEnv, input, output, version: '1.2.3' });
  for (const m of messages) input.write(JSON.stringify(m) + '\n');
  const deadline = Date.now() + 2000;
  while (received.length < messages.filter((m) => 'id' in m).length && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 10));
  }
  input.end();
  await done;
  return received;
}

describe('loadInstances', () => {
  it('skips dead windows and unreadable files', () => {
    writeInstance('alive', { folders: ['/a'] });
    writeInstance('dead', { folders: ['/b'], pid: 999999 });
    fs.writeFileSync(path.join(home, 'instances', 'broken.json'), '{');
    const found = loadInstances(env, (pid) => pid === process.pid);
    expect(found.map((i) => i.folders)).toEqual([['/a']]);
  });

  it('returns nothing when the folder does not exist', () => {
    expect(loadInstances({ SQLTOOLS_MCP_HOME: path.join(home, 'missing') })).toEqual([]);
  });
});

describe('resolveTarget', () => {
  it('uses SQLTOOLS_MCP_SOCKET without looking up windows', () => {
    expect(resolveTarget('/x', { SQLTOOLS_MCP_SOCKET: '/s.sock' }, [])).toEqual({ socketPath: '/s.sock' });
  });

  it('explains when no window has the folder open', () => {
    const t = resolveTarget('/work/app', env, []);
    expect('error' in t && t.error).toMatch(/No VS Code window/);
  });

  // Creating symlinks needs extra rights on Windows.
  it.skipIf(process.platform === 'win32')('finds a window through a symlink on either side', () => {
    const real = path.join(home, 'real');
    const link = path.join(home, 'link');
    fs.mkdirSync(path.join(real, 'src'), { recursive: true });
    fs.symlinkSync(real, link);
    const openedByLink = writeInstance('link', { folders: [link] });
    expect(resolveTarget(path.join(real, 'src'), env, [openedByLink])).toEqual({ socketPath: openedByLink.socketPath });
    const openedByRealPath = writeInstance('real', { folders: [real] });
    expect(resolveTarget(path.join(link, 'src'), env, [openedByRealPath])).toEqual({ socketPath: openedByRealPath.socketPath });
  });

  it('refuses a window with another protocol version', () => {
    const info = writeInstance('old', { folders: ['/work/app'], protocolVersion: SHIM_PROTOCOL_VERSION + 1 });
    const t = resolveTarget('/work/app/src', env, [info]);
    expect('error' in t && t.error).toMatch(/protocol/);
  });
});

describe('fallback server', () => {
  it('answers initialize, tools/list and tools/call with the error', () => {
    expect(respond({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } }, 'E', '1')).toMatchObject({
      result: { protocolVersion: '2025-06-18', capabilities: { tools: {} } },
    });
    expect(respond({ jsonrpc: '2.0', id: 2, method: 'tools/list' }, 'E', '1')).toMatchObject({
      result: { tools: [{ name: 'list_connections' }, { name: 'list_tables' }, { name: 'describe_table' }, { name: 'sample_rows' }, { name: 'run_query' }] },
    });
    expect(respond({ jsonrpc: '2.0', id: 3, method: 'tools/call' }, 'E', '1')).toEqual({
      jsonrpc: '2.0',
      id: 3,
      result: { content: [{ type: 'text', text: 'E' }], isError: true },
    });
    expect(respond({ jsonrpc: '2.0', method: 'notifications/initialized' }, 'E', '1')).toBeUndefined();
    expect(respond({ jsonrpc: '2.0', id: 4, method: 'resources/list' }, 'E', '1')).toMatchObject({ error: { code: -32601 } });
  });

  it('is what the agent gets when VS Code is not running', async () => {
    const [reply] = await exchange('/work/app', [{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: {} }]);
    expect(reply).toMatchObject({ result: { isError: true, content: [{ text: expect.stringMatching(/No VS Code window/) }] } });
  });
});

describe('pipe', () => {
  it('copies messages to the matching window socket and back', async () => {
    const info = writeInstance('win', { folders: [path.join(home, 'project')] });
    const server = net.createServer((socket) => {
      socket.on('data', (data) => {
        for (const line of data.toString().split('\n').filter(Boolean)) {
          const m = JSON.parse(line) as { id: number };
          socket.write(JSON.stringify({ jsonrpc: '2.0', id: m.id, result: { echoed: true } }) + '\n');
        }
      });
    });
    await new Promise<void>((r) => server.listen(info.socketPath, r));
    try {
      const replies = await exchange(path.join(home, 'project', 'src'), [{ jsonrpc: '2.0', id: 7, method: 'ping' }]);
      expect(replies).toEqual([{ jsonrpc: '2.0', id: 7, result: { echoed: true } }]);
    } finally {
      await new Promise((r) => server.close(r));
    }
  });

  it('falls back with a clear error when the socket is gone', async () => {
    writeInstance('gone', { folders: ['/work/app'] });
    const [reply] = await exchange('/work/app', [{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: {} }]);
    expect(reply).toMatchObject({ result: { isError: true, content: [{ text: expect.stringMatching(/Could not reach VS Code/) }] } });
  });
});
