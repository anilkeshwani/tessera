import { createEffect, createRoot, createSignal, Show, type Accessor } from 'solid-js';
import type { RemoteVaultStatus, TesseraNative } from '@/platform/tesseraNative';
import type { VaultHost } from '@/platform/vaults';
import type { ModalHandle, UiApi } from '@/ui/api';
import { Button } from '@/ui/primitives/controls';
import type { RemoteLocationInfo } from './remoteFeature';
import './remote.css';

type Remote = NonNullable<TesseraNative['remote']>;

/** The start screen lists the vaults again when it hears this event. */
export const VAULTS_CHANGED = 'tessera:vaults-changed';

const WHY = 'It was deleted or moved, or it is on a disk that is not mounted.';

export const isMissing = (s: RemoteVaultStatus | null) => s?.error?.kind === 'vault-missing';

export interface MissingAtOpenOptions {
  ui: UiApi;
  host: VaultHost;
  remote: Remote;
  vaultId: string;
  /** False when this computer holds nothing of the vault, so there is nothing to open. */
  offlineCopy: boolean;
  /** Opens the vault again, after the user chose the offline copy. */
  reopen: () => void;
}

/**
 * Shown when a remote vault is opened and the server says its folder is not there. The offline copy
 * opens only from here, so a vault never looks present when it is not.
 */
export async function showMissingAtOpen(o: MissingAtOpenOptions): Promise<void> {
  const vault = (await o.host.list().catch(() => [])).find((v) => v.id === o.vaultId);
  const name = vault?.name ?? 'This vault';
  o.ui.modal({
    title: 'Folder not found',
    class: 'rv-modal',
    content: (close) => {
      const [busy, setBusy] = createSignal(false);
      const openCopy = async () => {
        setBusy(true);
        try {
          await o.remote.allowOfflineCopy(o.vaultId);
          close();
          o.reopen();
        } catch (err) {
          setBusy(false);
          o.ui.notice(`Could not open the offline copy: ${(err as Error).message}`, { kind: 'error' });
        }
      };
      const remove = async () => {
        if (o.offlineCopy) {
          const ok = await o.ui.confirm({
            title: `Remove "${name}" from the list?`,
            message: 'The offline copy on this computer is deleted, with any changes that were not saved to the server. Nothing changes on the server.',
            confirmLabel: 'Remove',
            danger: true,
          });
          if (!ok) return;
        }
        setBusy(true);
        try {
          await o.host.remove(o.vaultId, false);
          window.dispatchEvent(new Event(VAULTS_CHANGED));
          close();
        } catch (err) {
          setBusy(false);
          o.ui.notice(`Could not remove the vault: ${(err as Error).message}`, { kind: 'error' });
        }
      };
      return (
        <div class="dialog-body rv-body" data-testid="remote-missing-open">
          <p class="rv-text">
            The folder of "{name}" is not at <code>{vault?.location ?? 'its place on the server'}</code>. {WHY}
          </p>
          <Show when={o.offlineCopy} fallback={<p class="rv-hint">Nothing of this vault is stored on this computer.</p>}>
            <p class="rv-hint">This computer holds an offline copy: the notes you have opened and the changes that were not saved to the server yet. Removing the vault from the list deletes that copy.</p>
          </Show>
          <div class="dialog-actions">
            <Button onClick={close}>Cancel</Button>
            <Button variant="danger" disabled={busy()} onClick={() => void remove()} data-testid="remote-missing-remove">Remove from list</Button>
            <Show when={o.offlineCopy}>
              <Button variant="primary" disabled={busy()} onClick={() => void openCopy()} data-testid="remote-missing-open-copy">Open offline copy</Button>
            </Show>
          </div>
        </div>
      );
    },
  });
}

export interface MissingInVaultOptions {
  ui: UiApi;
  remote: Remote;
  vaultId: string;
  location: RemoteLocationInfo;
  status: Accessor<RemoteVaultStatus | null>;
  /** Leaves the vault for the start screen. */
  closeVault: () => void;
}

/**
 * Follows the status of the open vault. When its folder goes missing on the server a dialog says so at
 * once, one time per loss; when the folder is back the dialog closes and a notice says so. A vault the
 * user chose to open from its offline copy gets no dialog, because that choice answered it.
 */
export function watchMissingFolder(o: MissingInVaultOptions): () => void {
  let was = false;
  let asked = false;
  let modal: ModalHandle | null = null;
  // Keeping the copy open is the same choice the dialog at open offers, so no other window asks again.
  const keep = (close: () => void) => {
    close();
    void o.remote.allowOfflineCopy(o.vaultId).catch(() => {});
  };
  const show = () => {
    modal = o.ui.modal({
      title: 'Folder not found',
      class: 'rv-modal',
      content: (close) => (
        <div class="dialog-body rv-body" data-testid="remote-missing-open-vault">
          <p class="rv-text">
            The vault folder <code>{o.location.path}</code> is no longer on {o.location.host}. {WHY}
          </p>
          <p class="rv-hint">You can keep working on the copy on this computer. Notes you have not opened are not available, and your changes are saved to the server when the folder is back.</p>
          <div class="dialog-actions">
            <Button onClick={() => { close(); o.closeVault(); }} data-testid="remote-missing-close-vault">Close vault</Button>
            <Button onClick={() => void o.remote.reconnect(o.vaultId).catch(() => {})} data-testid="remote-missing-retry">Try again</Button>
            <Button variant="primary" onClick={() => keep(close)} data-testid="remote-missing-keep">Keep working offline</Button>
          </div>
        </div>
      ),
    });
  };
  return createRoot((dispose) => {
    createEffect(() => {
      const s = o.status();
      if (!s) return;
      const now = isMissing(s);
      if (now) {
        was = true;
        if (asked || s.offlineCopyChosen) return;
        asked = true;
        return show();
      }
      if (!was) return;
      was = false;
      asked = false;
      modal?.close();
      modal = null;
      o.ui.notice(`The vault folder on ${o.location.host} is available again.`);
    });
    return () => {
      modal?.close();
      dispose();
    };
  });
}
