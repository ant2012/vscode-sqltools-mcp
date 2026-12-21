import { describe, expect, it } from 'vitest';
import { connectionFingerprint, stableStringify } from '../src/index';

const conn = { name: 'Dev', driver: 'MySQL', server: 'localhost', port: 3306, mysqlOptions: { enableSsl: 'Disabled', authProtocol: 'default' } };

describe('connectionFingerprint', () => {
  it('ignores key order, at every level', () => {
    const reordered = { mysqlOptions: { authProtocol: 'default', enableSsl: 'Disabled' }, port: 3306, server: 'localhost', driver: 'MySQL', name: 'Dev' };
    expect(connectionFingerprint(reordered, 's')).toBe(connectionFingerprint(conn, 's'));
  });

  it('ignores runtime state', () => {
    expect(connectionFingerprint({ ...conn, isConnected: true, isActive: true }, 's')).toBe(connectionFingerprint(conn, 's'));
  });

  it.each([
    ['server', { server: 'prod-db' }],
    ['port', { port: 3307 }],
    ['name', { name: 'Dev 2' }],
    ['a nested option', { mysqlOptions: { enableSsl: 'Enabled', authProtocol: 'default' } }],
    ['a new field', { password: 'x' }],
  ])('changes when %s changes', (_what, change) => {
    expect(connectionFingerprint({ ...conn, ...change }, 's')).not.toBe(connectionFingerprint(conn, 's'));
  });

  it('depends on the salt', () => {
    expect(connectionFingerprint(conn, 'a')).not.toBe(connectionFingerprint(conn, 'b'));
  });
});

describe('stableStringify', () => {
  it('sorts keys and drops undefined values', () => {
    expect(stableStringify({ b: 1, a: [{ d: 2, c: undefined }] })).toBe('{"a":[{"d":2}],"b":1}');
  });
});
