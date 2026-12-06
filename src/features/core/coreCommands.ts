import type { App, Feature } from '@/core/app';
import type { Command } from '@/core/commands';
import { groups } from '@/ui/workspace/layout';
import { wsOf } from '@/ui/shell/leafMenu';
import { copyText } from '@/ui/shell/leafMenu';
import { deletePaths, duplicate, newNote, pickFolderAndMove, renamePrompt, revealActiveInExplorer, revealInOs } from './fileActions';

/** Focuses the tab group nearest to the active one in a direction, by screen geometry. */
function focusNeighbor(app: App, dir: 'left' | 'right' | 'up' | 'down'): boolean {
  const ws = wsOf(app);
  const cur = document.querySelector<HTMLElement>(`.ws-group[data-group="${ws.activeGroup()}"]`);
  if (!cur) return false;
  const a = cur.getBoundingClientRect();
  let best: { id: string; d: number } | null = null;
  for (const el of document.querySelectorAll<HTMLElement>('.ws-group')) {
    if (el === cur) continue;
    const b = el.getBoundingClientRect();
    const ok = dir === 'left' ? b.right <= a.left + 2 : dir === 'right' ? b.left >= a.right - 2 : dir === 'up' ? b.bottom <= a.top + 2 : b.top >= a.bottom - 2;
    if (!ok) continue;
    const d = Math.hypot(b.left + b.width / 2 - (a.left + a.width / 2), b.top + b.height / 2 - (a.top + a.height / 2));
    if (!best || d < best.d) best = { id: el.dataset.group!, d };
  }
  if (!best) return false;
  ws.setActiveGroup(best.id);
  return true;
}

/** Gives keyboard focus to the active tab of a group: its editor when it has one. */
function focusGroup(app: App, id: string): void {
  const ws = wsOf(app);
  ws.setActiveGroup(id);
  const leaf = app.workspace.activeLeaf();
  if (leaf) ws.setActiveLeaf(leaf);
  requestAnimationFrame(() => {
    const ed = app.workspace.activeEditor();
    if (ed) ed.cm.focus();
    else document.querySelector<HTMLElement>(`.ws-group[data-group="${id}"] .ws-leaf-content`)?.focus();
  });
}

/** Zen mode hides the chrome and both sidebars; leaving it restores the sidebars that were open. */
function toggleZen(app: App): void {
  const body = document.body;
  const on = !body.classList.contains('is-zen');
  const prev = app.settings.data<{ left: boolean; right: boolean } | null>('zen-sidebars', null);
  if (on) {
    app.settings.setData('zen-sidebars', { left: app.workspace.sidebarOpen('left'), right: app.workspace.sidebarOpen('right') });
    app.workspace.toggleSidebar('left', false);
    app.workspace.toggleSidebar('right', false);
  } else if (prev) {
    app.workspace.toggleSidebar('left', prev.left);
    app.workspace.toggleSidebar('right', prev.right);
  }
  body.classList.toggle('is-zen', on);
}

export const coreCommandsFeature: Feature = {
  id: 'core-commands',
  name: 'Core commands',
  description: 'Tabs, splits, navigation and file commands.',
  core: true,
  setup(app) {
    const ws = wsOf(app);
    const file = () => app.workspace.activeFile();
    const withFile = (fn: (path: string) => void) => (checking: boolean) => {
      const f = file();
      if (!f) return false;
      if (!checking) fn(f);
      return true;
    };
    const setZoom = (z: number) => app.settings.setData('zoom', Math.round(Math.max(0.5, Math.min(2, z)) * 100) / 100);
    const zoom = () => Number(app.settings.data('zoom', 1)) || 1;

    const cmds: Command[] = [
      { id: 'app:new-note', name: 'Create new note', icon: 'square-pen', run: () => void newNote(app) },
      { id: 'app:new-note-tab', name: 'Create new note in new tab', icon: 'square-pen', run: () => void newNote(app, undefined, { target: 'tab' }) },
      { id: 'workspace:new-tab', name: 'New tab', icon: 'plus', run: () => void ws.newTab() },
      { id: 'workspace:close', name: 'Close current tab', icon: 'x', check: (c) => {
        const l = app.workspace.activeLeaf();
        if (!l) return false;
        if (!c) app.workspace.closeLeaf(l);
        return true;
      } },
      { id: 'workspace:close-others', name: 'Close all other tabs', check: (c) => {
        const l = app.workspace.activeLeaf();
        if (!l) return false;
        if (!c) ws.closeOthers(l);
        return true;
      } },
      { id: 'workspace:close-all', name: 'Close all tabs', icon: 'x', run: () => {
        for (const l of [...app.workspace.leaves()]) if (!l.pinned()) app.workspace.closeLeaf(l);
      } },
      { id: 'workspace:close-group', name: 'Close tab group', check: (c) => {
        const gs = groups(ws.layout.root);
        if (gs.length < 2) return false;
        if (!c) for (const l of [...ws.groupLeaves(ws.activeGroup())]) app.workspace.closeLeaf(l);
        return true;
      } },
      ...[1, 2, 3].map((n): Command => ({
        id: `workspace:focus-group-${n}`,
        name: `Focus tab group ${n}`,
        hidden: true,
        check: (c) => {
          const gs = groups(ws.layout.root);
          // As in VS Code, the key for the group after the last one opens a new split to the right.
          if (n > gs.length + 1) return false;
          if (c) return true;
          if (n === gs.length + 1) ws.splitActive('right');
          else focusGroup(app, gs[n - 1].id);
          return true;
        },
      })),
      ...([['next', 1], ['previous', -1]] as const).map(([dir, delta]): Command => ({
        id: `workspace:move-tab-${dir}-group`,
        name: `Move tab into ${dir} group`,
        icon: delta > 0 ? 'arrow-right-to-line' : 'arrow-left-to-line',
        check: (c) => {
          const l = app.workspace.activeLeaf();
          if (!l) return false;
          if (c) return true;
          const gs = groups(ws.layout.root);
          const i = gs.findIndex((g) => g.id === ws.activeGroup());
          const target = gs[i + delta];
          if (target) ws.moveLeaf(l.id, target.id);
          else if (gs[i].tabs.length > 1) ws.splitLeaf(l.id, gs[i].id, delta > 0 ? 'right' : 'left');
          return true;
        },
      })),
      { id: 'workspace:undo-close-pane', name: 'Reopen closed tab', icon: 'rotate-ccw', run: () => void ws.reopenClosed() },
      { id: 'workspace:next-tab', name: 'Go to next tab', run: () => ws.cycleTab(1) },
      { id: 'workspace:previous-tab', name: 'Go to previous tab', run: () => ws.cycleTab(-1) },
      ...[1, 2, 3, 4, 5, 6, 7, 8].map((n): Command => ({ id: `workspace:goto-tab-${n}`, name: `Go to tab #${n}`, hidden: true, run: () => ws.goToTab(n) })),
      { id: 'workspace:goto-last-tab', name: 'Go to last tab', hidden: true, run: () => ws.goToTab(9) },
      { id: 'app:go-back', name: 'Navigate back', icon: 'arrow-left', check: (c) => {
        const l = app.workspace.activeLeaf();
        if (!l?.canGoBack()) return false;
        if (!c) l.goBack();
        return true;
      } },
      { id: 'app:go-forward', name: 'Navigate forward', icon: 'arrow-right', check: (c) => {
        const l = app.workspace.activeLeaf();
        if (!l?.canGoForward()) return false;
        if (!c) l.goForward();
        return true;
      } },
      { id: 'app:toggle-left-sidebar', name: 'Toggle left sidebar', icon: 'panel-left', run: () => app.workspace.toggleSidebar('left') },
      { id: 'app:toggle-right-sidebar', name: 'Toggle right sidebar', icon: 'panel-right', run: () => app.workspace.toggleSidebar('right') },
      { id: 'app:toggle-ribbon', name: 'Toggle ribbon', icon: 'panel-left', run: () => app.settings.set('appearance', 'showRibbon', !app.settings.store.appearance.showRibbon) },
      { id: 'workspace:split-right', name: 'Split right', icon: 'columns-2', run: () => void ws.splitActive('right') },
      { id: 'workspace:split-down', name: 'Split down', icon: 'rows-2', run: () => void ws.splitActive('bottom') },
      ...(['left', 'right', 'up', 'down'] as const).map((d): Command => ({
        id: `workspace:focus-${d}`,
        name: `Focus on tab group ${d === 'up' ? 'above' : d === 'down' ? 'below' : `to the ${d}`}`,
        check: (c) => (c ? document.querySelectorAll('.ws-group').length > 1 : (focusNeighbor(app, d), true)),
      })),
      { id: 'app:open-settings', name: 'Open settings', icon: 'settings', run: () => app.ui.openSettings() },
      { id: 'theme:toggle', name: 'Toggle light and dark theme', icon: 'sun-moon', run: () => {
        const dark = document.documentElement.classList.contains('theme-dark');
        app.settings.set('appearance', 'theme', dark ? 'light' : 'dark');
      } },
      { id: 'theme:use-system', name: 'Use system theme', icon: 'monitor', run: () => app.settings.set('appearance', 'theme', 'system') },
      { id: 'app:delete-file', name: 'Delete current file', icon: 'trash-2', check: withFile((f) => void deletePaths(app, [f])) },
      { id: 'app:rename-file', name: 'Rename file', icon: 'pencil', check: (c) => {
        // The explorer renames its focused row inline; let F2 reach it.
        if ((document.activeElement as HTMLElement | null)?.closest('.fx')) return false;
        return withFile((f) => void renamePrompt(app, f))(c);
      } },
      { id: 'app:move-file', name: 'Move current file to another folder', icon: 'folder-input', check: withFile((f) => pickFolderAndMove(app, [f])) },
      { id: 'app:duplicate-file', name: 'Duplicate current file', icon: 'copy', check: withFile(async (f) => {
        const e = await duplicate(app, f);
        if (e) await app.workspace.openFile(e.path, { target: 'tab' });
      }) },
      { id: 'app:copy-path', name: 'Copy file path', icon: 'clipboard', check: withFile((f) => void copyText(app, f, 'Path copied')) },
      // Same as file-explorer:reveal-active-file; kept hidden so saved palette pins and Obsidian imports still resolve.
      { id: 'app:reveal-in-explorer', name: 'Reveal file in file explorer', icon: 'files', hidden: true, check: withFile(() => revealActiveInExplorer(app)) },
      { id: 'app:reveal-in-finder', name: app.platform.isMac ? 'Reveal file in Finder' : 'Show file in the system file manager', icon: 'folder-open', check: (c) => {
        const f = file();
        const reveal = f ? revealInOs(app, f) : null;
        if (!reveal) return false;
        if (!c) reveal();
        return true;
      } },
      { id: 'app:toggle-zen-mode', name: 'Toggle zen mode', icon: 'maximize', run: () => toggleZen(app) },
      { id: 'window:zoom-in', name: 'Zoom in', icon: 'zoom-in', run: () => setZoom(zoom() + 0.1) },
      { id: 'window:zoom-out', name: 'Zoom out', icon: 'zoom-out', run: () => setZoom(zoom() - 0.1) },
      { id: 'window:reset-zoom', name: 'Reset zoom', run: () => setZoom(1) },
      { id: 'workspace:toggle-pin', name: 'Toggle pin', icon: 'pin', check: (c) => {
        const l = app.workspace.activeLeaf();
        if (!l) return false;
        if (!c) l.setPinned(!l.pinned());
        return true;
      } },
      // The native menu and the ribbon's gear menu offer layouts while the Workspaces feature is off, so this explains how to turn it on.
      { id: 'app:manage-workspaces', name: 'Manage workspace layouts', icon: 'layout-list', hidden: true, run: () => {
        if (app.commands.execute('workspaces:manage')) return;
        app.ui.notice('Workspace layouts are off. Turn on Workspaces under Feature toggles.');
        app.ui.openSettings('features');
      } },
      { id: 'app:switch-vault', name: 'Switch vault', icon: 'vault', check: (c) => {
        if (!ws.onSwitchVault) return false;
        if (!c) ws.onSwitchVault();
        return true;
      } },
    ];
    const offs = cmds.map((c) => app.commands.register(c));
    return () => offs.forEach((o) => o());
  },
};
