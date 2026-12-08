import type { VaultHost, VaultInfo } from '@/platform/vaults';
import type { UiApi } from '@/ui/api';

/** True where the desktop app can open vaults on SSH hosts. */
export function canOpenRemoteVault(host: VaultHost): boolean {
  return !!host.addRemote && !!window.tesseraNative?.remote;
}

/** Loads the dialog on first use; `onOpen` receives the registered vault once the dialog has closed. */
export function openRemoteVaultDialog(ui: UiApi, host: VaultHost, onOpen: (vault: VaultInfo) => void): void {
  const bridge = window.tesseraNative?.remote;
  if (!bridge || !host.addRemote) {
    ui.notice('Remote vaults need the desktop app.', { kind: 'error' });
    return;
  }
  void import('./OpenRemoteDialog')
    .then((m) => m.showOpenRemoteDialog(ui, { host, bridge, onOpen }))
    .catch((err) => ui.notice(`Could not open the dialog: ${(err as Error).message}`, { kind: 'error' }));
}
