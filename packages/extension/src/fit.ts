/** Keeping tool results within the size limit. */

/** JSON that survives the values database drivers return (BigInt, Buffer, Date). */
export function json(value: unknown): string {
  return JSON.stringify(
    value,
    (_key, v: unknown) => {
      if (typeof v === 'bigint') return v.toString();
      if (v && typeof v === 'object' && (v as { type?: unknown }).type === 'Buffer' && Array.isArray((v as { data?: unknown }).data)) {
        return `<${(v as { data: unknown[] }).data.length} bytes>`;
      }
      return v;
    },
    2,
  );
}

/** The result of one SQL statement, as the agent gets it. */
export interface Statement {
  query: string;
  columns?: string[];
  rows?: Record<string, unknown>[];
  rowCount?: number;
  truncated?: string;
  messages?: string[];
  error?: string;
}

/** Cuts `text` to at most `max` characters, saying how many are missing when there is room to. */
export function clip(text: string, max: number): string {
  if (text.length <= max) return text;
  const note = `… [cut, ${text.length} characters in all]`;
  return note.length < max ? text.slice(0, max - note.length) + note : text.slice(0, max);
}

const clipList = (list: string[], max: number): string[] => {
  const kept = list.slice(0, max).map((s) => clip(s, max));
  return list.length > max ? [...kept, `… [${list.length - max} more]`] : kept;
};

/** Cuts everything but the rows: each text to `max` characters, each list to `max` items. */
function clipText(s: Statement, max: number): Statement {
  const out: Statement = {
    ...s,
    query: clip(s.query, max),
    ...(s.columns ? { columns: clipList(s.columns, max) } : {}),
    ...(s.messages ? { messages: clipList(s.messages, max) } : {}),
    ...(s.error === undefined ? {} : { error: clip(s.error, max) }),
  };
  const same = json(out) === json(s);
  return same || s.truncated ? out : { ...out, truncated: 'Long text was cut to keep the result small.' };
}

/**
 * Makes the JSON of `statements` fit in `maxChars`. Cuts very long text first, so that it can't
 * push out the rows, then rows, halving each statement's rows each round, then the remaining
 * text, and last whole statements.
 */
export function fit(statements: Statement[], maxChars: number): Statement[] {
  const tooLong = (s: Statement[]) => json(s).length > maxChars;
  if (!tooLong(statements)) return statements;
  let max = Math.max(1, Math.floor(maxChars / 10));
  let out = statements.map((s) => clipText(s, max));
  while (tooLong(out) && out.some((s) => s.rows?.length)) {
    out = out.map((s) =>
      s.rows?.length
        ? { ...s, rows: s.rows.slice(0, Math.floor(s.rows.length / 2)), truncated: 'Rows were cut to keep the result small. Narrow the query to see more.' }
        : s,
    );
  }
  while (tooLong(out) && max > 20) {
    max = Math.floor(max / 2);
    out = out.map((s) => clipText(s, max));
  }
  let shown = out.length;
  while (tooLong(out) && shown > 1) {
    shown = Math.floor(shown / 2);
    out = [...out.slice(0, shown), { query: '', truncated: `The results of ${statements.length - shown} more statements were left out. They did run.` }];
  }
  return out;
}
