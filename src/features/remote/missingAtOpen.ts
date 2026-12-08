import type { VaultHost } from '@/platform/vaults';
import type { UiApi } from '@/ui/api';
import { parseRemoteError } from './errorText';
import { showMissingAtOpen } from './MissingFolderDialog';

/** Handles a failed open whose rejection says the remote vault's folder is missing; `message` is that rejection's text. */
export function missingAtOpen(ui: UiApi, host: VaultHost, vaultId: string, message: string, reopen: () => void): void {
  const remote = window.tesseraNative?.remote;
  const info = parseRemoteError(new Error(message));
  if (!remote) return void ui.notice(`Could not open the vault: ${info.message}`, { kind: 'error' });
  const start = message.indexOf('{');
  let offlineCopy = false;
  try {
    offlineCopy = (JSON.parse(message.slice(start, message.lastIndexOf('}') + 1)) as { offlineCopy?: unknown }).offlineCopy === true;
  } catch {
    // Without the flag there is nothing to offer but removal.
  }
  void showMissingAtOpen({ ui, host, remote, vaultId, offlineCopy, reopen });
}
