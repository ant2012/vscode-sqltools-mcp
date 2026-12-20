import { describe, expect, it } from 'vitest';
import type { InstanceInfo } from '@vscode-sqltools-mcp/mcp';
import { findInstance } from '../src/index';

const instance = (...folders: string[]): InstanceInfo => ({
  protocolVersion: 1,
  folders,
  socketPath: '/tmp/x.sock',
  pid: 1,
});

describe('findInstance', () => {
  const a = instance('/work/app');
  const nested = instance('/work/app/packages/api');
  const other = instance('/work/other');

  it('matches the window with a folder that contains the working directory', () => {
    expect(findInstance('/work/app/src', [a, other])).toBe(a);
    expect(findInstance('/work/app', [a, other])).toBe(a);
  });

  it('prefers the deepest folder', () => {
    expect(findInstance('/work/app/packages/api/src', [a, nested])).toBe(nested);
  });

  it('does not match sibling folders with a shared prefix', () => {
    expect(findInstance('/work/application', [a])).toBeUndefined();
  });

  it('matches any folder of a multi-root window', () => {
    const multi = instance('/work/frontend', '/work/backend');
    expect(findInstance('/work/backend/src', [a, multi])).toBe(multi);
    expect(findInstance('/work/frontend', [a, multi])).toBe(multi);
  });

  it('prefers a deeper folder in a multi-root window over a shallower single folder', () => {
    const multi = instance('/srv/docs', '/work/app/packages/api');
    expect(findInstance('/work/app/packages/api', [a, multi])).toBe(multi);
  });

  it('returns nothing for a window with no folders', () => {
    expect(findInstance('/work/app', [instance()])).toBeUndefined();
  });
});
