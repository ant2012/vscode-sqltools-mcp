/**
 * Error reports to Sentry (docs/design.md §7).
 *
 * Only errors from this extension's own code or from SQLTools are reported, never expected
 * outcomes such as a denied dialog or a SQL error from the database. A report carries the error
 * type, a scrubbed message, the stack, the tool, the driver and versions. It never carries SQL,
 * results or connection details: every string a connection setting holds is removed from the
 * message, and so are quoted text, addresses, emails and file paths.
 *
 * Events go straight to Sentry's envelope endpoint with fetch, without the Sentry SDK, which
 * would hook into the extension host that every extension shares.
 */
import * as crypto from 'node:crypto';

/** The project's DSN. It only lets clients send events, so it ships in the extension. */
export const SENTRY_DSN = 'https://501211cf625b746b0e7015ec410654a3@o4512641220870144.ingest.us.sentry.io/4512641254096896';

/** Each distinct error is sent once per session, and at most this many reports in all. */
export const MAX_REPORTS_PER_SESSION = 20;

export interface ReportContext {
  /** The MCP tool or the part of the extension that failed, e.g. "run_query" or "activate". */
  where: string;
  /** The SQLTools driver of the connection involved, e.g. "MySQL". */
  driver?: string;
  /** Strings to remove from the message: the values of the connection's settings. */
  secrets?: string[];
}

export interface Environment {
  extensionVersion: string;
  vscodeVersion: string;
  sqltoolsVersion?: string;
  /** Driver extension versions by driver name. */
  driverVersion?: (driver: string) => string | undefined;
  os: string;
}

export interface Dsn {
  /** https://<host>/api/<project>/envelope/?sentry_key=<key>&sentry_version=7 */
  url: string;
  raw: string;
}

export function parseDsn(dsn: string): Dsn | undefined {
  const m = /^(https?):\/\/([^@/]+)@([^/]+)\/(\d+)$/.exec(dsn.trim());
  if (!m) return undefined;
  const [, scheme, key, host, project] = m;
  return { url: `${scheme}://${host}/api/${project}/envelope/?sentry_key=${key}&sentry_version=7`, raw: dsn.trim() };
}

/** Every string in a connection's settings, nested ones included: they are removed from reports. */
export function connectionStrings(value: unknown, out: string[] = []): string[] {
  if (typeof value === 'string') out.push(value);
  else if (typeof value === 'number') out.push(String(value));
  else if (Array.isArray(value)) value.forEach((v) => connectionStrings(v, out));
  else if (value && typeof value === 'object') Object.values(value).forEach((v) => connectionStrings(v, out));
  return out;
}

/** Removes anything that could identify a database, its data or the user from a message. */
export function scrub(text: string, secrets: string[] = []): string {
  let out = text;
  // Longest first, so "shop_archive" goes before "shop".
  for (const s of [...secrets].filter((x) => x.length >= 2).sort((a, b) => b.length - a.length)) {
    out = out.split(s).join('<conn>');
  }
  return out
    .replace(/'[^'\n]*'|"[^"\n]*"|`[^`\n]*`/g, '<str>')
    .replace(/\b[\w.+-]+@[\w-]+(\.[\w-]+)+\b/g, '<email>')
    .replace(/\b[a-z][a-z0-9+.-]*:\/\/\S+/gi, '<url>')
    .replace(/\b\d{1,3}(\.\d{1,3}){3}(:\d+)?\b/g, '<ip>')
    .replace(/\b(?:[0-9a-f]{1,4}:){2,7}[0-9a-f]{1,4}\b/gi, '<ip>')
    .replace(/(?:[A-Za-z]:\\|\/)(?:[^\s:/\\]+[/\\])+([^\s:/\\]+)/g, '<path>/$1');
}

export interface Frame {
  function?: string;
  filename: string;
  lineno?: number;
  colno?: number;
  in_app: boolean;
}

/** Turns a V8 stack into Sentry frames, oldest call first, with file names cut to their base name. */
export function parseStack(stack: string | undefined): Frame[] {
  const frames: Frame[] = [];
  for (const line of (stack ?? '').split('\n')) {
    const m = /^\s*at (?:(.+?) \()?(.+?):(\d+):(\d+)\)?$/.exec(line);
    if (!m) continue;
    const [, fn, file, lineno, colno] = m;
    const base = file!.replace(/^file:\/\//, '').split(/[/\\]/).pop()!;
    const inApp = /[/\\]ant2012\.vscode-sqltools-mcp[^/\\]*[/\\]|[/\\]packages[/\\]extension[/\\]/.test(file!);
    frames.push({
      ...(fn ? { function: fn } : {}),
      filename: file!.startsWith('node:') ? file! : base,
      lineno: Number(lineno),
      colno: Number(colno),
      in_app: inApp,
    });
  }
  return frames.reverse();
}

/** The Sentry event for an error. */
export function toEvent(error: Error, context: ReportContext, env: Environment, now = new Date()): Record<string, unknown> {
  const driverVersion = context.driver ? env.driverVersion?.(context.driver) : undefined;
  return {
    event_id: crypto.randomUUID().replace(/-/g, ''),
    timestamp: now.toISOString(),
    platform: 'node',
    level: 'error',
    release: `vscode-sqltools-mcp@${env.extensionVersion}`,
    environment: 'production',
    // No user, no server name: Sentry would otherwise fill these from the request.
    user: { ip_address: null },
    tags: {
      where: context.where,
      ...(context.driver ? { driver: context.driver } : {}),
      ...(driverVersion ? { driver_version: driverVersion } : {}),
      vscode: env.vscodeVersion,
      ...(env.sqltoolsVersion ? { sqltools: env.sqltoolsVersion } : {}),
    },
    contexts: { os: { name: env.os }, runtime: { name: 'node', version: process.versions.node } },
    exception: {
      values: [
        {
          type: error.name || 'Error',
          value: scrub(error.message, context.secrets),
          stacktrace: { frames: parseStack(error.stack) },
        },
      ],
    },
  };
}

/** Sentry's envelope format: a header line, an item header line and the event. */
export function toEnvelope(event: Record<string, unknown>, dsn: Dsn, now = new Date()): string {
  return [
    JSON.stringify({ event_id: event.event_id, sent_at: now.toISOString(), dsn: dsn.raw }),
    JSON.stringify({ type: 'event' }),
    JSON.stringify(event),
  ].join('\n');
}

export type Fetch = (url: string, init: { method: string; headers: Record<string, string>; body: string }) => Promise<unknown>;

/**
 * Sends error reports while `enabled()` says so (the user's telemetry and extension settings).
 * Never throws and never waits: a failed report is dropped.
 */
export class ErrorReporter {
  private readonly sent = new Set<string>();

  constructor(
    private readonly dsn: Dsn | undefined,
    private readonly env: Environment,
    private readonly enabled: () => boolean,
    private readonly fetch: Fetch = globalThis.fetch as unknown as Fetch,
  ) {}

  report(error: unknown, context: ReportContext): void {
    try {
      if (!this.dsn || !this.enabled() || this.sent.size >= MAX_REPORTS_PER_SESSION) return;
      const err = error instanceof Error ? error : new Error(String(error));
      const event = toEvent(err, context, this.env);
      const values = (event.exception as { values: { type: string; value: string; stacktrace: { frames: Frame[] } }[] }).values[0]!;
      const top = values.stacktrace.frames.at(-1);
      const key = [context.where, values.type, values.value, top?.function, top?.lineno].join('|');
      if (this.sent.has(key)) return;
      this.sent.add(key);
      void this.fetch(this.dsn.url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-sentry-envelope' },
        body: toEnvelope(event, this.dsn),
      }).catch(() => undefined);
    } catch {
      // Reporting must never break the extension.
    }
  }
}
