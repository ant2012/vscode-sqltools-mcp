/** Stands in for the `vscode` module in unit tests (vitest.config.mts): only what dialogs.ts uses. */
import { vi } from 'vitest';

export const window = {
  state: { focused: true },
  showWarningMessage: vi.fn(),
  showInformationMessage: vi.fn(),
  showQuickPick: vi.fn(),
  showTextDocument: vi.fn(),
};

interface Provider {
  provideTextDocumentContent(uri: { path: string }): string;
}
export const providers = new Map<string, Provider>();

export const workspace = {
  registerTextDocumentContentProvider: (scheme: string, provider: Provider) => {
    providers.set(scheme, provider);
    return { dispose: () => providers.delete(scheme) };
  },
  openTextDocument: vi.fn(async (uri: { scheme: string; path: string }) => providers.get(uri.scheme)!.provideTextDocumentContent(uri)),
};

export const Uri = { from: (parts: { scheme: string; path: string }) => parts };
