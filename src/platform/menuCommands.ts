/**
 * Command ids the native menu sends to the renderer over `tessera:command`. Shared by
 * electron/menu.ts, which builds the menu, and the renderer, which sends each item's accelerator.
 */
export const MENU_COMMANDS = {
  newNote: 'app:new-note',
  newFolder: 'file-explorer:new-folder',
  closeTab: 'workspace:close',
  quickSwitcher: 'switcher:open',
  commandPalette: 'command-palette:open',
  settings: 'app:open-settings',
  keyboardShortcuts: 'app:open-hotkeys',
  search: 'global-search:open',
  findInNote: 'editor:find',
  findNext: 'editor:find-next',
  toggleLeftSidebar: 'app:toggle-left-sidebar',
  toggleRightSidebar: 'app:toggle-right-sidebar',
  zenMode: 'app:toggle-zen-mode',
  graph: 'graph:open',
  switchVault: 'app:switch-vault',
  openDaily: 'daily-notes:open-today',
  toggleReading: 'editor:toggle-reading',
  zoomIn: 'window:zoom-in',
  zoomOut: 'window:zoom-out',
  resetZoom: 'window:reset-zoom',
} as const;

export const MENU_COMMAND_IDS: string[] = Object.values(MENU_COMMANDS);
