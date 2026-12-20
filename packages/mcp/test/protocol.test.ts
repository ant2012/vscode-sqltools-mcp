import { describe, expect, it } from 'vitest';
import { SHIM_PROTOCOL_VERSION, TOOL_NAMES } from '../src/index';

describe('protocol', () => {
  it('exposes the planned tools without duplicates', () => {
    expect(new Set(TOOL_NAMES).size).toBe(TOOL_NAMES.length);
    expect(TOOL_NAMES).toContain('run_query');
  });

  it('has a positive protocol version', () => {
    expect(SHIM_PROTOCOL_VERSION).toBeGreaterThan(0);
  });
});
