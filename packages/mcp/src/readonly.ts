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
  'optimize', 'flush', 'kill', 'handler', 'install', 'uninstall', 'use',
]);

/** Removes comments, string literals and quoted identifiers, keeping statement separators. */
export function stripSql(sql: string): string {
  let out = '';
  let i = 0;
  while (i < sql.length) {
    const c = sql[i];
    const next = sql[i + 1];
    if (c === '-' && next === '-') {
      const end = sql.indexOf('\n', i);
      i = end === -1 ? sql.length : end;
    } else if (c === '#') {
      const end = sql.indexOf('\n', i);
      i = end === -1 ? sql.length : end;
    } else if (c === '/' && next === '*') {
      const end = sql.indexOf('*/', i + 2);
      i = end === -1 ? sql.length : end + 2;
      out += ' ';
    } else if (c === '$' && /^\$[A-Za-z_]*\$/.test(sql.slice(i))) {
      const tag = /^\$[A-Za-z_]*\$/.exec(sql.slice(i))![0];
      const end = sql.indexOf(tag, i + tag.length);
      i = end === -1 ? sql.length : end + tag.length;
      out += ' ? ';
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
      i = j + 1;
      out += ' ? ';
    } else {
      out += c;
      i++;
    }
  }
  return out;
}

/**
 * Whether every statement in `sql` only reads data, judged from its text alone.
 * This is a gate for permission prompts, not a security boundary: functions with side
 * effects (for example `SELECT nextval(...)`) still pass, so agents should use a
 * database user that has only the rights they need.
 */
export function isReadOnlySql(sql: string): boolean {
  const statements = stripSql(sql)
    .split(';')
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
  if (statements.length === 0) return false;
  return statements.every((statement) => {
    const words = statement.toLowerCase().match(/[a-z_][a-z0-9_]*/g) ?? [];
    const first = words[0];
    if (first === undefined || !READ_STARTS.has(first)) return false;
    if (words.some((w) => WRITE_WORDS.has(w))) return false;
    // SELECT ... FOR UPDATE / FOR SHARE takes locks.
    if (/\bfor\s+(no\s+key\s+)?(update|share)\b/.test(statement.toLowerCase())) return false;
    // PRAGMA name = value changes settings.
    if (first === 'pragma' && statement.includes('=')) return false;
    return true;
  });
}
