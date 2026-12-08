// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest';
import { createSignal, type JSX } from 'solid-js';
import { render } from 'solid-js/web';
import type { RemoteVaultStatus, TesseraNative } from '@/platform/tesseraNative';
import type { VaultHost, VaultInfo } from '@/platform/vaults';
import type { UiApi } from '@/ui/api';
import { showMissingAtOpen, VAULTS_CHANGED, watchMissingFolder } from '@/features/remote/MissingFolderDialog';
import { missingAtOpen } from '@/features/remote/missingAtOpen';
import { remoteErrorSentence } from '@/features/remote/errorText';
import { statusView } from '@/features/remote/statusModel';

type Remote = NonNullable<TesseraNative['remote']>;

afterEach(() => {
  document.body.replaceChildren();
  delete (window as { tesseraNative?: unknown }).tesseraNative;
});

/** A `UiApi` whose modals render into the page, with scripted answers to `confirm`. */
function fakeUi(confirmAnswer = true) {
  const notices: string[] = [];
  const confirms: { title: string; message?: string }[] = [];
  const ui = {
    notice: (m: string) => void notices.push(m),
    confirm: async (o: { title: string; message?: string }) => {
      confirms.push(o);
      return confirmAnswer;
    },
    modal: (o: { title?: string; content: (close: () => void) => JSX.Element }) => {
      const el = document.body.appendChild(document.createElement('div'));
      el.className = 'test-modal';
      el.dataset.title = o.title ?? '';
      let dispose = () => {};
      const close = () => {
        dispose();
        el.remove();
      };
      dispose = render(() => o.content(close), el);
      return { close };
    },
  } as unknown as UiApi;
  return { ui, notices, confirms };
}

const VAULT: VaultInfo = { id: 'v1', name: 'Roastery', location: 'box:/home/me/roastery', remote: true, lastOpened: 1 };
const fakeHost = () => ({ list: vi.fn(async () => [VAULT]), remove: vi.fn(async () => {}) }) as unknown as VaultHost & { remove: ReturnType<typeof vi.fn> };
const fakeRemote = () => ({ allowOfflineCopy: vi.fn(async () => {}), reconnect: vi.fn(async () => {}) }) as unknown as Remote & { allowOfflineCopy: ReturnType<typeof vi.fn>; reconnect: ReturnType<typeof vi.fn> };
const modal = () => document.querySelector<HTMLElement>('.test-modal');
const click = (testid: string) => document.querySelector<HTMLButtonElement>(`[data-testid="${testid}"]`)!.click();
const tick = () => new Promise((r) => setTimeout(r, 0));
const missing: RemoteVaultStatus = { state: 'failed', pending: 0, stderr: [], error: { kind: 'vault-missing', message: 'The folder /home/me/roastery does not exist on box.' } };
const connected: RemoteVaultStatus = { state: 'connected', pending: 0, stderr: [] };

it('names the vault and its place, and opens the offline copy only when the user chooses it', async () => {
  const { ui } = fakeUi();
  const host = fakeHost();
  const remote = fakeRemote();
  const reopen = vi.fn();
  await showMissingAtOpen({ ui, host, remote, vaultId: 'v1', offlineCopy: true, reopen });
  expect(modal()!.dataset.title).toBe('Folder not found');
  expect(modal()!.textContent).toContain('The folder of "Roastery" is not at box:/home/me/roastery.');
  expect(remote.allowOfflineCopy).not.toHaveBeenCalled();
  click('remote-missing-open-copy');
  await tick();
  expect(remote.allowOfflineCopy).toHaveBeenCalledWith('v1');
  expect(reopen).toHaveBeenCalledTimes(1);
  expect(modal()).toBeNull();
});

it('removes the vault after a warning about the offline copy, and tells the start screen', async () => {
  const { ui, confirms } = fakeUi();
  const host = fakeHost();
  const heard = vi.fn();
  window.addEventListener(VAULTS_CHANGED, heard);
  await showMissingAtOpen({ ui, host, remote: fakeRemote(), vaultId: 'v1', offlineCopy: true, reopen: () => {} });
  click('remote-missing-remove');
  await tick();
  await tick();
  expect(confirms[0].message).toContain('offline copy on this computer is deleted');
  expect(host.remove).toHaveBeenCalledWith('v1', false);
  expect(heard).toHaveBeenCalledTimes(1);
  expect(modal()).toBeNull();
  window.removeEventListener(VAULTS_CHANGED, heard);
});

it('keeps the vault when the removal is not confirmed', async () => {
  const { ui } = fakeUi(false);
  const host = fakeHost();
  await showMissingAtOpen({ ui, host, remote: fakeRemote(), vaultId: 'v1', offlineCopy: true, reopen: () => {} });
  click('remote-missing-remove');
  await tick();
  expect(host.remove).not.toHaveBeenCalled();
  expect(modal()).not.toBeNull();
});

it('offers only removal, without a second question, when this computer holds no copy', async () => {
  const { ui, confirms } = fakeUi();
  const host = fakeHost();
  (window as { tesseraNative?: unknown }).tesseraNative = { remote: fakeRemote() };
  missingAtOpen(ui, host, 'v1', 'Error invoking remote method: Error: {"kind":"vault-missing","message":"gone","stderr":"","offlineCopy":false}', () => {});
  await tick();
  expect(document.querySelector('[data-testid="remote-missing-open-copy"]')).toBeNull();
  expect(modal()!.textContent).toContain('Nothing of this vault is stored on this computer.');
  click('remote-missing-remove');
  await tick();
  expect(confirms).toEqual([]);
  expect(host.remove).toHaveBeenCalledWith('v1', false);
});

it('reads the offline copy flag from the rejection', async () => {
  const { ui } = fakeUi();
  (window as { tesseraNative?: unknown }).tesseraNative = { remote: fakeRemote() };
  missingAtOpen(ui, fakeHost(), 'v1', 'Error: {"kind":"vault-missing","message":"gone","stderr":"","offlineCopy":true}', () => {});
  await tick();
  expect(document.querySelector('[data-testid="remote-missing-open-copy"]')).not.toBeNull();
});

it('shows a dialog the moment the open vault loses its folder and closes it when the folder is back', async () => {
  const { ui, notices } = fakeUi();
  const remote = fakeRemote();
  const closeVault = vi.fn();
  const [status, setStatus] = createSignal<RemoteVaultStatus | null>(null);
  const stop = watchMissingFolder({ ui, remote, vaultId: 'v1', location: { host: 'box', path: '/home/me/roastery' }, status, closeVault });
  setStatus(connected);
  expect(modal()).toBeNull();
  setStatus(missing);
  expect(modal()!.textContent).toContain('The vault folder /home/me/roastery is no longer on box.');
  click('remote-missing-retry');
  expect(remote.reconnect).toHaveBeenCalledWith('v1');
  expect(modal()).not.toBeNull();
  setStatus(connected);
  expect(modal()).toBeNull();
  expect(notices).toEqual(['The vault folder on box is available again.']);

  setStatus(missing);
  click('remote-missing-close-vault');
  expect(closeVault).toHaveBeenCalledTimes(1);
  expect(modal()).toBeNull();
  stop();
});

it('asks even when the first status already says missing, once per loss, and records the choice to keep working', () => {
  const { ui } = fakeUi();
  const remote = fakeRemote();
  const [status, setStatus] = createSignal<RemoteVaultStatus | null>(missing);
  const stop = watchMissingFolder({ ui, remote, vaultId: 'v1', location: { host: 'box', path: '/p' }, status, closeVault: () => {} });
  expect(modal()).not.toBeNull();
  click('remote-missing-keep');
  expect(remote.allowOfflineCopy).toHaveBeenCalledWith('v1');
  expect(modal()).toBeNull();
  setStatus({ ...missing, pending: 2 });
  setStatus({ ...missing, offlineCopyChosen: true });
  expect(modal()).toBeNull();
  setStatus(connected);
  setStatus(missing);
  expect(modal()).not.toBeNull();
  stop();
});

it('shows no dialog for a vault that was opened from its offline copy', () => {
  const { ui, notices } = fakeUi();
  const chosen = { ...missing, offlineCopyChosen: true };
  const [status, setStatus] = createSignal<RemoteVaultStatus | null>(chosen);
  const stop = watchMissingFolder({ ui, remote: fakeRemote(), vaultId: 'v1', location: { host: 'box', path: '/p' }, status, closeVault: () => {} });
  expect(modal()).toBeNull();
  setStatus({ ...chosen, pending: 1 });
  expect(modal()).toBeNull();
  setStatus(connected);
  expect(notices).toEqual(['The vault folder on box is available again.']);
  stop();
});

it('labels the state and explains it', () => {
  expect(statusView('box', missing)).toMatchObject({ state: 'failed', stateLabel: 'Folder missing', summary: 'box: folder missing' });
  expect(statusView('box', { ...missing, error: { kind: 'auth', message: '' } }).stateLabel).toBe('Failed');
  expect(remoteErrorSentence({ kind: 'vault-missing', message: '' }, 'box')).toContain('The vault folder is not on box');
});
