import { connectionFingerprint } from '@vscode-sqltools-mcp/mcp';
import { throwIfCancelled } from './limited';
import { connectionId, type SqlToolsConnection } from './sqltools';

export type Level = 'read' | 'write';
export type Access = 'none' | Level;

/** The user's answer to an access dialog. */
export type Choice = 'deny' | 'once' | 'session' | 'always' | 'always-all';

export interface Grant {
  connectionId: string;
  connectionName: string;
  level: Level;
  fingerprint: string;
  scope: 'session' | 'always';
  grantedAt: string;
}

/** What the agent wants to do, as the dialog shows it: the SQL it runs, or what a tool does. */
export type Action = { sql: string } | { tool: string };

export interface AccessRequest {
  connection: SqlToolsConnection;
  level: Level;
  action: Action;
}

/** Where "Always" grants and the fingerprint salt are kept (VS Code workspace storage). */
export interface GrantStore {
  get(): Grant[];
  set(grants: Grant[]): PromiseLike<void>;
}

/** Asks the user. Must be something the agent can't answer: a VS Code dialog. Stops waiting when `signal` aborts. */
export type Prompt = (request: AccessRequest, signal?: AbortSignal) => Promise<Choice>;

const covers = (granted: Level, needed: Level) => granted === 'write' || needed === 'read';

/**
 * Per-connection read and write grants. A grant counts only while the connection's settings
 * still match the fingerprint stored with it; a write grant also covers reads.
 */
export class AccessControl {
  private session: Grant[] = [];
  /** Called with every answer to a dialog, for the audit log. */
  onDecision: (request: AccessRequest, choice: Choice) => void = () => undefined;
  /** One dialog at a time, so concurrent calls see each other's answers. */
  private queue: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly store: GrantStore,
    private readonly salt: string,
    public prompt: Prompt,
    private readonly now: () => Date = () => new Date(),
  ) {}

  fingerprint(conn: SqlToolsConnection): string {
    return connectionFingerprint(conn, this.salt);
  }

  /** Every grant, stored and session, including ones whose connection has since changed. */
  grants(): Grant[] {
    return [...this.store.get(), ...this.session];
  }

  /** The access a connection has now without asking. */
  accessOf(conn: SqlToolsConnection): Access {
    const id = connectionId(conn);
    const fp = this.fingerprint(conn);
    const valid = this.grants().filter((g) => g.connectionId === id && g.fingerprint === fp);
    if (valid.some((g) => g.level === 'write')) return 'write';
    return valid.length ? 'read' : 'none';
  }

  /**
   * Whether `level` access to `conn` is allowed, asking the user when no grant covers it.
   * `allConnections` lists the connections that exist now: grants none of them match are dropped
   * first, and "Always Allow All" grants each of them. Throws Cancelled, granting nothing, when
   * `signal` aborts before the user answers.
   */
  authorize(
    conn: SqlToolsConnection,
    level: Level,
    action: Action,
    allConnections: () => Promise<SqlToolsConnection[]>,
    signal?: AbortSignal,
  ): Promise<boolean> {
    const run = async () => {
      const connections = await allConnections();
      await this.dropStale(connections);
      throwIfCancelled(signal);
      const access = this.accessOf(conn);
      if (access !== 'none' && covers(access, level)) return true;
      const request = { connection: conn, level, action };
      const choice = await this.prompt(request, signal);
      throwIfCancelled(signal);
      this.onDecision(request, choice);
      switch (choice) {
        case 'deny':
          return false;
        case 'once':
          return true;
        case 'session':
          this.session.push(this.grant(conn, level, 'session'));
          return true;
        case 'always':
          await this.store.set([...this.store.get(), this.grant(conn, level, 'always')]);
          return true;
        case 'always-all':
          // One grant per connection that existed when the dialog opened; one added later asks on first use.
          await this.store.set([...this.store.get(), ...connections.map((c) => this.grant(c, level, 'always'))]);
          return true;
      }
    };
    const result = this.queue.then(run, run);
    this.queue = result.catch(() => undefined);
    return result;
  }

  /** Removes grants. With no argument, removes all of them. */
  async revoke(which?: (g: Grant) => boolean): Promise<void> {
    const keep = (g: Grant) => (which ? !which(g) : false);
    this.session = this.session.filter(keep);
    await this.store.set(this.store.get().filter(keep));
  }

  /**
   * Drops grants that no current connection matches by ID and fingerprint: the connection was
   * changed or removed. Without this, undoing a change would bring an old grant back.
   */
  async dropStale(current: SqlToolsConnection[]): Promise<void> {
    const live = new Set(current.map((c) => `${connectionId(c)}\0${this.fingerprint(c)}`));
    const stale = (g: Grant) => !live.has(`${g.connectionId}\0${g.fingerprint}`);
    this.session = this.session.filter((g) => !stale(g));
    const stored = this.store.get();
    if (stored.some(stale)) await this.store.set(stored.filter((g) => !stale(g)));
  }

  private grant(conn: SqlToolsConnection, level: Level, scope: Grant['scope']): Grant {
    return {
      connectionId: connectionId(conn),
      connectionName: conn.name,
      level,
      fingerprint: this.fingerprint(conn),
      scope,
      grantedAt: this.now().toISOString(),
    };
  }
}
