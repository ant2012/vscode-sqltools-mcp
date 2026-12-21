import { execFile } from 'node:child_process';
import * as vscode from 'vscode';
import type { AccessControl, AccessRequest, Choice, Grant } from './access';

interface Answer extends vscode.MessageItem {
  choice: Choice;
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

function describe(request: AccessRequest): { message: string; detail: string } {
  const c = request.connection;
  const where = [c.driver, c.database].filter(Boolean).join(', ');
  const verb = request.level === 'write' ? 'write to' : 'read from';
  let what: string;
  if ('sql' in request.action) {
    const sql = request.action.sql.length > 2000 ? `${request.action.sql.slice(0, 2000)}…` : request.action.sql;
    what =
      (request.level === 'write'
        ? 'This SQL may change data or settings. Write access also allows reads.\n\n'
        : 'This SQL only reads data.\n\n') + sql;
  } else {
    what = `The agent wants to ${request.action.tool}.`;
  }
  return {
    message: `Allow agents to ${verb} "${c.name}"${where ? ` (${where})` : ''}?`,
    detail:
      what +
      `\n\n"Always Allow All" gives ${request.level} access to every connection this project has now. Connections added later, or changed, will ask again.`,
  };
}

/**
 * The access dialog: a modal VS Code dialog, which the agent can't see or answer.
 * Closing it, or leaving it unanswered for DIALOG_TIMEOUT_MS, denies the call.
 */
export async function askInVsCode(request: AccessRequest): Promise<Choice> {
  const { message, detail } = describe(request);
  notifyOutsideVsCode('SQLTools MCP', `An agent is asking to ${request.level === 'write' ? 'write to' : 'read from'} "${request.connection.name}". Answer in VS Code.`);
  let timedOut = false;
  const answer = vscode.window
    .showWarningMessage<Answer>(message, { modal: true, detail }, ...answers(request))
    .then((picked) => {
      if (timedOut && picked && picked.choice !== 'deny') {
        void vscode.window.showInformationMessage(
          'That request had already timed out, so nothing was allowed. Ask the agent to try again.',
        );
      }
      return picked?.choice ?? 'deny';
    });
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<Choice>((resolve) => {
    timer = setTimeout(() => {
      timedOut = true;
      resolve('deny');
    }, DIALOG_TIMEOUT_MS);
  });
  return Promise.race([answer, timeout]).finally(() => clearTimeout(timer));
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
    { title: 'Agent access: pick the grants to revoke', canPickMany: true },
  );
  if (!picks?.length) return;
  const key = (g: Grant) => [g.connectionId, g.level, g.scope, g.fingerprint, g.grantedAt].join('\0');
  const revoked = new Set(picks.map((p) => key(p.grant)));
  await access.revoke((g) => revoked.has(key(g)));
  void vscode.window.showInformationMessage(`Revoked ${picks.length} grant${picks.length === 1 ? '' : 's'}.`);
}
