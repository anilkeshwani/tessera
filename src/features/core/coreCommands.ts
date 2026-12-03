import type { App, Feature } from '@/core/app';
import type { Command, Hotkey } from '@/core/commands';
import { wsOf } from '@/ui/shell/leafMenu';
import { copyText } from '@/ui/shell/leafMenu';
import { deletePaths, duplicate, newNote, pickFolderAndMove, renamePrompt, revealActiveInExplorer } from './fileActions';

const k = (key: string, ...modifiers: Hotkey['modifiers']): Hotkey => ({ modifiers, key });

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
      { id: 'app:new-note', name: 'Create new note', icon: 'square-pen', hotkeys: [k('n', 'Mod')], run: () => void newNote(app) },
      { id: 'app:new-note-tab', name: 'Create new note in new tab', icon: 'square-pen', run: () => void newNote(app, undefined, { target: 'tab' }) },
      { id: 'workspace:new-tab', name: 'New tab', icon: 'plus', hotkeys: [k('t', 'Mod')], run: () => void ws.newTab() },
      { id: 'workspace:close', name: 'Close current tab', icon: 'x', hotkeys: [k('w', 'Mod')], check: (c) => {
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
      { id: 'workspace:undo-close-pane', name: 'Reopen closed tab', icon: 'rotate-ccw', hotkeys: [k('t', 'Mod', 'Shift')], run: () => void ws.reopenClosed() },
      { id: 'workspace:next-tab', name: 'Go to next tab', hotkeys: [k('Tab', 'Ctrl'), k('Tab', 'Mod'), k('PageDown', 'Mod')], run: () => ws.cycleTab(1) },
      { id: 'workspace:previous-tab', name: 'Go to previous tab', hotkeys: [k('Tab', 'Ctrl', 'Shift'), k('Tab', 'Mod', 'Shift'), k('PageUp', 'Mod')], run: () => ws.cycleTab(-1) },
      ...[1, 2, 3, 4, 5, 6, 7, 8].map((n): Command => ({ id: `workspace:goto-tab-${n}`, name: `Go to tab #${n}`, hidden: true, hotkeys: [k(String(n), 'Mod')], run: () => ws.goToTab(n) })),
      { id: 'workspace:goto-last-tab', name: 'Go to last tab', hidden: true, hotkeys: [k('9', 'Mod')], run: () => ws.goToTab(9) },
      { id: 'app:go-back', name: 'Navigate back', icon: 'arrow-left', hotkeys: [k('ArrowLeft', 'Mod', 'Alt')], check: (c) => {
        const l = app.workspace.activeLeaf();
        if (!l?.canGoBack()) return false;
        if (!c) l.goBack();
        return true;
      } },
      { id: 'app:go-forward', name: 'Navigate forward', icon: 'arrow-right', hotkeys: [k('ArrowRight', 'Mod', 'Alt')], check: (c) => {
        const l = app.workspace.activeLeaf();
        if (!l?.canGoForward()) return false;
        if (!c) l.goForward();
        return true;
      } },
      { id: 'app:toggle-left-sidebar', name: 'Toggle left sidebar', icon: 'panel-left', hotkeys: [k('{', 'Mod', 'Shift')], run: () => app.workspace.toggleSidebar('left') },
      { id: 'app:toggle-right-sidebar', name: 'Toggle right sidebar', icon: 'panel-right', hotkeys: [k('}', 'Mod', 'Shift')], run: () => app.workspace.toggleSidebar('right') },
      { id: 'workspace:split-right', name: 'Split right', icon: 'columns-2', hotkeys: [k('\\', 'Mod')], run: () => void ws.splitActive('right') },
      { id: 'workspace:split-down', name: 'Split down', icon: 'rows-2', hotkeys: [k('|', 'Mod', 'Shift')], run: () => void ws.splitActive('bottom') },
      ...(['left', 'right', 'up', 'down'] as const).map((d): Command => ({
        id: `workspace:focus-${d}`,
        name: `Focus on tab group ${d === 'up' ? 'above' : d === 'down' ? 'below' : `to the ${d}`}`,
        hotkeys: [k(`Arrow${d[0].toUpperCase()}${d.slice(1)}`, 'Mod', 'Ctrl')],
        check: (c) => (c ? document.querySelectorAll('.ws-group').length > 1 : (focusNeighbor(app, d), true)),
      })),
      { id: 'app:open-settings', name: 'Open settings', icon: 'settings', hotkeys: [k(',', 'Mod')], run: () => app.ui.openSettings() },
      { id: 'theme:toggle', name: 'Toggle light and dark theme', icon: 'sun-moon', run: () => {
        const dark = document.documentElement.classList.contains('theme-dark');
        app.settings.set('appearance', 'theme', dark ? 'light' : 'dark');
      } },
      { id: 'theme:use-system', name: 'Use system theme', icon: 'monitor', run: () => app.settings.set('appearance', 'theme', 'system') },
      { id: 'app:delete-file', name: 'Delete current file', icon: 'trash-2', check: withFile((f) => void deletePaths(app, [f])) },
      { id: 'app:rename-file', name: 'Rename file', icon: 'pencil', hotkeys: [k('F2')], check: (c) => {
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
      { id: 'app:reveal-in-explorer', name: 'Reveal file in file explorer', icon: 'folder-tree', check: withFile(() => revealActiveInExplorer(app)) },
      { id: 'window:zoom-in', name: 'Zoom in', icon: 'zoom-in', hotkeys: [k('=', 'Mod'), k('+', 'Mod', 'Shift')], run: () => setZoom(zoom() + 0.1) },
      { id: 'window:zoom-out', name: 'Zoom out', icon: 'zoom-out', hotkeys: [k('-', 'Mod')], run: () => setZoom(zoom() - 0.1) },
      { id: 'window:reset-zoom', name: 'Reset zoom', hotkeys: [k('0', 'Mod')], run: () => setZoom(1) },
      { id: 'workspace:toggle-pin', name: 'Toggle pin', icon: 'pin', check: (c) => {
        const l = app.workspace.activeLeaf();
        if (!l) return false;
        if (!c) l.setPinned(!l.pinned());
        return true;
      } },
      { id: 'app:switch-vault', name: 'Switch vault', icon: 'vault', check: (c) => {
        if (!ws.onSwitchVault) return false;
        if (!c) ws.onSwitchVault();
        return true;
      } },
    ];
    const offs = cmds.map((c) => app.commands.register(c));
    offs.push(
      app.workspace.registerRibbonAction({ id: 'new-note', title: 'Create new note', icon: 'square-pen', order: 5, onClick: () => void newNote(app) }),
    );
    return () => offs.forEach((o) => o());
  },
};
