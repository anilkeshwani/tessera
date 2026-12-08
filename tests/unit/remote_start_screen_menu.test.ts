// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest';
import { createComponent } from 'solid-js';
import { render } from 'solid-js/web';
import type { VaultHost } from '@/platform/vaults';
import type { TesseraNative } from '@/platform/tesseraNative';
import type { UiImpl } from '@/ui/primitives/ui';
import { MENU_COMMANDS } from '@/platform/menuCommands';

const opened = vi.hoisted(() => ({ count: 0 }));
vi.mock('@/features/remote/openRemoteVault', () => ({
  canOpenRemoteVault: () => true,
  openRemoteVaultDialog: () => void opened.count++,
}));

const { StartScreen } = await import('@/ui/StartScreen');

afterEach(() => {
  delete (window as { tesseraNative?: TesseraNative }).tesseraNative;
  document.body.replaceChildren();
});

it('opens the remote vault dialog from the File menu while the start screen shows', () => {
  const subs = new Set<(id: string) => void>();
  (window as { tesseraNative?: unknown }).tesseraNative = {
    onCommand: (cb: (id: string) => void) => {
      subs.add(cb);
      return () => subs.delete(cb);
    },
  };
  const host = { list: async () => [], addRemote: async () => ({}) } as unknown as VaultHost;
  const ui = { hasModal: () => false, notice: () => {} } as unknown as UiImpl;
  const root = document.body.appendChild(document.createElement('div'));
  const dispose = render(() => createComponent(StartScreen, { host, ui, onOpen: () => {}, busy: null }), root);
  const send = (id: string) => [...subs].forEach((cb) => cb(id));
  send(MENU_COMMANDS.newNote);
  expect(opened.count).toBe(0);
  send(MENU_COMMANDS.openRemoteVault);
  expect(opened.count).toBe(1);
  dispose();
  expect(subs.size).toBe(0);
});
