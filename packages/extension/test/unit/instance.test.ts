import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterAll, beforeAll, expect, describe, it } from 'vitest';
import { SHIM_PROTOCOL_VERSION, instanceFile } from '@vscode-sqltools-mcp/mcp';
import { Instance } from '../../src/instance';

let home: string;
let env: NodeJS.ProcessEnv;
beforeAll(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'smcp-'));
  env = { SQLTOOLS_MCP_HOME: home };
});
afterAll(() => fs.rmSync(home, { recursive: true, force: true }));

const read = (id: string) => JSON.parse(fs.readFileSync(instanceFile(id, env), 'utf8'));

describe('Instance', () => {
  it('writes its folders and socket, rewrites them, and removes the file when disposed', () => {
    const instance = new Instance(env);
    instance.write(['/a']);
    expect(read(instance.id)).toEqual({ protocolVersion: SHIM_PROTOCOL_VERSION, folders: ['/a'], socketPath: instance.socketPath, pid: process.pid });
    instance.write(['/a', '/b']);
    expect(read(instance.id).folders).toEqual(['/a', '/b']);
    instance.dispose();
    expect(fs.existsSync(instanceFile(instance.id, env))).toBe(false);
  });

  it.skipIf(process.platform === 'win32')('keeps the folder and file readable only by the user', () => {
    const instance = new Instance(env);
    instance.write([]);
    expect(fs.statSync(path.join(home, 'instances')).mode & 0o777).toBe(0o700);
    expect(fs.statSync(instanceFile(instance.id, env)).mode & 0o777).toBe(0o600);
    instance.dispose();
  });

  it('cleans up after crashed windows, and leaves running ones alone', () => {
    const running = new Instance(env);
    running.write([]);
    fs.writeFileSync(instanceFile('dead', env), JSON.stringify({ pid: 999999999, folders: [] }));
    fs.writeFileSync(instanceFile('broken', env), '{');
    new Instance(env);
    expect(fs.existsSync(instanceFile('dead', env))).toBe(false);
    expect(fs.existsSync(instanceFile('broken', env))).toBe(false);
    expect(fs.existsSync(instanceFile(running.id, env))).toBe(true);
  });
});
