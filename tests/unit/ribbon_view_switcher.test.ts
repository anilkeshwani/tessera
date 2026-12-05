// @vitest-environment happy-dom
import { describe, expect, test, vi } from 'vitest';
import type { App } from '@/core/app';
import { CommandRegistry } from '@/core/commands';
import { SettingsStore } from '@/core/settings';
import { MemoryFS } from '@/core/fs/memory';
import { tagsLazyFeature } from '@/features/lazyFeatures';
import type { PaneDefinition } from '@/ui/api';
import { clickView, manageMenu, ribbonActions, ribbonViews, selectedView, viewCommand, withShortcut } from '@/ui/shell/ribbonModel';
import { WorkspaceImpl, type SavedWorkspace } from '@/ui/workspace/workspace';

const pane = (id: string, side: 'left' | 'right', order: number, title = id): PaneDefinition => ({ id, title, icon: 'file', side, order, component: () => null as never });

function setup(mobile = false) {
  const ws = new WorkspaceImpl(() => mobile);
  const commands = new CommandRegistry({ os: 'mac' });
  const ui = { openSettings: vi.fn(), notice: vi.fn(), menu: vi.fn() };
  const app = { workspace: ws, commands, ui, settings: new SettingsStore(new MemoryFS('Views')), vault: { exists: () => true, get: () => undefined } } as unknown as App;
  ws.app = app;
  for (const p of [pane('file-explorer', 'left', 0, 'Files'), pane('search', 'left', 10, 'Search'), pane('bookmarks', 'left', 20), pane('tags', 'left', 30), pane('git', 'left', 40), pane('backlinks', 'right', 10)]) ws.registerPane(p);
  return { ws, app, commands, ui };
}

describe('ribbon views', () => {
  test('are the left panes in pane order, plugin panes included', () => {
    const { ws, app } = setup();
    ws.registerPane(pane('plugin:kanban', 'left', 100));
    expect(ribbonViews(app).map((p) => p.id)).toEqual(['file-explorer', 'search', 'bookmarks', 'tags', 'git', 'plugin:kanban']);
  });

  test('Tags is a left view: the startup stub registers it on the left', () => {
    const panes: PaneDefinition[] = [];
    const app = new Proxy({} as Record<string, unknown>, {
      get: (_t, k) => (k === 'workspace' ? { registerPane: (p: PaneDefinition) => (panes.push(p), () => {}) } : k === 'commands' ? { register: () => () => {} } : undefined),
    }) as unknown as App;
    const off = tagsLazyFeature.setup(app);
    expect(panes.find((p) => p.id === 'tags')).toMatchObject({ side: 'left', order: 30 });
    if (typeof off === 'function') off();
  });

  test('clicking switches the view; clicking the shown view collapses the sidebar; clicking again reopens it', () => {
    const { ws, app } = setup();
    // A fresh vault has no stored choice: the first view is the one shown.
    expect(selectedView(app)).toBe('file-explorer');
    clickView(app, 'search');
    expect(ws.sidebars.left).toMatchObject({ open: true, active: 'search' });
    expect(selectedView(app)).toBe('search');
    clickView(app, 'search');
    expect(ws.sidebars.left.open).toBe(false);
    expect(selectedView(app)).toBeNull();
    clickView(app, 'search');
    expect(ws.sidebars.left.open).toBe(true);
    clickView(app, 'tags');
    expect(selectedView(app)).toBe('tags');
  });

  test('a stale stored view falls back to the first one', () => {
    const { ws, app } = setup();
    ws.setSidebarPane('left', 'gone');
    expect(selectedView(app)).toBe('file-explorer');
    clickView(app, 'file-explorer');
    expect(ws.sidebars.left.open).toBe(false);
  });

  test.each([false, true])('a stale view follows the ribbon only on desktop (mobile: %s)', async (mobile) => {
    const { ws, app } = setup(mobile);
    app.settings.set('appearance', 'ribbonCustomization', { order: ['view:tags', 'view:search'], hidden: ['view:tags'], showSidebarToggle: false });
    ws.setSidebarPane('left', 'gone');
    expect(ws.shownPane('left')?.id).toBe(mobile ? 'file-explorer' : 'search');
    ws.setSidebarPane('left', 'tags');
    expect(ws.shownPane('left')?.id).toBe('tags');
    ws.setSidebarPane('left', 'gone');
    app.settings.set('appearance', 'ribbonCustomization', 'hidden', ribbonViews(app).map((p) => `view:${p.id}`));
    expect(ws.shownPane('left')?.id).toBe(mobile ? 'file-explorer' : 'tags');
    await app.settings.flush();
  });

  test('tooltips carry the reveal command shortcut when one is bound', () => {
    const { app, commands } = setup();
    commands.register({ id: 'global-search:open', name: 'Search', run: () => {} });
    commands.register({ id: 'bookmarks:show', name: 'Bookmarks', run: () => {} });
    commands.setDefaults([{ key: 'cmd+shift+f', command: 'global-search:open' }]);
    expect(viewCommand(app, 'search')).toBe('global-search:open');
    expect(viewCommand(app, 'bookmarks')).toBe('bookmarks:show');
    expect(viewCommand(app, 'tags')).toBeUndefined();
    expect(withShortcut(app, 'Search', 'global-search:open')).toMatch(/^Search \(.+F\)$/);
    expect(withShortcut(app, 'Bookmarks', 'bookmarks:show')).toBe('Bookmarks');
  });

  test('plugin actions are sorted and built-in features add none', () => {
    const { ws, app } = setup();
    ws.registerRibbonAction({ id: 'b', title: 'B', icon: 'star', order: 20, onClick: () => {} });
    ws.registerRibbonAction({ id: 'a', title: 'A', icon: 'star', order: 10, onClick: () => {} });
    expect(ribbonActions(app).map((a) => a.id)).toEqual(['a', 'b']);
  });

  test('the gear menu lists settings, shortcuts, themes, palette, layouts and switch vault', () => {
    const { app, ui } = setup();
    const items = manageMenu(app).filter((i): i is { label: string; onClick?: () => void } => i.type !== 'separator');
    expect(items.map((i) => i.label)).toEqual(['Settings', 'Keyboard shortcuts', 'Themes', 'Command palette', 'Manage workspace layouts', 'Switch vault']);
    items[2].onClick!();
    expect(ui.openSettings).toHaveBeenCalledWith('themes');
  });
});

describe('saved workspaces from 0.1.0', () => {
  // Pane sides were never saved, only each sidebar's open state, width and shown pane, so moving Tags
  // to the left needs no migration: a right sidebar that showed Tags falls back to its first pane.
  const OLD: SavedWorkspace = {
    version: 1,
    main: { type: 'group', id: 'g1', tabs: [], active: null } as never,
    leaves: {},
    activeGroup: 'g1',
    left: { open: true, width: 300, active: 'search' },
    right: { open: true, width: 280, active: 'tags' },
    recent: [],
  };

  test('a right sidebar that showed Tags shows its first pane; the left keeps its view', () => {
    const { ws, app } = setup();
    ws.apply(structuredClone(OLD));
    expect(ws.shownPane('right')?.id).toBe('backlinks');
    expect(ws.shownPane('left')?.id).toBe('search');
    expect(selectedView(app)).toBe('search');
    expect(ws.sidebars.left.width).toBe(300);
    clickView(app, 'tags');
    expect(ws.shownPane('left')?.id).toBe('tags');
    expect(ws.sidebars.left.open).toBe(true);
  });

  test('a saved file holds no pane sides to migrate', () => {
    const { ws } = setup();
    ws.apply(structuredClone(OLD));
    const saved = JSON.stringify(ws.serialize());
    expect(saved).not.toMatch(/"side"/);
  });
});
