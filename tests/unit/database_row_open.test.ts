// @vitest-environment happy-dom
import { describe, expect, test, vi } from 'vitest';
import type { App } from '@/core/app';
import { CommandRegistry } from '@/core/commands';
import { openRow, rowHotkeys, rowOpenMenu, rowOpenTarget } from '@/features/bases/rowOpen';
import { WorkspaceImpl } from '@/ui/workspace/workspace';

const mods = (m: Partial<{ metaKey: boolean; ctrlKey: boolean; altKey: boolean }> = {}) => ({ metaKey: false, ctrlKey: false, altKey: false, ...m });

describe('row open targets', () => {
  test('a plain click peeks; Cmd or Ctrl opens a tab; with Alt, to the right', () => {
    expect(rowOpenTarget(mods())).toBe('peek');
    expect(rowOpenTarget(mods({ altKey: true }))).toBe('peek');
    expect(rowOpenTarget(mods({ metaKey: true }))).toBe('tab');
    expect(rowOpenTarget(mods({ ctrlKey: true }))).toBe('tab');
    expect(rowOpenTarget(mods({ metaKey: true, altKey: true }))).toBe('split-right');
  });

  test('openRow peeks in place or hands the target to the workspace', () => {
    const openFile = vi.fn();
    const app = { workspace: { openFile } } as unknown as App;
    const peek = vi.fn();
    openRow(app, 'a.md', 'peek', peek);
    expect(peek).toHaveBeenCalledWith('a.md');
    expect(openFile).not.toHaveBeenCalled();
    openRow(app, 'a.md', 'split-right', peek);
    expect(openFile).toHaveBeenCalledWith('a.md', { target: 'split-right' });
  });

  test('the context menu lists every open action with the explorer shortcuts', () => {
    const openFile = vi.fn();
    const app = { workspace: { openFile }, commands: new CommandRegistry({ os: 'mac' }), platform: { isMac: false } } as unknown as App;
    const peek = vi.fn();
    const items = rowOpenMenu(app, 'a.md', peek) as { label: string; hotkey?: string; onClick: () => void }[];
    expect(items.map((i) => i.label)).toEqual(['Open in side peek', 'Open as page', 'Open in new tab', 'Open to the right']);
    expect(items.map((i) => i.hotkey)).toEqual(['⇧↩', undefined, '⌘↩', '⌥⌘↩']);
    items[0].onClick();
    expect(peek).toHaveBeenCalledWith('a.md');
    items[1].onClick();
    expect(openFile).toHaveBeenLastCalledWith('a.md');
    items[2].onClick();
    expect(openFile).toHaveBeenLastCalledWith('a.md', { target: 'tab' });
    expect(rowHotkeys({ commands: new CommandRegistry({ os: 'windows' }) } as App).tab).toBe('Ctrl+Enter');
  });
});

describe('peeked note and the sidebars', () => {
  function setup() {
    const ws = new WorkspaceImpl(() => false);
    ws.app = { workspace: ws, vault: { exists: () => true, get: () => undefined }, settings: { store: { files: {} } } } as unknown as App;
    return ws;
  }

  test('contextFile follows the focused tab peek and falls back to its file', async () => {
    const ws = setup();
    const leaf = await ws.openFile('Tracker.base');
    expect(ws.contextFile()).toBe('Tracker.base');
    leaf.setPeekFile('Rooftop garden.md');
    expect(ws.contextFile()).toBe('Rooftop garden.md');
    expect(ws.activeFile()).toBe('Tracker.base');
    leaf.setPeekFile(null);
    expect(ws.contextFile()).toBe('Tracker.base');
  });

  test('navigating the tab to another file drops its peek; Back does too', async () => {
    const ws = setup();
    const leaf = await ws.openFile('Tracker.base');
    leaf.setPeekFile('Rooftop garden.md');
    leaf.patchState({ view: 'Board' });
    expect(leaf.peekFile()).toBe('Rooftop garden.md');
    leaf.setViewState({ type: 'markdown', file: 'Other.md' });
    expect(leaf.peekFile()).toBeNull();
    expect(ws.contextFile()).toBe('Other.md');
    leaf.setPeekFile('Mural.md');
    leaf.goBack();
    expect(leaf.peekFile()).toBeNull();
  });

  test('another focused tab is described by its own file', async () => {
    const ws = setup();
    const base = await ws.openFile('Tracker.base');
    base.setPeekFile('Rooftop garden.md');
    await ws.openFile('Other.md', { target: 'tab' });
    expect(ws.contextFile()).toBe('Other.md');
    ws.setActiveLeaf(base);
    expect(ws.contextFile()).toBe('Rooftop garden.md');
  });
});
