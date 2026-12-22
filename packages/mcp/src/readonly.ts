/** Statements that start with one of these keywords can be read-only. */
const READ_STARTS = new Set(['select', 'with', 'show', 'explain', 'describe', 'desc', 'values', 'table', 'pragma']);

/**
 * Keywords that make a statement count as a write wherever they appear outside strings,
 * quoted identifiers and comments. The list is deliberately broad: a false "write" only
 * costs the user a permission prompt, a false "read" would skip one.
 */
const WRITE_WORDS = new Set([
  'insert', 'update', 'delete', 'merge', 'upsert', 'replace', 'create', 'alter', 'drop', 'truncate',
  'rename', 'grant', 'revoke', 'into', 'call', 'exec', 'execute', 'copy', 'lock', 'vacuum', 'analyze',
  'analyse', 'reindex', 'cluster', 'set', 'reset', 'do', 'comment', 'attach', 'detach', 'load', 'begin',
  'commit', 'rollback', 'savepoint', 'release', 'prepare', 'deallocate', 'listen', 'notify', 'refresh',
  'optimize', 'flush', 'kill', 'handler', 'install', 'uninstall', 'use', 'shutdown', 'backup', 'restore',
  'deny', 'dbcc', 'reconfigure', 'discard', 'checkpoint', 'purge',
]);

/** SQLite pragmas whose argument selects what to read. Any other pragma with an argument changes a setting. */
const READ_PRAGMAS_WITH_ARGUMENT = new Set([
  'table_info', 'table_xinfo', 'table_list', 'index_list', 'index_info', 'index_xinfo',
  'foreign_key_list', 'foreign_key_check', 'integrity_check', 'quick_check',
]);
/** SQLite pragmas that change the database even without an argument. */
const WRITE_PRAGMAS = new Set(['wal_checkpoint', 'incremental_vacuum']);

interface Scan {
  /** The SQL without comments, string literals and quoted identifiers. */
  stripped: string;
  /**
   * Whether databases disagree about where a comment or quoted text in this SQL ends, so that
   * `stripped` may lack text that some database runs. For example, `#` starts a comment in
   * MySQL but is an operator in PostgreSQL.
   */
  ambiguous: boolean;
  /** Whether it has a comment that MySQL or MariaDB runs as SQL. */
  executableComment: boolean;
}

/** Text that is safe to skip inside `...` and [...], which not every database treats as quotes. */
const PLAIN_QUOTED = /^[^'"`[\]\\;#$]*$/;

function scan(sql: string): Scan {
  let stripped = '';
  // A backslash escapes a quote in MySQL strings, but is an ordinary character in standard SQL.
  let ambiguous = sql.includes('\\');
  let executableComment = false;
  let i = 0;
  while (i < sql.length) {
    const c = sql[i]!;
    const next = sql[i + 1];
    if ((c === '-' && next === '-') || c === '#') {
      // MySQL needs a space after "--": 1--1 is arithmetic there.
      if (c === '#' || !/^--([ \t\r\n]|$)/.test(sql.slice(i, i + 3))) ambiguous = true;
      let end = i;
      while (end < sql.length && sql[end] !== '\n' && sql[end] !== '\r') end++;
      // A lone carriage return ends a comment in PostgreSQL only.
      if (sql[end] === '\r' && sql[end + 1] !== '\n') ambiguous = true;
      i = end;
    } else if (c === '/' && next === '*') {
      const end = sql.indexOf('*/', i + 2);
      const body = sql.slice(i + 2, end === -1 ? sql.length : end);
      if (/^M?!/i.test(body)) executableComment = true;
      // Comments nest in PostgreSQL and SQL Server, but not in MySQL or SQLite.
      if (end === -1 || body.includes('/*')) ambiguous = true;
      i = end === -1 ? sql.length : end + 2;
      stripped += ' ';
    } else if (c === '$' && next !== undefined && /[a-z_$\u0080-\uffff]/i.test(next)) {
      // Dollar quotes are PostgreSQL's; elsewhere, and inside a name, $ is an ordinary character.
      ambiguous = true;
      stripped += ' ';
      i++;
    } else if (c === "'" || c === '"' || c === '`' || c === '[') {
      const close = c === '[' ? ']' : c;
      let j = i + 1;
      while (j < sql.length) {
        if (sql[j] === close) {
          if (sql[j + 1] === close && close !== ']') {
            j += 2;
            continue;
          }
          break;
        }
        if (sql[j] === '\\' && (c === "'" || c === '"')) j++;
        j++;
      }
      const body = sql.slice(i + 1, j);
      if (j >= sql.length) ambiguous = true;
      // [ is also an array subscript, and ` is not a quote everywhere.
      if ((c === '`' || c === '[') && (!PLAIN_QUOTED.test(body) || /--|\/\*/.test(body))) ambiguous = true;
      // SQL Server writes ] inside [...] as ]].
      if (c === '[' && sql[j + 1] === ']') ambiguous = true;
      // Oracle's q'[...]' and the triple quotes of some databases end elsewhere.
      if (c === "'" && /(^|[^a-z0-9_])n?q$/i.test(sql.slice(Math.max(0, i - 3), i))) ambiguous = true;
      if ((c === "'" || c === '"') && sql.startsWith(c + c, i + 1)) ambiguous = true;
      i = j + 1;
      stripped += ' ? ';
    } else {
      stripped += c;
      i++;
    }
  }
  return { stripped, ambiguous, executableComment };
}

/** Removes comments, string literals and quoted identifiers, keeping statement separators. */
export function stripSql(sql: string): string {
  return scan(sql).stripped;
}

const wordsOf = (sql: string): string[] => sql.toLowerCase().match(/[a-z_][a-z0-9_]*/g) ?? [];

function isReadOnlyPragma(statement: string): boolean {
  const m = /^pragma\s+(?:[\w?]+\s*\.\s*)?(\w+)\s*(\S?)/i.exec(statement);
  if (!m) return false;
  const name = m[1]!.toLowerCase();
  if (WRITE_PRAGMAS.has(name)) return false;
  return m[2] === '' || (m[2] === '(' && READ_PRAGMAS_WITH_ARGUMENT.has(name));
}

/**
 * Whether every statement in `sql` only reads data, judged from its text alone.
 *
 * The SQL can be for any database, and they differ in how they quote and comment. SQL that they
 * could read differently counts as read-only only if it is a single statement and has no write
 * keyword anywhere, not even in strings and comments.
 *
 * This is a gate for permission prompts, not a security boundary: functions with side
 * effects (for example `SELECT nextval(...)`) still pass, so agents should use a
 * database user that has only the rights they need.
 */
export function isReadOnlySql(sql: string): boolean {
  const { stripped, ambiguous, executableComment } = scan(sql);
  if (executableComment) return false;
  if (ambiguous) {
    if (sql.replace(/;\s*$/, '').includes(';')) return false;
    if (wordsOf(sql).some((w) => WRITE_WORDS.has(w))) return false;
  }
  const statements = stripped
    .split(';')
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
  if (statements.length === 0) return false;
  return statements.every((statement) => {
    const words = wordsOf(statement);
    const first = words[0];
    if (first === undefined || !READ_STARTS.has(first)) return false;
    if (words.some((w) => WRITE_WORDS.has(w))) return false;
    // SELECT ... FOR UPDATE / FOR SHARE takes locks.
    if (/\bfor\s+(no\s+key\s+)?(update|share)\b/.test(statement.toLowerCase())) return false;
    if (first === 'pragma' && !isReadOnlyPragma(statement)) return false;
    return true;
  });
}
