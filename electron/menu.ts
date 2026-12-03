import { app, Menu, type MenuItemConstructorOptions, type BrowserWindow } from 'electron';

/** Command ids the native menu sends to the renderer over `tessera:command`. The core registers handlers under these ids. */
export const MENU_COMMANDS = {
  newNote: 'app:new-note',
  newFolder: 'file-explorer:new-folder',
  closeTab: 'workspace:close',
  quickSwitcher: 'switcher:open',
  commandPalette: 'command-palette:open',
  settings: 'app:open-settings',
  search: 'global-search:open',
  findInNote: 'editor:find',
  toggleLeftSidebar: 'app:toggle-left-sidebar',
  toggleRightSidebar: 'app:toggle-right-sidebar',
  graph: 'graph:open',
  switchVault: 'app:switch-vault',
  openDaily: 'daily-notes:open-today',
  toggleReading: 'editor:toggle-reading',
  zoomIn: 'window:zoom-in',
  zoomOut: 'window:zoom-out',
  resetZoom: 'window:reset-zoom',
} as const;

export interface MenuActions {
  openVaultInNewWindow(): void;
  focusedWindow(): BrowserWindow | null;
}

export function buildMenu(actions: MenuActions): Menu {
  // Accelerators are shown but not registered: the web keymap owns every shortcut here so user overrides keep working and nothing fires twice.
  const cmd = (label: string, id: string, accelerator?: string): MenuItemConstructorOptions => ({
    label,
    accelerator,
    registerAccelerator: false,
    click: (_item, win) => ((win as BrowserWindow | undefined) ?? actions.focusedWindow())?.webContents.send('tessera:command', id),
  });
  const template: MenuItemConstructorOptions[] = [
    {
      label: app.name,
      submenu: [
        { role: 'about' },
        { type: 'separator' },
        cmd('Settings...', MENU_COMMANDS.settings, 'Cmd+,'),
        { type: 'separator' },
        { role: 'services' },
        { type: 'separator' },
        { role: 'hide' },
        { role: 'hideOthers' },
        { role: 'unhide' },
        { type: 'separator' },
        { role: 'quit' },
      ],
    },
    {
      label: 'File',
      submenu: [
        cmd('New Note', MENU_COMMANDS.newNote, 'Cmd+N'),
        cmd('New Folder', MENU_COMMANDS.newFolder),
        { type: 'separator' },
        cmd('Open Today\'s Daily Note', MENU_COMMANDS.openDaily),
        cmd('Quick Switcher...', MENU_COMMANDS.quickSwitcher, 'Cmd+O'),
        { type: 'separator' },
        cmd('Switch Vault...', MENU_COMMANDS.switchVault),
        { label: 'Open Vault in New Window...', click: () => actions.openVaultInNewWindow() },
        { type: 'separator' },
        cmd('Close Tab', MENU_COMMANDS.closeTab, 'Cmd+W'),
        // Cmd+W belongs to the web keymap (close tab), so closing the window takes Shift.
        { role: 'close', label: 'Close Window', accelerator: 'Shift+CmdOrCtrl+W' },
      ],
    },
    { role: 'editMenu' },
    {
      label: 'View',
      submenu: [
        cmd('Command Palette...', MENU_COMMANDS.commandPalette, 'Cmd+P'),
        cmd('Search in Vault', MENU_COMMANDS.search, 'Cmd+Shift+F'),
        cmd('Find in Note', MENU_COMMANDS.findInNote, 'Cmd+F'),
        cmd('Toggle Reading View', MENU_COMMANDS.toggleReading, 'Cmd+E'),
        { type: 'separator' },
        cmd('Toggle Left Sidebar', MENU_COMMANDS.toggleLeftSidebar),
        cmd('Toggle Right Sidebar', MENU_COMMANDS.toggleRightSidebar),
        cmd('Graph View', MENU_COMMANDS.graph),
        { type: 'separator' },
        cmd('Actual Size', MENU_COMMANDS.resetZoom, 'Cmd+0'),
        cmd('Zoom In', MENU_COMMANDS.zoomIn, 'Cmd+='),
        cmd('Zoom Out', MENU_COMMANDS.zoomOut, 'Cmd+-'),
        { type: 'separator' },
        { role: 'togglefullscreen' },
        ...(app.isPackaged ? [] : ([{ type: 'separator' }, { role: 'toggleDevTools' }, { role: 'reload' }] as MenuItemConstructorOptions[])),
      ],
    },
    { role: 'windowMenu' },
    { role: 'help', submenu: [{ label: 'Tessera on GitHub', click: () => void import('electron').then((e) => e.shell.openExternal('https://github.com/anilkeshwani/tessera')) }] },
  ];
  return Menu.buildFromTemplate(template);
}
