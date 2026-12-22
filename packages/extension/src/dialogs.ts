import { execFile } from 'node:child_process';
import * as vscode from 'vscode';
import type { AccessControl, AccessRequest, Choice, Grant } from './access';

interface Answer extends vscode.MessageItem {
  choice: Choice | 'show-sql';
}

/** The buttons, in order. Deny replaces VS Code's Cancel button: it is also what Esc and closing the dialog do. */
function answers(request: AccessRequest): Answer[] {
  return [
    { title: 'Allow', choice: 'once' },
    { title: 'Allow for This Session', choice: 'session' },
    { title: `Always Allow "${request.connection.name}"`, choice: 'always' },
    { title: 'Always Allow All', choice: 'always-all' },
    { title: 'Deny', choice: 'deny', isCloseAffordance: true },
  ];
}

const SHOW_SQL: Answer = { title: 'Show Full SQL', choice: 'show-sql' };

/** How long a dialog waits for the user before the tool call is denied. */
export const DIALOG_TIMEOUT_MS = 5 * 60_000;

/** Tells a user who is in another app (an agent in a terminal, say) that VS Code is asking. */
export function notifyOutsideVsCode(title: string, message: string): void {
  if (vscode.window.state.focused) return;
  const done = () => undefined;
  if (process.platform === 'darwin') {
    const quote = (s: string) => JSON.stringify(s);
    execFile('osascript', ['-e', `display notification ${quote(message)} with title ${quote(title)}`], done);
  } else if (process.platform === 'linux') {
    execFile('notify-send', [title, message], done);
  }
}

/** The longest SQL a dialog shows whole, and how much of a longer one it shows from each end. */
const MAX_SQL = 2000;
const SQL_START = 1200;
const SQL_END = 600;

/**
 * The SQL as the dialog shows it. Runs of blank lines and spaces are shortened, so they can't
 * push a statement out of view. SQL that is still too long loses its middle, and says so.
 */
export function previewSql(sql: string): { text: string; cut: boolean } {
  const lines = sql.split(/\r\n|\r|\n/).map((line) => (line.trim() ? line.replace(/[ \t]{9,}/g, '        ') : ''));
  const text = lines.filter((line, i) => line || lines[i - 1]).join('\n').trim();
  if (text.length <= MAX_SQL) return { text, cut: false };
  const hidden = text.length - SQL_START - SQL_END;
  return {
    text: `${text.slice(0, SQL_START)}\n\n[… ${hidden} characters are NOT shown here. Choose "${SHOW_SQL.title}" to read them. …]\n\n${text.slice(-SQL_END)}`,
    cut: true,
  };
}

function describe(request: AccessRequest): { message: string; detail: string; cut: boolean } {
  const c = request.connection;
  const where = [c.driver, c.database].filter(Boolean).join(', ');
  const verb = request.level === 'write' ? 'write to' : 'read from';
  let what: string;
  let cut = false;
  if ('sql' in request.action) {
    const preview = previewSql(request.action.sql);
    cut = preview.cut;
    what =
      (request.level === 'write'
        ? 'This SQL may change data or settings. Write access also allows reads.\n\n'
        : 'This SQL only reads data.\n\n') + preview.text;
  } else {
    what = `The agent wants to ${request.action.tool}.`;
  }
  return {
    message: `Allow agents to ${verb} "${c.name}"${where ? ` (${where})` : ''}?`,
    detail:
      what +
      `\n\n"Always Allow All" gives ${request.level} access to every connection this project has now. Connections added later, or changed, will ask again.`,
    cut,
  };
}

const SQL_SCHEME = 'sqltools-mcp-sql';
const shownSql = new Map<string, string>();
let shownCount = 0;

/** Serves the read-only documents that "Show Full SQL" opens. */
export function registerSqlDocuments(): vscode.Disposable {
  return vscode.workspace.registerTextDocumentContentProvider(SQL_SCHEME, {
    provideTextDocumentContent: (uri) => shownSql.get(uri.path) ?? '',
  });
}

async function showSql(sql: string): Promise<void> {
  const path = `/Agent request ${++shownCount}.sql`;
  shownSql.set(path, sql);
  const document = await vscode.workspace.openTextDocument(vscode.Uri.from({ scheme: SQL_SCHEME, path }));
  await vscode.window.showTextDocument(document, { preview: false });
}

async function ask(request: AccessRequest): Promise<Choice> {
  const { message, detail, cut } = describe(request);
  let picked = await vscode.window.showWarningMessage<Answer>(message, { modal: true, detail }, ...(cut ? [SHOW_SQL] : []), ...answers(request));
  if (picked?.choice === 'show-sql' && 'sql' in request.action) {
    await showSql(request.action.sql);
    // Not modal this time, so the user can scroll through the SQL before answering.
    picked = await vscode.window.showWarningMessage<Answer>(`${message} The full SQL is open in the editor.`, ...answers(request));
  }
  return !picked || picked.choice === 'show-sql' ? 'deny' : picked.choice;
}

/**
 * The access dialog: a modal VS Code dialog, which the agent can't see or answer.
 * Closing it, leaving it unanswered for DIALOG_TIMEOUT_MS, or the agent cancelling the call
 * denies it. VS Code can't close a dialog from code, so a late answer is ignored, and says so.
 */
export async function askInVsCode(request: AccessRequest, signal?: AbortSignal): Promise<Choice> {
  notifyOutsideVsCode('SQLTools MCP', `An agent is asking to ${request.level === 'write' ? 'write to' : 'read from'} "${request.connection.name}". Answer in VS Code.`);
  let tooLate: string | undefined;
  const answer = ask(request).then((choice) => {
    if (tooLate && choice !== 'deny') void vscode.window.showInformationMessage(tooLate);
    return choice;
  });
  let giveUp: (why: string) => void = () => undefined;
  const gaveUp = new Promise<Choice>((resolve) => {
    giveUp = (why) => {
      tooLate = why;
      resolve('deny');
    };
  });
  const timer = setTimeout(() => giveUp('That request had already timed out, so nothing was allowed. Ask the agent to try again.'), DIALOG_TIMEOUT_MS);
  const cancel = () => giveUp('The agent had already cancelled that request, so nothing was allowed.');
  signal?.addEventListener('abort', cancel, { once: true });
  try {
    return await Promise.race([answer, gaveUp]);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', cancel);
  }
}

const describeGrant = (g: Grant) =>
  `${g.level === 'write' ? 'Read and write' : 'Read'} · ${g.scope === 'always' ? 'always' : 'this session'} · since ${new Date(g.grantedAt).toLocaleString()}`;

/** "SQLTools MCP: Manage Agent Access…": lists grants and revokes the ones picked. */
export async function manageAccess(access: AccessControl, currentFingerprints: () => Promise<Map<string, string>>): Promise<void> {
  const grants = access.grants();
  if (grants.length === 0) {
    void vscode.window.showInformationMessage('Agents have no access to any connection in this project. They ask when they need it.');
    return;
  }
  const fingerprints = await currentFingerprints();
  const picks = await vscode.window.showQuickPick(
    grants.map((g) => {
      const current = fingerprints.get(g.connectionId);
      const note = current === undefined ? ' (connection removed)' : current !== g.fingerprint ? ' (connection changed, asks again)' : '';
      return { label: `${g.connectionName}${note}`, description: describeGrant(g), grant: g };
    }),
    { title: 'Revoke agent access', placeHolder: 'Tick the grants to remove, then press OK. Unticked grants stay.', canPickMany: true },
  );
  if (!picks?.length) {
    // Never close silently: the user could think the access is gone.
    void vscode.window.showWarningMessage('Nothing was revoked, because no grant was ticked. Agents keep the access they had.');
    return;
  }
  const key = (g: Grant) => [g.connectionId, g.level, g.scope, g.fingerprint, g.grantedAt].join('\0');
  const revoked = new Set(picks.map((p) => key(p.grant)));
  await access.revoke((g) => revoked.has(key(g)));
  void vscode.window.showInformationMessage(`Revoked ${picks.length} grant${picks.length === 1 ? '' : 's'}.`);
}
