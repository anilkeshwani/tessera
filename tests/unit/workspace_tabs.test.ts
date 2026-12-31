// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { App } from '@/core/app';
import { MemoryFS } from '@/core/fs/memory';
import { SettingsStore } from '@/core/settings';
import { Vault } from '@/core/vault';
import { clampSidebarWidth } from '@/ui/workspace/layout';
import { WorkspaceImpl } from '@/ui/workspace/workspace';

const cleanup: (() => void)[] = [];
afterEach(() => {
  for (const fn of cleanup.splice(0).reverse()) fn();
});

async function setup() {
  const fs = new MemoryFS('v', { 'A.md': '', 'B.md': '', 'C.md': '', 'D.md': '' });
  const vault = new Vault(fs);
  await vault.load();
  const workspace = new WorkspaceImpl(() => false);
  workspace.app = { fs, vault, workspace, settings: new SettingsStore(fs), metadata: { on: () => () => {} } } as unknown as App;
  cleanup.push(() => workspace.dispose());
  cleanup.push(workspace.registerView({ type: 'keeps', icon: 'file', keepsTab: true, component: () => null }));
  const open = (path: string) => workspace.openFile(path, { target: 'tab' });
  return { workspace, open };
}

describe('closing several tabs', () => {
  it('closes all other tabs', async () => {
    const { workspace, open } = await setup();
    await open('A.md');
    const b = await open('B.md');
    await open('C.md');
    await open('D.md');
    workspace.closeOthers(b);
    expect(workspace.leaves()).toEqual([b]);
  });

  it('closes all tabs to the right', async () => {
    const { workspace, open } = await setup();
    const a = await open('A.md');
    await open('B.md');
    await open('C.md');
    await open('D.md');
    workspace.closeToRight(a);
    expect(workspace.leaves().map((l) => l.viewState().file)).toEqual(['A.md']);
  });
});

describe('the note the panes describe', () => {
  it('stays the one focused last while a tab that keeps itself is in front', async () => {
    const { workspace, open } = await setup();
    const a = await open('A.md');
    await open('B.md');
    workspace.setActiveLeaf(a);
    const kept = workspace.openView('keeps', { target: 'tab' });
    workspace.setActiveLeaf(kept);
    expect([workspace.noteLeaf(), workspace.contextFile(), workspace.activeFile()]).toEqual([a, 'A.md', null]);
    a.close();
    expect(workspace.contextFile()).toBe('B.md');
  });

  it('is none for any other tab without a file', async () => {
    const { workspace, open } = await setup();
    await open('A.md');
    workspace.setActiveLeaf(workspace.newTab());
    expect(workspace.contextFile()).toBeNull();
  });
});

describe('a view that asks before it closes', () => {
  it('is asked once however often the tab is told to close', async () => {
    const { workspace } = await setup();
    let answer = (_: boolean) => {};
    const canClose = vi.fn(() => new Promise<boolean>((resolve) => (answer = resolve)));
    cleanup.push(workspace.registerView({ type: 'asks', icon: 'file', canClose, component: () => null }));
    const leaf = workspace.openView('asks', { target: 'tab' });
    for (let i = 0; i < 3; i++) leaf.close();
    expect(canClose).toHaveBeenCalledOnce();
    answer(false);
    await vi.waitFor(() => {
      leaf.close();
      expect(canClose).toHaveBeenCalledTimes(2);
    });
    expect(workspace.leaves()).toContain(leaf);
    answer(true);
    await vi.waitFor(() => expect(workspace.leaves()).not.toContain(leaf));
  });
});

describe('a note opened from a tab that keeps itself', () => {
  it('leaves no way back to the empty tab it filled', async () => {
    const { workspace } = await setup();
    const kept = workspace.openView('keeps', { target: 'tab' });
    const empty = workspace.newTab();
    workspace.setActiveLeaf(kept);
    const note = await workspace.openFile('A.md');
    expect([note, note.viewState().file, note.canGoBack()]).toEqual([empty, 'A.md', false]);
  });
});

describe('sidebar width', () => {
  it('yields to a narrow window, also for a saved layout, and comes back with the room', async () => {
    const { workspace } = await setup();
    workspace.setWindowWidth(2000);
    for (const side of ['left', 'right'] as const) {
      workspace.toggleSidebar(side, true);
      workspace.setSidebarWidth(side, 600);
    }
    expect([workspace.sidebarWidth('left'), workspace.sidebarWidth('right')]).toEqual([600, 600]);
    workspace.setWindowWidth(1200);
    expect([workspace.sidebarWidth('left'), workspace.sidebarWidth('right')]).toEqual([600, 240]);
    workspace.setWindowWidth(2000);
    expect(workspace.sidebarWidth('right')).toBe(600);
  });

  it('leaves the main area its minimum', () => {
    expect(clampSidebarWidth(900, 2000, 48)).toBe(640);
    expect(clampSidebarWidth(640, 1100, 320)).toBe(420);
    expect(clampSidebarWidth(100, 1100, 320)).toBe(180);
    expect(clampSidebarWidth(500, 600, 320)).toBe(180);
  });
});
