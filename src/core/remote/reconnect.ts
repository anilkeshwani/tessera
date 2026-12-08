import type { App } from '@/core/app';
import type { VaultFS } from '@/core/fs/VaultFS';

/** The registry id of a remote vault's file system, or null for any other kind. */
export function remoteVaultId(fs: VaultFS): string | null {
  const id = (fs as { vault?: { id?: unknown } }).vault?.id;
  return fs.kind === 'remote' && typeof id === 'string' && id ? id : null;
}

/**
 * Calls `cb` once, the first time the connection of `app`'s remote vault is seen up (at once if it
 * already is again). Returns a function that cancels it.
 */
export function whenRemoteConnects(app: App, cb: () => void): () => void {
  const id = remoteVaultId(app.vault.fs);
  const native = window.tesseraNative?.remote;
  if (!id || !native) return () => {};
  let done = false;
  const fire = (state: string) => {
    if (done || state !== 'connected') return;
    stop();
    cb();
  };
  const off = native.onStatus((vid, st) => vid === id && fire(st.state));
  const stop = () => {
    done = true;
    off();
  };
  void native.status(id).then((st) => fire(st.state), () => {});
  return stop;
}
