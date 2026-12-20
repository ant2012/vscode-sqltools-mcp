import * as os from 'node:os';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { SHIM_PROTOCOL_VERSION, TOOL_NAMES, homeDir, instanceFile, socketPathFor } from '../src/index';

describe('protocol', () => {
  it('exposes the tools without duplicates', () => {
    expect(new Set(TOOL_NAMES).size).toBe(TOOL_NAMES.length);
    expect(TOOL_NAMES).toContain('run_query');
  });

  it('has a positive protocol version', () => {
    expect(SHIM_PROTOCOL_VERSION).toBeGreaterThan(0);
  });

  it('keeps its files in ~/.vscode-sqltools-mcp unless SQLTOOLS_MCP_HOME is set', () => {
    expect(homeDir({})).toBe(path.join(os.homedir(), '.vscode-sqltools-mcp'));
    expect(homeDir({ SQLTOOLS_MCP_HOME: '/tmp/x' })).toBe('/tmp/x');
    expect(instanceFile('abc', { SQLTOOLS_MCP_HOME: '/tmp/x' })).toBe(path.join('/tmp/x', 'instances', 'abc.json'));
  });

  it('uses a socket file on Unix and a named pipe on Windows', () => {
    const env = { SQLTOOLS_MCP_HOME: '/tmp/x' };
    expect(socketPathFor('abc', env, 'darwin')).toBe(path.join('/tmp/x', 'instances', 'abc.sock'));
    expect(socketPathFor('abc', env, 'win32')).toBe('\\\\.\\pipe\\sqltools-mcp-abc');
  });
});
