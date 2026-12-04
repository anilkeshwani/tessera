import type { App } from '@/core/app';
import type { MenuItem, PaneDefinition, RibbonAction } from '../api';
import type { WorkspaceImpl } from '../workspace/workspace';

/** Reveal commands of the built-in views whose id is not `<pane>:open` or `<pane>:show`. */
const PANE_COMMANDS: Record<string, string> = {
  'file-explorer': 'file-explorer:open',
  search: 'global-search:open',
  bookmarks: 'bookmarks:show',
  tags: 'tags-view:open',
  git: 'git:open',
};

const ws = (app: App) => app.workspace as WorkspaceImpl;

/** The views of the ribbon: every pane on the left side, in pane order. */
export function ribbonViews(app: App): PaneDefinition[] {
  return ws(app).sidePanes('left');
}

/** Plugin actions, in their order. Built-in features put their actions in menus and the palette instead. */
export function ribbonActions(app: App): RibbonAction[] {
  return [...ws(app).ribbonList()].sort((a, b) => (a.order ?? 100) - (b.order ?? 100));
}

/** The command that reveals a view, if one is registered. */
export function viewCommand(app: App, paneId: string): string | undefined {
  for (const id of [PANE_COMMANDS[paneId], `${paneId}:open`, `${paneId}:show`]) if (id && app.commands.get(id)) return id;
  return undefined;
}

/** A tooltip: the title, then the first shortcut of `command` in parentheses when it has one. */
export function withShortcut(app: App, title: string, command: string | undefined): string {
  const key = command ? app.commands.keyLabel(command) : undefined;
  return key ? `${title} (${key})` : title;
}

/** The view shown in the open left sidebar, or null while it is collapsed. */
export function selectedView(app: App): string | null {
  const w = ws(app);
  return w.sidebars.left.open ? w.shownPane('left')?.id ?? null : null;
}

/** Clicking a view shows it; clicking the view already shown collapses the sidebar, as in VS Code. */
export function clickView(app: App, paneId: string): void {
  const w = ws(app);
  if (selectedView(app) === paneId) w.toggleSidebar('left', false);
  else w.revealPane(paneId);
}

/** The gear menu at the ribbon's foot. */
export function manageMenu(app: App): MenuItem[] {
  const run = (label: string, icon: string, id: string): MenuItem => ({ label, icon, hotkey: app.commands.keyLabel(id), onClick: () => app.commands.execute(id) });
  return [
    { label: 'Settings', icon: 'settings', hotkey: app.commands.keyLabel('app:open-settings'), onClick: () => app.ui.openSettings() },
    run('Keyboard shortcuts', 'keyboard', 'app:open-hotkeys'),
    { label: 'Themes', icon: 'sparkles', onClick: () => app.ui.openSettings('themes') },
    { type: 'separator' },
    run('Command palette', 'command', 'command-palette:open'),
    run('Manage workspace layouts', 'layout-list', 'app:manage-workspaces'),
    { type: 'separator' },
    run('Switch vault', 'library', 'app:switch-vault'),
  ];
}
