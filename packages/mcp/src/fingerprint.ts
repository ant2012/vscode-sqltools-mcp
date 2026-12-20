import * as crypto from 'node:crypto';

/** Fields SQLTools adds at runtime; they change without the connection changing. */
const RUNTIME_FIELDS = new Set(['isConnected', 'isActive']);

/** JSON with object keys sorted at every level, so key order doesn't matter. */
export function stableStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

/**
 * A salted SHA-256 of a connection's settings (every field except runtime state).
 * Grants store it, so any change to the connection (server, database, user, options, name,
 * password) makes the grant stop matching. The salt keeps the hash from revealing settings
 * such as a password stored in the connection.
 */
export function connectionFingerprint(connection: Record<string, unknown>, salt: string): string {
  const settings = Object.fromEntries(Object.entries(connection).filter(([k]) => !RUNTIME_FIELDS.has(k)));
  return crypto.createHash('sha256').update(salt).update('\0').update(stableStringify(settings)).digest('hex');
}
