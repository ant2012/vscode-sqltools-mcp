import { describe, expect, it, vi } from 'vitest';
import { AccessControl, type Choice, type Grant, type Prompt } from '../../src/access';
import type { SqlToolsConnection } from '../../src/sqltools';

const dev: SqlToolsConnection = { name: 'Dev', driver: 'MySQL', server: 'localhost', database: 'shop' };
const prod: SqlToolsConnection = { name: 'Prod', driver: 'MySQL', server: 'db.example', database: 'shop' };

function setup(...answers: Choice[]) {
  let stored: Grant[] = [];
  const store = { get: () => stored, set: async (g: Grant[]) => void (stored = g) };
  const prompt = vi.fn<Prompt>(async () => answers.shift() ?? 'deny');
  const access = new AccessControl(store, 'salt', prompt);
  let connections = [dev, prod];
  const authorize = (c: SqlToolsConnection, level: 'read' | 'write') => access.authorize(c, level, { sql: 'sql' }, async () => connections);
  return { access, prompt, authorize, stored: () => stored, setConnections: (c: SqlToolsConnection[]) => (connections = c), restart: () => new AccessControl(store, 'salt', prompt) };
}

describe('AccessControl', () => {
  it('asks when there is no grant, and Deny refuses', async () => {
    const t = setup('deny');
    expect(await t.authorize(dev, 'read')).toBe(false);
    expect(t.prompt).toHaveBeenCalledWith({ connection: dev, level: 'read', action: { sql: 'sql' } });
    expect(t.access.accessOf(dev)).toBe('none');
  });

  it('reports every answer for the audit log', async () => {
    const t = setup('session');
    const decisions: string[] = [];
    t.access.onDecision = (r, c) => decisions.push(`${r.connection.name} ${r.level} ${c}`);
    await t.authorize(dev, 'write');
    await t.authorize(dev, 'read');
    expect(decisions).toEqual(['Dev write session']);
  });

  it('Allow allows only that call', async () => {
    const t = setup('once', 'deny');
    expect(await t.authorize(dev, 'read')).toBe(true);
    expect(await t.authorize(dev, 'read')).toBe(false);
    expect(t.prompt).toHaveBeenCalledTimes(2);
  });

  it('This Session remembers in memory only', async () => {
    const t = setup('session');
    expect(await t.authorize(dev, 'read')).toBe(true);
    expect(await t.authorize(dev, 'read')).toBe(true);
    expect(t.prompt).toHaveBeenCalledTimes(1);
    expect(t.stored()).toEqual([]);
    expect(t.restart().accessOf(dev)).toBe('none');
  });

  it('Always is stored and survives a restart', async () => {
    const t = setup('always');
    await t.authorize(dev, 'read');
    expect(t.stored()).toHaveLength(1);
    expect(t.restart().accessOf(dev)).toBe('read');
  });

  it('grants are per connection', async () => {
    const t = setup('always', 'deny');
    await t.authorize(dev, 'read');
    expect(await t.authorize(prod, 'read')).toBe(false);
  });

  it('a write grant covers reads; a read grant asks again for writes', async () => {
    const t = setup('session', 'session');
    await t.authorize(dev, 'read');
    expect(t.access.accessOf(dev)).toBe('read');
    expect(await t.authorize(dev, 'write')).toBe(true);
    expect(t.prompt).toHaveBeenLastCalledWith(expect.objectContaining({ level: 'write' }));
    expect(t.access.accessOf(dev)).toBe('write');
    expect(await t.authorize(dev, 'read')).toBe(true);
    expect(t.prompt).toHaveBeenCalledTimes(2);
  });

  it('a changed connection asks again and loses its old grants', async () => {
    const t = setup('always', 'deny');
    await t.authorize(dev, 'write');
    const changed = { ...dev, port: 3307 };
    t.setConnections([changed, prod]);
    expect(t.access.accessOf(changed)).toBe('none');
    expect(await t.authorize(changed, 'read')).toBe(false);
    expect(t.stored()).toEqual([]);
    // Undoing the change doesn't bring the old grant back.
    t.setConnections([dev, prod]);
    expect(t.access.accessOf(dev)).toBe('none');
  });

  it('a removed connection loses its grants', async () => {
    const t = setup('session', 'always', 'once');
    await t.authorize(dev, 'read');
    await t.authorize(prod, 'read');
    t.setConnections([prod]);
    await t.authorize(prod, 'read');
    expect(t.access.grants().map((g) => g.connectionName)).toEqual(['Prod']);
  });

  it('runtime state does not count as a change', async () => {
    const t = setup('always');
    await t.authorize(dev, 'read');
    expect(t.access.accessOf({ ...dev, isConnected: true, isActive: true })).toBe('read');
  });

  it('Always Allow All grants the connections that exist now, not later ones', async () => {
    const t = setup('always-all', 'deny');
    await t.authorize(dev, 'write');
    expect(t.access.accessOf(prod)).toBe('write');
    expect(t.restart().accessOf(prod)).toBe('write');
    const added = { name: 'New', driver: 'MySQL', server: 'new', database: 'x' };
    t.setConnections([dev, prod, added]);
    expect(t.access.accessOf(added)).toBe('none');
    expect(await t.authorize(added, 'read')).toBe(false);
  });

  it('asks one dialog at a time, so concurrent calls reuse the answer', async () => {
    const t = setup('session');
    const [a, b] = await Promise.all([t.authorize(dev, 'read'), t.authorize(dev, 'read')]);
    expect([a, b]).toEqual([true, true]);
    expect(t.prompt).toHaveBeenCalledTimes(1);
  });

  it('keeps working after a dialog fails', async () => {
    const t = setup();
    t.prompt.mockRejectedValueOnce(new Error('boom')).mockResolvedValueOnce('once');
    await expect(t.authorize(dev, 'read')).rejects.toThrow('boom');
    expect(await t.authorize(dev, 'read')).toBe(true);
  });

  it('revokes picked grants, or all of them', async () => {
    const t = setup('always', 'session');
    await t.authorize(dev, 'read');
    await t.authorize(prod, 'read');
    await t.access.revoke((g) => g.connectionName === 'Dev');
    expect(t.access.accessOf(dev)).toBe('none');
    expect(t.access.accessOf(prod)).toBe('read');
    await t.access.revoke();
    expect(t.access.grants()).toEqual([]);
  });
});
