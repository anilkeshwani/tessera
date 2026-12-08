import type { App } from '@/core/app';
import { pendingChanges } from '@/core/remote/pendingCount';
import type { TesseraNative } from '@/platform/tesseraNative';
import { createFocusRescan } from './focusRescan';
import { isMissing, watchMissingFolder } from './MissingFolderDialog';
import { createRemoteStatusStore } from './remoteStatusStore';
import { RemoteStatusItem } from './RemoteStatusItem';
import { RemoteStatusPanel } from './RemoteStatusPanel';

export interface RemoteLocationInfo {
  host: string;
  path: string;
}

/**
 * Status bar item, status panel and rescan on focus for the open remote vault. Loaded only for vaults whose
 * file system is `remote`; `vaultId` is its registry id and `location` its host and folder.
 */
export function setupRemoteVault(app: App, remote: NonNullable<TesseraNative['remote']>, vaultId: string, location: RemoteLocationInfo): () => void {
  const store = createRemoteStatusStore(remote, vaultId);
  // With the folder missing, coming back to the window looks for it again, which a rescan cannot do after a failed start.
  const onFocus = createFocusRescan({
    isConnected: () => store.status()?.state === 'connected' || isMissing(store.status()),
    rescan: () => (isMissing(store.status()) ? remote.reconnect(vaultId) : remote.rescan(vaultId)),
  });
  window.addEventListener('focus', onFocus);

  const showPanel = () =>
    app.ui.modal({
      title: 'Remote vault',
      class: 'rv-panel-modal',
      content: () => <RemoteStatusPanel location={location} store={store} notesPending={pendingChanges(app)} reconnect={() => remote.reconnect(vaultId)} rescan={() => remote.rescan(vaultId)} notify={(m) => app.ui.notice(m, { kind: 'error' })} />,
    });
  const offItem = app.workspace.registerStatusBarItem({ id: 'remote:status', order: 2, component: () => <RemoteStatusItem app={app} host={location.host} store={store} onOpen={showPanel} /> });

  const offMissing = watchMissingFolder({ ui: app.ui, remote, vaultId, location, status: store.status, closeVault: () => void app.commands.execute('app:switch-vault') });

  return () => {
    offMissing();
    window.removeEventListener('focus', onFocus);
    offItem();
    store.dispose();
  };
}
