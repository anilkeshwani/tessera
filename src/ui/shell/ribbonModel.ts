import type { App } from '@/core/app';
import type { RibbonCustomization } from '@/core/settings';
import type { MenuItem, PaneDefinition, RibbonAction } from '../api';
import type { WorkspaceImpl } from '../workspace/workspace';

// Saved ids keep their positions, including disabled plugins. Unseen items follow in default
// order (panes, graph and actions), so fresh vaults keep that order and new actions land at the end.
export function mergeRibbonOrder(defaults: readonly string[], saved: readonly string[]): string[] {
  return [...new Set([...saved, ...defaults])];
}

export function orderedRibbonItems<T>(items: readonly T[], saved: readonly string[], id: (item: T) => string, hidden: readonly string[] = []): T[] {
  const byId = new Map(items.map((item) => [id(item), item]));
  const hide = new Set(hidden);
  return mergeRibbonOrder([...byId.keys()], saved).filter((key) => byId.has(key) && !hide.has(key)).map((key) => byId.get(key)!);
}

export function moveRibbonItem(defaults: readonly string[], saved: readonly string[], id: string, neighbor: string, after: boolean): string[] {
  const order = mergeRibbonOrder(defaults, saved);
  if (id === neighbor || !order.includes(id) || !order.includes(neighbor)) return order;
  order.splice(order.indexOf(id), 1);
  order.splice(order.indexOf(neighbor) + Number(after), 0, id);
  return order;
}

export function isDefaultRibbon(defaults: readonly string[], config: RibbonCustomization): boolean {
  const order = mergeRibbonOrder(defaults, config.order);
  return !config.hidden.length && !config.showSidebarToggle && order.length === defaults.length && order.every((id, i) => id === defaults[i]);
}

export type RibbonItem = { id: string; title: string; icon: string; pane?: PaneDefinition; action?: RibbonAction };

export function ribbonItems(app: App): RibbonItem[] {
  return [
    ...ribbonViews(app).map((pane) => ({ id: `view:${pane.id}`, title: pane.title, icon: pane.icon, pane })),
    ...(ws(app).viewList().some((v) => v.type === 'graph') ? [{ id: 'graph', title: 'Graph view', icon: 'waypoints' }] : []),
    ...ribbonActions(app).map((action) => ({ id: `action:${action.id}`, title: action.title, icon: action.icon, action })),
  ];
}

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
