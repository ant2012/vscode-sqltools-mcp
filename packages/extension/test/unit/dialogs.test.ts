import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AccessControl, AccessRequest, Grant } from '../../src/access';
import { DIALOG_TIMEOUT_MS, askInVsCode, manageAccess, previewSql, registerSqlDocuments } from '../../src/dialogs';
import * as vscode from './vscode-mock';

const request = (sql: string): AccessRequest => ({
  connection: { name: 'Dev', driver: 'X', database: 'shop' },
  level: 'write',
  action: { sql },
});

type Button = { title: string };
/** Picks the button with this title when the dialog shows. */
const pick = (title: string) => async (...args: unknown[]) => args.find((a) => (a as Button)?.title === title);
const titles = (call: unknown[]) => call.map((a) => (a as Button)?.title).filter(Boolean);

beforeEach(() => {
  vi.clearAllMocks();
  vscode.window.showWarningMessage.mockReset();
});
afterEach(() => vi.useRealTimers());

describe('previewSql', () => {
  it('shows SQL as it is, up to 2,000 characters', () => {
    expect(previewSql('SELECT 1\nFROM t')).toEqual({ text: 'SELECT 1\nFROM t', cut: false });
  });

  it('shortens blank lines and spaces that would push a statement out of view', () => {
    const { text, cut } = previewSql(`SELECT 1;${'\n'.repeat(5000)}DELETE FROM a;${' '.repeat(5000)}DELETE FROM b`);
    expect(cut).toBe(false);
    expect(text).toBe('SELECT 1;\n\nDELETE FROM a;        DELETE FROM b');
  });

  it('shows both ends of longer SQL and how much is missing', () => {
    const { text, cut } = previewSql(`SELECT 1; ${'x'.repeat(5000)}; DELETE FROM t`);
    expect(cut).toBe(true);
    expect(text).toMatch(/^SELECT 1;/);
    expect(text).toMatch(/3225 characters are NOT shown here/);
    expect(text).toMatch(/DELETE FROM t$/);
  });
});

describe('askInVsCode', () => {
  it('returns the choice, and Deny when the dialog is closed', async () => {
    vscode.window.showWarningMessage.mockImplementationOnce(pick('Allow for This Session')).mockResolvedValueOnce(undefined);
    expect(await askInVsCode(request('DELETE FROM t'))).toBe('session');
    expect(await askInVsCode(request('DELETE FROM t'))).toBe('deny');
    const [message, options, ...buttons] = vscode.window.showWarningMessage.mock.calls[0]!;
    expect(message).toBe('Allow agents to write to "Dev" (X, shop)?');
    expect(options).toMatchObject({ modal: true, detail: expect.stringContaining('DELETE FROM t') });
    expect(titles(buttons)).toEqual(['Allow', 'Allow for This Session', 'Always Allow "Dev"', 'Always Allow All', 'Deny']);
  });

  it('opens the full SQL when the dialog could not show it, then asks again', async () => {
    const documents = registerSqlDocuments();
    const sql = `SELECT '${'x'.repeat(5000)}'; DELETE FROM t`;
    vscode.window.showWarningMessage.mockImplementationOnce(pick('Show Full SQL')).mockImplementationOnce(pick('Allow'));
    expect(await askInVsCode(request(sql))).toBe('once');
    expect(vscode.window.showTextDocument).toHaveBeenCalledWith(sql, expect.anything());
    expect(titles(vscode.window.showWarningMessage.mock.calls[1]!)).not.toContain('Show Full SQL');
    documents.dispose();
  });

  it('denies after the timeout, and says so when the user answers later', async () => {
    vi.useFakeTimers();
    let answer: (b: unknown) => void = () => undefined;
    vscode.window.showWarningMessage.mockReturnValueOnce(new Promise((r) => (answer = r)));
    const choice = askInVsCode(request('DELETE FROM t'));
    await vi.advanceTimersByTimeAsync(DIALOG_TIMEOUT_MS);
    expect(await choice).toBe('deny');
    answer({ title: 'Allow', choice: 'once' });
    await vi.advanceTimersByTimeAsync(0);
    expect(vscode.window.showInformationMessage).toHaveBeenCalledWith(expect.stringMatching(/timed out/));
  });

  it('denies as soon as the agent cancels, and says so when the user answers later', async () => {
    let answer: (b: unknown) => void = () => undefined;
    vscode.window.showWarningMessage.mockReturnValueOnce(new Promise((r) => (answer = r)));
    const agent = new AbortController();
    const choice = askInVsCode(request('DELETE FROM t'), agent.signal);
    agent.abort();
    expect(await choice).toBe('deny');
    answer({ title: 'Always Allow All', choice: 'always-all' });
    await vi.waitFor(() => expect(vscode.window.showInformationMessage).toHaveBeenCalledWith(expect.stringMatching(/cancelled/)));
  });
});

describe('manageAccess', () => {
  it('revokes only the grants the user picks', async () => {
    const grant = (name: string): Grant => ({ connectionId: name, connectionName: name, level: 'read', fingerprint: 'f', scope: 'always', grantedAt: '2026-01-01T00:00:00Z' });
    const grants = [grant('a'), grant('b')];
    const revoke = vi.fn<AccessControl['revoke']>(async () => undefined);
    vscode.window.showQuickPick.mockImplementationOnce(async (items: unknown[]) => [items[1]]);
    await manageAccess({ grants: () => grants, revoke } as unknown as AccessControl, async () => new Map([['a', 'f'], ['b', 'changed']]));
    expect(grants.filter(revoke.mock.calls[0]![0]!)).toEqual([grants[1]]);
    expect(vscode.window.showQuickPick.mock.calls[0]![0].map((i: { label: string }) => i.label)).toEqual(['a', 'b (connection changed, asks again)']);
  });

  it.each([['OK with nothing ticked', []], ['Esc', undefined]])('says that nothing was revoked after %s', async (_name, picks) => {
    const grant: Grant = { connectionId: 'a', connectionName: 'a', level: 'write', fingerprint: 'f', scope: 'always', grantedAt: '2026-01-01T00:00:00Z' };
    const revoke = vi.fn<AccessControl['revoke']>(async () => undefined);
    vscode.window.showQuickPick.mockImplementationOnce(async () => picks);
    await manageAccess({ grants: () => [grant], revoke } as unknown as AccessControl, async () => new Map([['a', 'f']]));
    expect(revoke).not.toHaveBeenCalled();
    expect(vscode.window.showWarningMessage).toHaveBeenCalledWith(expect.stringContaining('Nothing was revoked'));
  });
});
