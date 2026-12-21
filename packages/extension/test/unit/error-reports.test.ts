import { describe, expect, it, vi } from 'vitest';
import {
  ErrorReporter,
  MAX_REPORTS_PER_SESSION,
  connectionStrings,
  parseDsn,
  parseStack,
  scrub,
  toEnvelope,
  toEvent,
  type Environment,
} from '../../src/error-reports';

const env: Environment = {
  extensionVersion: '0.2.2',
  vscodeVersion: '1.151.1',
  sqltoolsVersion: '0.28.6',
  driverVersion: (d) => (d === 'MySQL' ? '0.6.7' : undefined),
  os: 'darwin 25.0.0',
};
const DSN = 'https://abc123@o456.ingest.de.sentry.io/789';

describe('parseDsn', () => {
  it('builds the envelope URL with the public key', () => {
    expect(parseDsn(DSN)).toEqual({ url: 'https://o456.ingest.de.sentry.io/api/789/envelope/?sentry_key=abc123&sentry_version=7', raw: DSN });
  });
  it('rejects an empty or malformed DSN, which turns reporting off', () => {
    expect(parseDsn('')).toBeUndefined();
    expect(parseDsn('not a dsn')).toBeUndefined();
  });
});

describe('scrub', () => {
  it('removes the connection\'s own strings, longest first', () => {
    expect(scrub('Unknown database shop_archive on db.internal for shop', ['shop', 'shop_archive', 'db.internal'])).toBe(
      'Unknown database <conn> on <conn> for <conn>',
    );
  });
  it('removes quoted text, emails, URLs, addresses and paths', () => {
    expect(scrub(`Access denied for user 'dev'@'10.0.0.5' (using password: YES)`)).toBe('Access denied for user <str>@<str> (using password: YES)');
    expect(scrub('connect ECONNREFUSED 127.0.0.1:53306')).toBe('connect ECONNREFUSED <ip>');
    expect(scrub('mail ann@example.com at postgres://u:p@h/db')).toBe('mail <email> at <url>');
    expect(scrub('ENOENT: /Users/ann/projects/app/data.db')).toBe('ENOENT: <path>/data.db');
    expect(scrub('table "orders" has no column `secret`')).toBe('table <str> has no column <str>');
  });
  it('keeps numbers from the settings out too, such as a port', () => {
    expect(scrub('port 53306 refused', connectionStrings({ port: 53306 }))).toBe('port <conn> refused');
  });
});

describe('connectionStrings', () => {
  it('collects every string and number, nested ones too', () => {
    expect(connectionStrings({ name: 'a', port: 1, opts: { ssl: { ca: 'x' } }, list: ['y'], on: true })).toEqual(['a', '1', 'x', 'y']);
  });
});

describe('parseStack', () => {
  it('reads V8 frames, oldest first, with base file names and in-app marked', () => {
    const stack = [
      'Error: boom',
      '    at SqlToolsBridge.query (/Users/ann/.vscode/extensions/ant2012.vscode-sqltools-mcp-0.2.2/dist/extension.js:120:11)',
      '    at async runQuery (/Users/ann/.vscode/extensions/ant2012.vscode-sqltools-mcp-0.2.2/dist/extension.js:300:5)',
      '    at process.processTicksAndRejections (node:internal/process/task_queues:105:5)',
    ].join('\n');
    expect(parseStack(stack)).toEqual([
      { function: 'process.processTicksAndRejections', filename: 'node:internal/process/task_queues', lineno: 105, colno: 5, in_app: false },
      { function: 'async runQuery', filename: 'extension.js', lineno: 300, colno: 5, in_app: true },
      { function: 'SqlToolsBridge.query', filename: 'extension.js', lineno: 120, colno: 11, in_app: true },
    ]);
  });
});

describe('toEvent and toEnvelope', () => {
  it('carries versions, tool and driver, and a scrubbed message, but no user or server', () => {
    const e = new Error(`Unknown database 'shop'`);
    const event = toEvent(e, { where: 'run_query', driver: 'MySQL', secrets: ['shop'] }, env, new Date('2026-12-21T00:00:00Z'));
    expect(event).toMatchObject({
      platform: 'node',
      level: 'error',
      release: 'vscode-sqltools-mcp@0.2.2',
      user: { ip_address: null },
      tags: { where: 'run_query', driver: 'MySQL', driver_version: '0.6.7', vscode: '1.151.1', sqltools: '0.28.6' },
      contexts: { os: { name: 'darwin 25.0.0' } },
      exception: { values: [{ type: 'Error', value: 'Unknown database <str>' }] },
    });
    expect(event.event_id).toMatch(/^[0-9a-f]{32}$/);
    expect(JSON.stringify(event)).not.toContain('server_name');
    const [header, item, body] = toEnvelope(event, parseDsn(DSN)!).split('\n');
    expect(JSON.parse(header!)).toMatchObject({ event_id: event.event_id, dsn: DSN });
    expect(JSON.parse(item!)).toEqual({ type: 'event' });
    expect(JSON.parse(body!)).toEqual(event);
  });
});

describe('ErrorReporter', () => {
  const setup = (enabled = true, dsn: string = DSN) => {
    const fetch = vi.fn(async () => ({}));
    return { fetch, reporter: new ErrorReporter(parseDsn(dsn), env, () => enabled, fetch) };
  };

  it('posts an envelope to Sentry', () => {
    const { fetch, reporter } = setup();
    reporter.report(new Error('boom'), { where: 'run_query' });
    expect(fetch).toHaveBeenCalledWith(parseDsn(DSN)!.url, expect.objectContaining({ method: 'POST', headers: { 'Content-Type': 'application/x-sentry-envelope' } }));
  });

  it('sends nothing when disabled or without a DSN', () => {
    const off = setup(false);
    off.reporter.report(new Error('boom'), { where: 'run_query' });
    const noDsn = setup(true, '');
    noDsn.reporter.report(new Error('boom'), { where: 'run_query' });
    expect(off.fetch).not.toHaveBeenCalled();
    expect(noDsn.fetch).not.toHaveBeenCalled();
  });

  it('sends each distinct error once per session, and stops at the session limit', () => {
    const { fetch, reporter } = setup();
    const same = new Error('boom');
    reporter.report(same, { where: 'run_query' });
    reporter.report(same, { where: 'run_query' });
    expect(fetch).toHaveBeenCalledTimes(1);
    for (let i = 0; i < MAX_REPORTS_PER_SESSION + 5; i++) reporter.report(new Error(`boom ${i}`), { where: `t${i}` });
    expect(fetch).toHaveBeenCalledTimes(MAX_REPORTS_PER_SESSION);
  });

  it('never throws, even when sending fails', async () => {
    const reporter = new ErrorReporter(parseDsn(DSN), env, () => true, () => Promise.reject(new Error('offline')));
    expect(() => reporter.report('not even an Error', { where: 'x' })).not.toThrow();
    const broken = new ErrorReporter(parseDsn(DSN), env, () => {
      throw new Error('settings broke');
    });
    expect(() => broken.report(new Error('boom'), { where: 'x' })).not.toThrow();
  });
});
