import { app, Menu, type MenuItemConstructorOptions, type BrowserWindow } from 'electron';
import { MENU_COMMANDS } from '../src/platform/menuCommands';

export { MENU_COMMANDS };

export interface MenuActions {
  openVaultInNewWindow(): void;
  focusedWindow(): BrowserWindow | null;
}

/** Accelerator per command id, sent by the focused window from its resolved keymap. Missing or null shows none. */
export type MenuKeymap = Record<string, string | null | undefined>;

export function buildMenu(actions: MenuActions, keymap: MenuKeymap = {}): Menu {
  // Accelerators are shown but not registered: the web keymap owns every shortcut here so user overrides keep working and nothing fires twice.
  const cmd = (label: string, id: string): MenuItemConstructorOptions => ({
    label,
    accelerator: keymap[id] ?? undefined,
    registerAccelerator: false,
    click: (_item, win) => ((win as BrowserWindow | undefined) ?? actions.focusedWindow())?.webContents.send('tessera:command', id),
  });
  const template: MenuItemConstructorOptions[] = [
    {
      label: app.name,
      submenu: [
        { role: 'about' },
        { type: 'separator' },
        cmd('Settings...', MENU_COMMANDS.settings),
        cmd('Keyboard Shortcuts', MENU_COMMANDS.keyboardShortcuts),
        { type: 'separator' },
        // Services and hiding the app exist on macOS only.
        ...(process.platform === 'darwin' ? ([{ role: 'services' }, { type: 'separator' }, { role: 'hide' }, { role: 'hideOthers' }, { role: 'unhide' }, { type: 'separator' }] as MenuItemConstructorOptions[]) : []),
        { role: 'quit' },
      ],
    },
    {
      label: 'File',
      submenu: [
        cmd('New Note', MENU_COMMANDS.newNote),
        cmd('New Folder', MENU_COMMANDS.newFolder),
        { type: 'separator' },
        cmd('Switch Vault...', MENU_COMMANDS.switchVault),
        cmd('Open Remote Vault...', MENU_COMMANDS.openRemoteVault),
        { label: 'Open Vault in New Window...', click: () => actions.openVaultInNewWindow() },
        { type: 'separator' },
        cmd('Close Tab', MENU_COMMANDS.closeTab),
        // Cmd+W belongs to the web keymap (close tab), so closing the window takes Shift.
        { role: 'close', label: 'Close Window', accelerator: 'Shift+CmdOrCtrl+W' },
      ],
    },
    { role: 'editMenu' },
    {
      label: 'View',
      submenu: [
        cmd('Command Palette...', MENU_COMMANDS.commandPalette),
        cmd('Search in Vault', MENU_COMMANDS.search),
        cmd('Find in Note', MENU_COMMANDS.findInNote),
        cmd('Find Next', MENU_COMMANDS.findNext),
        cmd('Toggle Reading View', MENU_COMMANDS.toggleReading),
        { type: 'separator' },
        cmd('Toggle Left Sidebar', MENU_COMMANDS.toggleLeftSidebar),
        cmd('Toggle Right Sidebar', MENU_COMMANDS.toggleRightSidebar),
        cmd('Toggle Ribbon', MENU_COMMANDS.toggleRibbon),
        cmd('Toggle Terminal', MENU_COMMANDS.toggleTerminal),
        cmd('Zen Mode', MENU_COMMANDS.zenMode),
        cmd('Graph View', MENU_COMMANDS.graph),
        cmd('Manage Workspace Layouts...', MENU_COMMANDS.manageWorkspaces),
        { type: 'separator' },
        cmd('Actual Size', MENU_COMMANDS.resetZoom),
        cmd('Zoom In', MENU_COMMANDS.zoomIn),
        cmd('Zoom Out', MENU_COMMANDS.zoomOut),
        { type: 'separator' },
        { role: 'togglefullscreen' },
        ...(app.isPackaged ? [] : ([{ type: 'separator' }, { role: 'toggleDevTools' }, { role: 'reload' }] as MenuItemConstructorOptions[])),
      ],
    },
    {
      label: 'Go',
      submenu: [
        cmd('Go to File...', MENU_COMMANDS.quickSwitcher),
        { type: 'separator' },
        cmd('Open Today\'s Daily Note', MENU_COMMANDS.openDaily),
        cmd('Open Random Note', MENU_COMMANDS.randomNote),
      ],
    },
    {
      label: 'Git',
      submenu: [
        cmd('Commit', MENU_COMMANDS.gitCommit),
        cmd('Commit All', MENU_COMMANDS.gitCommitAll),
        cmd('Amend Last Commit', MENU_COMMANDS.gitAmend),
        { type: 'separator' },
        cmd('Stage All Changes', MENU_COMMANDS.gitStageAll),
        cmd('Unstage All Changes', MENU_COMMANDS.gitUnstageAll),
        { type: 'separator' },
        cmd('Pull', MENU_COMMANDS.gitPull),
        cmd('Pull (Rebase)', MENU_COMMANDS.gitPullRebase),
        cmd('Push', MENU_COMMANDS.gitPush),
        cmd('Sync', MENU_COMMANDS.gitSync),
        cmd('Fetch', MENU_COMMANDS.gitFetch),
        { type: 'separator' },
        cmd('Checkout to...', MENU_COMMANDS.gitCheckout),
        cmd('Create Branch...', MENU_COMMANDS.gitCreateBranch),
        cmd('Stash', MENU_COMMANDS.gitStash),
        cmd('Pop Latest Stash', MENU_COMMANDS.gitPopStash),
        { type: 'separator' },
        cmd('Show History', MENU_COMMANDS.gitHistory),
        cmd('Open All Changes', MENU_COMMANDS.gitAllChanges),
        { type: 'separator' },
        cmd('Source Control', MENU_COMMANDS.gitSourceControl),
      ],
    },
    { role: 'windowMenu' },
    { role: 'help', submenu: [{ label: 'Tessera on GitHub', click: () => void import('electron').then((e) => e.shell.openExternal('https://github.com/anilkeshwani/tessera')) }] },
  ];
  return Menu.buildFromTemplate(template);
}
