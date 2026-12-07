// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createComponent } from 'solid-js';
import { render } from 'solid-js/web';
import type { App } from '@/core/app';
import type { VaultHost } from '@/platform/vaults';
import type { UiImpl } from '@/ui/primitives/ui';
import { applyLayout, defaultLayout, mergeLayout } from '@/core/skin/layout';
import { installShellSkin } from '@/features/skin/shell';
import { decorateStartScreen, MAX_TILES, mosaicTiles, readVaultSummary, summarizeNotes } from '@/features/skin/shell/vaultMosaic';
import { StartScreen } from '@/ui/StartScreen';

const host = vi.hoisted(() => ({
  list: vi.fn(async () => [{ id: 'A', name: 'A', location: '', lastOpened: 0 }, { id: 'B', name: 'B', location: '', lastOpened: 0 }]),
  lastOpenedId: vi.fn(async () => 'A'),
}));
vi.mock('@/platform/host', () => ({ getVaultHost: () => host }));

const disposers: (() => void)[] = [];
const mosaic = () => applyLayout(mergeLayout({ startScreen: 'mosaic' }));
const seed = (id: string, count = 1) => localStorage.setItem(`tessera:vault-mosaic:${id}`, JSON.stringify(summarizeNotes(
  Array.from({ length: count }, (_, i) => ({ path: `Note ${i}.md`, mtime: Date.now() })),
)));
const mount = () => {
  const root = document.createElement('div');
  document.body.append(root);
  disposers.push(render(() => createComponent(StartScreen, { host: host as unknown as VaultHost, ui: {} as UiImpl, onOpen: () => {}, busy: null }), root));
  return root;
};

afterEach(() => {
  for (const dispose of disposers.splice(0).reverse()) dispose();
  applyLayout(defaultLayout());
  document.body.innerHTML = '';
  localStorage.clear();
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe('vault mosaic review regressions', () => {
  it('writes the open Electron vault after switching away from the startup vault', async () => {
    vi.useFakeTimers();
    seed('A', 2);
    const original = localStorage.getItem('tessera:vault-mosaic:A');
    const notes = [{ path: 'B.md', ext: 'md', stat: { mtime: Date.now() } }];
    const app = {
      fs: { kind: 'electron', vault: { id: 'B' } },
      vault: { files: () => notes, all: () => notes.values(), childrenOf: () => [], on: () => () => {} },
      settings: { data: () => ({}) },
    } as unknown as App;
    mosaic();
    disposers.push(installShellSkin(app));
    await vi.dynamicImportSettled();
    await vi.advanceTimersByTimeAsync(5000);
    expect(readVaultSummary('B')?.total).toBe(1);
    expect(localStorage.getItem('tessera:vault-mosaic:A')).toBe(original);
    expect(host.lastOpenedId).not.toHaveBeenCalled();
  });

  it('caps 300 nonempty folders at 240 tiles', () => {
    const summary = summarizeNotes(Array.from({ length: 300 }, (_, i) => ({ path: `Folder ${i}/Note.md`, mtime: 0 })));
    expect(mosaicTiles(summary)).toHaveLength(MAX_TILES);
    expect(mosaicTiles(summary, 17)).toHaveLength(17);
  });

  it('draws a single tile for a known empty vault', async () => {
    seed('B', 0);
    mosaic();
    const root = mount();
    await vi.dynamicImportSettled();
    const row = root.querySelector('[data-vault="B"]');
    expect(row?.querySelectorAll('.start-mosaic[data-empty] i')).toHaveLength(1);
    expect(row?.querySelector('.start-vault-count')?.textContent).toBe('Empty');
    expect(root.querySelector('[data-vault="A"] .start-vault-count')).toBeNull();
  });

  it('does not use startup history when the Electron vault has no ID', async () => {
    vi.useFakeTimers();
    seed('A', 2);
    const original = localStorage.getItem('tessera:vault-mosaic:A');
    const files = vi.fn(() => []);
    mosaic();
    disposers.push(installShellSkin({ fs: { kind: 'electron' }, vault: { files, all: () => [].values(), childrenOf: () => [], on: () => () => {} }, settings: { data: () => ({}) } } as unknown as App));
    await vi.dynamicImportSettled();
    await vi.advanceTimersByTimeAsync(5000);
    expect(files).not.toHaveBeenCalled();
    expect(host.lastOpenedId).not.toHaveBeenCalled();
    expect(localStorage.getItem('tessera:vault-mosaic:A')).toBe(original);
  });

  it('removes decorations and stops observing when disposed', async () => {
    seed('B');
    const panel = document.createElement('div');
    panel.innerHTML = '<div class="start-vault" data-vault="B"></div>';
    document.body.append(panel);
    const off = decorateStartScreen(panel);
    expect(panel.querySelector('.start-mosaic i')).not.toBeNull();
    off();
    expect(panel.querySelector('.start-mosaic')).toBeNull();
    expect(panel.querySelector('[data-notes]')).toBeNull();
    panel.insertAdjacentHTML('beforeend', '<div class="start-vault" data-vault="B"></div>');
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(panel.querySelector('.start-mosaic')).toBeNull();
  });

  it('ignores an import that resolves after the option turns off', async () => {
    seed('B');
    mosaic();
    const root = mount();
    applyLayout(defaultLayout());
    await vi.dynamicImportSettled();
    expect(root.querySelector('.start-vault')).not.toBeNull();
    expect(root.querySelector('.start-mosaic')).toBeNull();
  });

  it('tracks option changes and removes decorations on unmount', async () => {
    seed('B');
    const root = mount();
    await vi.dynamicImportSettled();
    mosaic();
    await vi.dynamicImportSettled();
    expect(root.querySelector('.start-mosaic i')).not.toBeNull();
    applyLayout(defaultLayout());
    expect(root.querySelector('.start-mosaic')).toBeNull();
    mosaic();
    await vi.dynamicImportSettled();
    const panel = root.querySelector('.start-panel')!;
    expect(panel.querySelector('.start-mosaic i')).not.toBeNull();
    disposers.pop()!();
    expect(panel.querySelector('.start-mosaic')).toBeNull();
  });

  it('ignores an import that resolves after unmount', async () => {
    seed('B');
    mosaic();
    const root = mount();
    const panel = root.querySelector('.start-panel')!;
    panel.insertAdjacentHTML('beforeend', '<div class="start-vault" data-vault="B"></div>');
    disposers.pop()!();
    await vi.dynamicImportSettled();
    expect(panel.querySelector('.start-mosaic')).toBeNull();
  });
});
