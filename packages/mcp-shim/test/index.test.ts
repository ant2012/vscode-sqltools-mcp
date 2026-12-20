import { describe, expect, it } from 'vitest';
import type { InstanceInfo } from '@vscode-sqltools-mcp/mcp';
import { findInstance } from '../src/index';

const instance = (projectPath: string): InstanceInfo => ({
  protocolVersion: 1,
  projectPath,
  port: 1234,
  token: 't',
  pid: 1,
});

describe('findInstance', () => {
  const a = instance('/work/app');
  const nested = instance('/work/app/packages/api');
  const other = instance('/work/other');

  it('matches the project that contains the working directory', () => {
    expect(findInstance('/work/app/src', [a, other])).toBe(a);
    expect(findInstance('/work/app', [a, other])).toBe(a);
  });

  it('prefers the deepest project', () => {
    expect(findInstance('/work/app/packages/api/src', [a, nested])).toBe(nested);
  });

  it('does not match sibling folders with a shared prefix', () => {
    expect(findInstance('/work/application', [a])).toBeUndefined();
  });
});
