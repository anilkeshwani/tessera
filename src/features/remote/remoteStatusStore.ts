import { createSignal, type Accessor } from 'solid-js';
import type { RemoteVaultStatus, TesseraNative } from '@/platform/tesseraNative';

export interface RemoteStatusStore {
  status: Accessor<RemoteVaultStatus | null>;
  dispose(): void;
}

/**
 * Follows one remote vault's status. It subscribes first and then asks once, because the main process can
 * send the first status before this window listens; an event that arrives while that ask is in flight wins.
 */
export function createRemoteStatusStore(remote: NonNullable<TesseraNative['remote']>, vaultId: string): RemoteStatusStore {
  const [status, setStatus] = createSignal<RemoteVaultStatus | null>(null);
  let heard = false;
  const off = remote.onStatus((id, s) => {
    if (id !== vaultId) return;
    heard = true;
    setStatus(s);
  });
  void remote
    .status(vaultId)
    .then((s) => {
      if (!heard) setStatus(s);
    })
    .catch((err) => console.warn('remote status failed', err));
  return { status, dispose: off };
}
