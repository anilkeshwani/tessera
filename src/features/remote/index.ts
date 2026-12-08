import type { App, Feature } from '@/core/app';
import { getVaultHost } from '@/platform/host';
import { canOpenRemoteVault, openRemoteVaultDialog } from './openRemoteVault';

/** The vault registry record behind a remote file system (`RemoteFS` keeps it as `vault`). */
function remoteRecord(app: App): { id: string; remote: { host: string; path: string } } | null {
  const v = (app.fs as { vault?: { id?: unknown; remote?: { host?: unknown; path?: unknown } } }).vault;
  const r = v?.remote;
  return app.fs.kind === 'remote' && typeof v?.id === 'string' && typeof r?.host === 'string' && typeof r.path === 'string' ? { id: v.id, remote: { host: r.host, path: r.path } } : null;
}

/**
 * Desktop only. Registers "Open remote vault..." and, for a remote vault, loads the status item and the
 * rescan on focus after startup. The modules behind both stay out of the startup bundle.
 */
export const remoteFeature: Feature = {
  id: 'remote-vaults',
  name: 'Remote vaults',
  description: 'Open vaults on other machines over SSH.',
  core: true,
  setup(app) {
    const offs: (() => void)[] = [];
    const host = getVaultHost();
    if (canOpenRemoteVault(host)) {
      offs.push(
        app.commands.register({
          id: 'remote:open-vault',
          name: 'Open remote vault...',
          icon: 'globe',
          run: () => openRemoteVaultDialog(app.ui, host, (v) => void window.tesseraNative?.vaults.openInNewWindow(v.id)),
        }),
      );
    }
    const rec = remoteRecord(app);
    const native = window.tesseraNative?.remote;
    if (rec && native) {
      let disposed = false;
      let stop: (() => void) | undefined;
      void import('./remoteFeature')
        .then((m) => {
          if (!disposed) stop = m.setupRemoteVault(app, native, rec.id, rec.remote);
        })
        .catch((err) => console.error('remote vault status failed to load', err));
      offs.push(() => {
        disposed = true;
        stop?.();
      });
    }
    return () => offs.forEach((o) => o());
  },
};
