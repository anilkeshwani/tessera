import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, nativeTheme, net, Notification, powerMonitor, protocol, session, shell, webContents, type IpcMainInvokeEvent } from 'electron';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pathToFileURL } from 'node:url';
import type { FsEvent } from '../src/core/fs/VaultFS';
import { MOSAIC_ID } from '../src/core/skin/mosaic';
import { mimeOf } from '../src/core/fs/memory';
import type { NativeVault, OpenUrlRequest } from '../src/platform/tesseraNative';
import { builtinThemeMeta, forcedMode } from '../src/ui/themeCatalog';
import { registerAgentIpc } from './agent/ipc';
import { chooseVault, parseAppLink } from './appLinks';
import * as ops from './fsOps';
import { registerGitIpc } from './git';
import { printDiagramPdf } from './diagramPrint';
import { buildMenu, type MenuKeymap } from './menu';
import { registerSyncIpc } from './net'; // sync
import { MODEL_ROUTE, registerReadAloudIpc, testHelperHosts } from './readAloud/ipc';
import { neuttsHosts } from './readAloud/neuttsHost';
import { voiceLabTestRuntime } from './readAloud/voiceLab';
import { defaultBundlePath, validateHost, validateNodePath } from './remote/bootstrap';
import { describeRemoteError, localShellTestLink, readSshConfigHosts, RemoteVaults, TEST_SSH_HOSTS } from './remote/manager';
import { serveRemoteVaultFile } from './remote/vaultProtocol';
import { isSafeExternalUrl, parseRange, parseVaultUrl, resolveInside } from './pathGuards';
import { uniqueFolder, VaultRegistry } from './registry';
import { registerTerminalIpc } from './terminal/ipc';
import { watchVault } from './watcher';
import { WindowStateStore, type WindowAppearance } from './windowState';
import { WriteTracker } from './writeTracker';
import { OnlinePoll } from './remote/onlinePoll';
import { FRAME_HEADER_CSP, FRAME_PAGE } from '../scripts/drawio_frame_policy.mjs';

const APP_ORIGIN = 'app://tessera';
const TEST_VAULT_ENV = 'TESSERA_TEST_VAULT';
const TEST_PICK_ENV = 'TESSERA_TEST_PICK_FOLDER';
const REMOTE_TEST_LOCAL_ENV = 'TESSERA_REMOTE_TEST_LOCAL';
/** The remote vault test seam: unpackaged builds only, so a packaged app never honors the variable. */
const remoteTestLocal = () => process.env[REMOTE_TEST_LOCAL_ENV] === '1' && !app.isPackaged;
const START_KEY = 'start';

const cspFor = (scriptHashes: string[]): string => [
  "default-src 'self'",
  // blob: lets approved plugins load. The plugin loader imports their code from a Blob URL after a hash check.
  `script-src 'self' blob: 'wasm-unsafe-eval'${scriptHashes.map((h) => ` 'sha256-${h}'`).join('')}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' vault: blob: data: https:",
  "media-src 'self' vault: blob: data: https:",
  "font-src 'self' vault: data:",
  "connect-src 'self' vault: blob: https:",
  "frame-src 'self' vault: blob: https:",
  "object-src vault: blob:",
  "worker-src 'self' blob:",
  "base-uri 'self'",
  "form-action 'none'",
].join('; ');

/** Inline scripts (the pre-paint theme snippet) are allowed by hash, so `script-src` needs no `unsafe-inline`. */
function inlineScriptHashes(html: string): string[] {
  const out: string[] = [];
  for (const m of html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi)) out.push(crypto.createHash('sha256').update(m[1]).digest('base64'));
  return out;
}

protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, codeCache: true } },
  { scheme: 'vault', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true } },
]);

if (!app.requestSingleInstanceLock()) {
  app.quit();
  process.exit(0);
}

let registry: VaultRegistry;
let remotes: RemoteVaults;
let windowStates: WindowStateStore;
const windows = new Map<string, BrowserWindow>();
const windowAppearance = new WeakMap<BrowserWindow, WindowAppearance>();
const vibrantWindows = new WeakSet<BrowserWindow>();
const flushedWindows = new WeakSet<BrowserWindow>();
const flushingWindows = new WeakMap<BrowserWindow, Promise<void>>();
/** Exported for tests, which cannot reach the IPC handlers that track writes. */
export const pendingWrites = new WriteTracker();
let quitting: Promise<void> | undefined;
let exitDrain: Promise<void> | undefined;
let quitFlushed = false;
const FLUSH_TIMEOUT_MS = 5000;
let quitTimer: ReturnType<typeof setTimeout> | undefined;

/** Gives the renderer and its pending writes at most five seconds to finish. */
function flushWindow(win: BrowserWindow): Promise<void> {
  const existing = flushingWindows.get(win);
  if (existing) return existing;
  // isLoading() is also true while a lazy chunk downloads, so only a page that has not loaded at all is skipped.
  if (win.isDestroyed() || win.webContents.isDestroyed() || win.webContents.isLoadingMainFrame()) {
    flushedWindows.add(win);
    return Promise.resolve();
  }
  const token = crypto.randomUUID();
  const contents = win.webContents;
  const sender = contents.id;
  const flushing = new Promise<void>((resolve) => {
    const done = () => {
      clearTimeout(timer);
      ipcMain.removeListener('tessera:flush-done', onAck);
      contents.removeListener('destroyed', drain);
      contents.removeListener('render-process-gone', drain);
      flushedWindows.add(win);
      resolve();
    };
    const drain = async () => {
      ipcMain.removeListener('tessera:flush-done', onAck);
      contents.removeListener('destroyed', drain);
      contents.removeListener('render-process-gone', drain);
      await pendingWrites.settle(sender);
      done();
    };
    const onAck = (e: Electron.IpcMainEvent, t: string) => e.sender.id === sender && t === token && void drain();
    const timer = setTimeout(done, FLUSH_TIMEOUT_MS);
    ipcMain.on('tessera:flush-done', onAck);
    contents.once('destroyed', drain);
    contents.once('render-process-gone', drain);
    contents.send('tessera:flush', token);
  });
  flushingWindows.set(win, flushing);
  return flushing;
}

function trackWrite<T>(sender: number, id: unknown, write: Promise<T>): Promise<T> {
  return pendingWrites.track(sender, write, !!vaultOf(id).remote);
}
const watchers = new Map<string, () => void>();
let readAloud: ReturnType<typeof registerReadAloudIpc> | null = null;
/** Paths of the last full listing per vault folder, handed to the next watcher that starts on it and then dropped. */
const recentListings = new Map<string, { at: number; paths: string[] }>();
const LISTING_REUSE_MS = 10_000;
/** Links that arrived before the app was ready, in order. */
const pendingUrls: string[] = [];
const isAppUrl = (a: string) => /^(?:tessera|obsidian):\/\//i.test(a);
/** Windows whose page has asked for its links. A link for any other window waits in `queuedLinks`, so none is lost while a vault loads. */
const linkReady = new Set<number>();
const queuedLinks = new Map<number, { vaultId: string; at: number; req: OpenUrlRequest }[]>();
/** A waiting link can carry clipboard text, so the queue is short and its entries expire. */
const QUEUE_MAX = 20;
const QUEUE_MAX_AGE_MS = 10 * 60_000;
/** True once the user turned on "Open Obsidian links in Tessera". Without it an `obsidian://` link is not followed, even when macOS sends it here. */
let obsidianLinksAllowed = false;
const linkSettingsFile = () => path.join(app.getPath('userData'), 'link-settings.json');
const vaultOfWindow = (win: BrowserWindow): string | null => [...windows].find(([k, w]) => w === win && k !== START_KEY)?.[0] ?? null;
/** Vault of the window that had focus last. Another app is in front when a link arrives, so no window is focused then. */
let lastFocusedVault: string | null = null;

/**
 * Folder chooser used by every "pick a folder" flow. `TESSERA_TEST_PICK_FOLDER` stands in for the native
 * dialog so tests can drive the rest of the flow; unset, the real macOS panel opens.
 */
export async function chooseFolder(win: BrowserWindow | null | undefined, options: Electron.OpenDialogOptions): Promise<string | null> {
  const injected = process.env[TEST_PICK_ENV];
  if (injected !== undefined) return injected === '' ? null : injected;
  const r = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options);
  return r.canceled || !r.filePaths[0] ? null : r.filePaths[0];
}

const distDir = () => path.join(app.getAppPath(), 'dist');

function windowKey(vaultId: string | null): string {
  return vaultId ?? START_KEY;
}

const defaultAppearance: WindowAppearance = { theme: MOSAIC_ID, scheme: 'system' };

function backgroundColor({ theme, scheme }: WindowAppearance): string {
  const dark = scheme === 'system' ? nativeTheme.shouldUseDarkColors : scheme === 'dark';
  return builtinThemeMeta(theme)?.swatch[dark ? 'dark' : 'light']?.[0] ?? (dark ? '#121315' : '#efefec');
}

function syncWindowBackground(win: BrowserWindow): void {
  win.setBackgroundColor(vibrantWindows.has(win) ? '#00000000' : backgroundColor(windowAppearance.get(win) ?? defaultAppearance));
}

function createWindow(vaultId: string | null, fallbackAppearance = defaultAppearance): BrowserWindow {
  const key = windowKey(vaultId);
  const existing = windows.get(key);
  if (existing && !existing.isDestroyed()) {
    if (existing.isMinimized()) existing.restore();
    existing.focus();
    return existing;
  }
  const state = windowStates.initial(key);
  const lastAppearance = windowStates.appearance ?? fallbackAppearance;
  const appearance: WindowAppearance = vaultId ? lastAppearance : { ...lastAppearance, scheme: 'system' };
  const vibrant = process.platform === 'darwin' && windowStates.vibrancy;
  const win = new BrowserWindow({
    ...state.bounds,
    minWidth: 420,
    minHeight: 320,
    show: false,
    // Linux keeps the window manager's own title bar, with the menu behind Alt.
    autoHideMenuBar: true,
    ...(process.platform === 'darwin' ? {
      titleBarStyle: 'hiddenInset' as const,
      // The header band spans y 7 to 45 (6 px grout, 1 px border, 38 px row). A 16 px button frame at
      // y 18 centers the lights on y 26, level with the pane tabs and the first tab.
      trafficLightPosition: { x: 16, y: 18 },
    } : {}),
    backgroundColor: backgroundColor(appearance),
    ...(vibrant ? {
      vibrancy: 'sidebar' as const,
      visualEffectState: 'followWindow' as const,
      backgroundColor: '#00000000',
    } : {}),
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webSecurity: true,
      spellcheck: true,
    },
  });
  windowAppearance.set(win, appearance);
  if (vibrant) vibrantWindows.add(win);
  windows.set(key, win);
  windowStates.track(key, win);
  if (state.maximized) win.maximize();
  if (state.fullScreen) win.setFullScreen(true);
  win.once('ready-to-show', () => win.show());
  const sendFullscreen = () => !win.isDestroyed() && win.webContents.send('tessera:fullscreen', win.isFullScreen());
  win.on('enter-full-screen', sendFullscreen);
  win.on('leave-full-screen', sendFullscreen);
  win.webContents.on('did-finish-load', sendFullscreen);
  // Closing a window waits for the renderer's pending writes; app.quit() does the same in `before-quit`.
  win.on('close', (e) => {
    if (quitFlushed || flushedWindows.has(win)) return;
    e.preventDefault();
    void flushWindow(win).finally(() => !win.isDestroyed() && win.close());
  });

  const wcId = win.webContents.id;
  // A page that loads again has to ask for its links again.
  // Only a navigation that happened: one the guard below cancels leaves the page, and its listener, in place.
  win.webContents.on('did-navigate', () => linkReady.delete(wcId));
  win.webContents.on('render-process-gone', () => linkReady.delete(wcId));
  // A window can switch vaults in place, so the vault is looked up when the window gets focus.
  win.on('focus', () => { lastFocusedVault = vaultOfWindow(win) ?? lastFocusedVault; });
  win.on('closed', () => {
    linkReady.delete(wcId);
    queuedLinks.delete(wcId);
    for (const [k, w] of windows) if (w === win) windows.delete(k);
    for (const [k, stop] of watchers) {
      if (k.startsWith(`${wcId}:`)) {
        stop();
        watchers.delete(k);
      }
    }
    remotes.release(wcId);
  });

  // Navigation stays inside the app; links to the outside open in the default browser.
  const guardNavigation = (e: Electron.Event, url: string) => {
    if (!url.startsWith(`${APP_ORIGIN}/`)) {
      e.preventDefault();
      if (isSafeExternalUrl(url)) void shell.openExternal(url);
    }
  };
  win.webContents.on('will-navigate', guardNavigation);
  // The diagram engine's frame never navigates; its links go through the app.
  win.webContents.on('will-frame-navigate', (e) => {
    if (!e.isMainFrame && e.frame?.url.startsWith(`${APP_ORIGIN}/${FRAME_PAGE}`)) e.preventDefault();
  });
  // Redirects inside an embedded page (a canvas link card, the web viewer) stay in their frame.
  win.webContents.on('will-redirect', (e) => { if (e.isMainFrame) guardNavigation(e, e.url); });
  // Electron shows no native context menu on its own. Editable fields and selections get clipboard items,
  // and a misspelled word gets its suggestions. Pages that handle `contextmenu` themselves never reach this.
  win.webContents.on('context-menu', (_e, params) => {
    const items: Electron.MenuItemConstructorOptions[] = [];
    if (params.misspelledWord) {
      for (const s of params.dictionarySuggestions.slice(0, 6)) items.push({ label: s, click: () => win.webContents.replaceMisspelling(s) });
      if (params.dictionarySuggestions.length === 0) items.push({ label: 'No suggestions', enabled: false });
      items.push({ label: 'Add to Dictionary', click: () => win.webContents.session.addWordToSpellCheckerDictionary(params.misspelledWord) }, { type: 'separator' });
    }
    if (params.isEditable) items.push({ role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { type: 'separator' }, { role: 'selectAll' });
    else if (params.selectionText) items.push({ role: 'copy' });
    const speak = readAloud?.menuItems(win.webContents, !!params.selectionText) ?? [];
    if (speak.length) items.push(...(items.length ? [{ type: 'separator' as const }] : []), ...speak);
    if (items.length) Menu.buildFromTemplate(items).popup({ window: win });
  });
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (isSafeExternalUrl(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });

  const query = vaultId ? `?vault=${encodeURIComponent(vaultId)}` : '';
  if (vaultId) registry.markOpened(vaultId);
  void win.loadURL(`${APP_ORIGIN}/index.html${query}`);
  return win;
}

function linkProblem(detail: string): void {
  void dialog.showMessageBox({ type: 'warning', message: 'Tessera could not follow the link', detail, buttons: ['OK'] });
}

function deliverLink(win: BrowserWindow, vaultId: string, req: OpenUrlRequest): void {
  const id = win.webContents.id;
  if (linkReady.has(id)) win.webContents.send('tessera:open-url', req);
  else queuedLinks.set(id, [...(queuedLinks.get(id) ?? []), { vaultId, at: Date.now(), req }].slice(-QUEUE_MAX));
}

/**
 * Routes a `tessera://` or `obsidian://` link from the operating system to the window of its vault.
 * This only picks the vault; the renderer parses the link, checks it and asks before any write.
 */
async function handleAppUrl(raw: string): Promise<void> {
  const link = parseAppLink(raw);
  if (!link) return linkProblem('It is not a link that Tessera understands.');
  if (link.scheme === 'obsidian' && !obsidianLinksAllowed) {
    // macOS can pick Tessera for the scheme on its own. Without the user's choice the links go back to
    // the other app that declares it, so the next one reaches Obsidian again.
    if (app.isPackaged && app.isDefaultProtocolClient('obsidian')) app.removeAsDefaultProtocolClient('obsidian');
    return linkProblem('Tessera follows obsidian:// links from other apps only when "Open Obsidian links in Tessera" is on. The setting is in Settings, under Files.');
  }
  // Read now: the clipboard can change while a window opens or a question waits for an answer.
  const clip = link.clipboard ? await Promise.resolve(clipboard.readText()).catch(() => '') : '';
  const hasWindow = (id: string | null) => !!id && !!windows.get(id) && !windows.get(id)!.isDestroyed();
  const choice = chooseVault(link, registry.list(), hasWindow(lastFocusedVault) ? lastFocusedVault : registry.lastOpenedId(), process.platform === 'darwin');
  if ('error' in choice) return linkProblem(choice.error);
  const { vault } = choice;
  if (!hasWindow(vault.id) && vault.remote) {
    // Opening a remote vault connects to its server, which a link must not start on its own.
    const r = await dialog.showMessageBox({
      type: 'question',
      message: `Open the remote vault "${vault.name}"?`,
      detail: 'A link asks for this vault. Opening it connects to its server.',
      buttons: ['Open', 'Cancel'],
      defaultId: 0,
      cancelId: 1,
    });
    if (r.response !== 0) return;
  }
  const win = hasWindow(vault.id) ? windows.get(vault.id)! : createWindow(vault.id);
  if (win.isMinimized()) win.restore();
  win.focus();
  if (link.vaultOnly) return;
  // The renderer compares `vault` with the vault's name, so a link that named the id still matches.
  deliverLink(win, vault.id, choice.file !== null ? { vault: vault.name, file: choice.file } : { vault: vault.name, file: null, url: raw, ...(clip ? { clipboard: clip } : {}) });
}

function trusted(e: IpcMainInvokeEvent): boolean {
  const url = e.senderFrame?.url ?? '';
  return url.startsWith(`${APP_ORIGIN}/`);
}

function handle<A extends unknown[], R>(channel: string, fn: (e: IpcMainInvokeEvent, ...args: A) => R | Promise<R>): void {
  ipcMain.handle(channel, (e, ...args) => {
    if (!trusted(e)) throw new Error(`Untrusted IPC sender for ${channel}`);
    return fn(e, ...(args as A));
  });
}

const str = (v: unknown, what: string): string => {
  if (typeof v !== 'string') throw new TypeError(`${what} must be a string`);
  return v;
};

function vaultOf(id: unknown): NativeVault {
  const v = registry.get(str(id, 'vault id'));
  if (!v) throw new Error('ENOENT: unknown vault');
  return v;
}

/** The folder of a local vault; remote vaults have none. */
function localRoot(id: unknown): string {
  const v = vaultOf(id);
  if (v.remote) throw new Error('ENOTSUP: not available for a remote vault');
  return v.path;
}

/** Runs `remote` with the id of a remote vault, or `local` with the folder of a local one. */
function byKind<R>(id: unknown, remote: (vaultId: string) => R, local: (root: string) => R): R {
  const v = vaultOf(id);
  return v.remote ? remote(v.id) : local(v.path);
}

function remoteVaultOf(id: unknown): string {
  const v = vaultOf(id);
  if (!v.remote) throw new Error('EINVAL: not a remote vault');
  return v.id;
}

const optionalStr = (v: unknown, what: string): string | undefined => (v === undefined || v === null || v === '' ? undefined : str(v, what));

/** Checks the arguments of the add dialog; the remote folder must be absolute. */
function remoteArgs(host: unknown, folder: unknown, nodePath: unknown): { host: string; folder: string; nodePath?: string } {
  const h = validateHost(str(host, 'host'));
  const f = str(folder, 'path');
  if (f.includes('\0')) throw new Error('EINVAL: bad path');
  const n = optionalStr(nodePath, 'node path');
  if (n !== undefined) validateNodePath(n);
  return { host: h, folder: f, nodePath: n };
}

function sendTo(webContentsId: number, channel: string, ...args: unknown[]): void {
  const wc = webContents.fromId(webContentsId);
  if (wc && !wc.isDestroyed()) wc.send(channel, ...args);
}

type NotifyAction = { id: string; label: string };
const shownNotifications = new Map<string, { notification: Notification; sender: Electron.WebContents }>();

// Held in a map because Electron drops a notification (and its events) once it is garbage collected.
function dropNotification(id: string, close: boolean): void {
  const entry = shownNotifications.get(id);
  if (!entry) return;
  shownNotifications.delete(id);
  if (close) entry.notification.close();
}

function validNotification(n: unknown): n is { id: string; title: string; body: string; actions?: NotifyAction[] } {
  if (typeof n !== 'object' || n === null) return false;
  const { id, title, body, actions } = n as Record<string, unknown>;
  if (typeof id !== 'string' || id.length === 0 || id.length > 200) return false;
  if (typeof title !== 'string' || title.length > 200) return false;
  if (typeof body !== 'string' || body.length > 1000) return false;
  if (actions === undefined) return true;
  return Array.isArray(actions) && actions.length <= 3 && actions.every((a) => typeof a === 'object' && a !== null && typeof a.id === 'string' && a.id.length <= 40 && typeof a.label === 'string' && a.label.length <= 40);
}

function showNotification(sender: Electron.WebContents, n: { id: string; title: string; body: string; actions?: NotifyAction[] }): boolean {
  if (!Notification.isSupported()) return false;
  dropNotification(n.id, true);
  const actions = n.actions ?? [];
  const notification = new Notification({ title: n.title, body: n.body, ...(process.platform === 'darwin' && actions.length ? { actions: actions.map((a) => ({ type: 'button' as const, text: a.label })) } : {}) });
  const entry = { notification, sender };
  shownNotifications.set(n.id, entry);
  const forward = (...args: unknown[]) => {
    if (!sender.isDestroyed()) sender.send('tessera:notification', n.id, ...args);
  };
  notification.on('click', () => {
    const win = BrowserWindow.fromWebContents(sender);
    if (win && !win.isDestroyed()) {
      if (win.isMinimized()) win.restore();
      win.show();
      win.focus();
    }
    forward();
  });
  notification.on('action', (_e, index) => {
    const action = actions[index];
    if (action) forward(action.id);
  });
  notification.on('close', () => {
    if (shownNotifications.get(n.id) === entry) shownNotifications.delete(n.id);
  });
  sender.once('destroyed', () => {
    if (shownNotifications.get(n.id) === entry) dropNotification(n.id, true);
  });
  notification.show();
  return true;
}

// Lets a Playwright test fire the click and action handlers without OS interaction; only the test harness sets TESSERA_TEST_VAULT.
if (process.env[TEST_VAULT_ENV]) {
  (globalThis as Record<string, unknown>).__tesseraSimulateNotification = (id: string, index?: number) => {
    const n = shownNotifications.get(id)?.notification;
    if (index === undefined) n?.emit('click');
    else n?.emit('action', {}, index);
    return !!n;
  };
}

function registerIpc(): void {
  handle('diagram:print-pdf', (_e, html: unknown, opts: unknown) => printDiagramPdf(html, opts));
  handle('window:set-appearance', (e, theme: string, scheme: WindowAppearance['scheme'], remember: boolean) => {
    if (typeof theme !== 'string' || typeof remember !== 'boolean' || !['light', 'dark', 'system'].includes(scheme)) throw new TypeError('Invalid window appearance');
    const win = BrowserWindow.fromWebContents(e.sender);
    if (!win || win.isDestroyed()) return;
    const appearance = { theme: builtinThemeMeta(theme)?.id ?? 'vanilla', scheme };
    windowAppearance.set(win, appearance);
    if (remember) windowStates.setAppearance(appearance);
    if (!vibrantWindows.has(win)) syncWindowBackground(win);
  });
  handle('links:take-pending', (e) => {
    const id = e.sender.id;
    linkReady.add(id);
    const queued = queuedLinks.get(id) ?? [];
    queuedLinks.delete(id);
    // A link waits for one vault: it is dropped when the window shows another one by now, or when it is old.
    const win = BrowserWindow.fromWebContents(e.sender);
    const shown = win ? vaultOfWindow(win) : null;
    return queued.filter((q) => q.vaultId === shown && Date.now() - q.at < QUEUE_MAX_AGE_MS).map((q) => q.req);
  });
  handle('notify:show', (e, n: unknown) => (validNotification(n) ? showNotification(e.sender, n) : false));
  handle('notify:close', (_e, id: unknown) => {
    if (typeof id === 'string') dropNotification(id, true);
  });
  handle('links:stop', (e) => void linkReady.delete(e.sender.id));
  handle('links:obsidian-handler', (_e, on?: boolean) => {
    // Only a packaged app has a bundle the system can register; a development run would register bare Electron.
    const available = process.platform === 'darwin' && app.isPackaged;
    if (available && typeof on === 'boolean') {
      obsidianLinksAllowed = on;
      try {
        fs.writeFileSync(linkSettingsFile(), JSON.stringify({ obsidianLinks: on }));
      } catch (err) {
        console.error('could not save the link setting', err);
      }
      if (on) app.setAsDefaultProtocolClient('obsidian');
      else app.removeAsDefaultProtocolClient('obsidian');
    }
    // Both must hold: the user's choice, and macOS still sending the links here.
    return { available, on: available && obsidianLinksAllowed && app.isDefaultProtocolClient('obsidian') };
  });
  handle('window:set-vibrancy', (e, on: boolean) => {
    if (typeof on !== 'boolean') throw new TypeError('vibrancy must be a boolean');
    if (process.platform !== 'darwin') return;
    const win = BrowserWindow.fromWebContents(e.sender);
    if (!win || win.isDestroyed()) return;
    windowStates.setVibrancy(on);
    win.setVibrancy(on ? 'sidebar' : null);
    if (on) vibrantWindows.add(win);
    else vibrantWindows.delete(win);
    syncWindowBackground(win);
  });
  handle('vaults:list', () => registry.list());
  handle('vaults:get', (_e, id: string) => registry.get(str(id, 'id')));
  handle('vaults:last-opened', () => registry.lastOpenedId());
  handle('vaults:mark-opened', (e, id: string) => {
    registry.markOpened(str(id, 'id'));
    // A window can switch vaults without reloading, so the window table follows the vault it shows now.
    const win = BrowserWindow.fromWebContents(e.sender);
    if (!win || !registry.get(id)) return;
    for (const [k, w] of windows) if (w === win) windows.delete(k);
    windows.set(id, win);
    if (win.isFocused()) lastFocusedVault = id;
    remotes.release(e.sender.id, id);
  });

  handle('vaults:pick', async (e) => {
    const folder = await chooseFolder(BrowserWindow.fromWebContents(e.sender), { title: 'Open folder as vault', properties: ['openDirectory', 'createDirectory'] });
    return folder ? registry.add(folder) : null;
  });

  handle('vaults:create', async (e, name: string) => {
    const clean = str(name, 'name').replace(/[\\/:*?"<>|]/g, ' ').trim();
    if (!clean) throw new Error('EINVAL: empty vault name');
    const parent = await chooseFolder(BrowserWindow.fromWebContents(e.sender), { title: 'Choose where to create the vault', buttonLabel: 'Create vault here', properties: ['openDirectory', 'createDirectory'] });
    if (!parent) return null;
    const folder = path.join(parent, clean);
    await fs.promises.mkdir(folder, { recursive: true });
    return registry.add(folder, clean);
  });

  handle('vaults:create-in-documents', async (_e, name: string) => {
    const clean = str(name, 'name').replace(/[\\/:*?"<>|]/g, ' ').trim() || 'Vault';
    const parent = path.join(app.getPath('documents'), 'Tessera');
    await fs.promises.mkdir(parent, { recursive: true });
    const folder = uniqueFolder(parent, clean);
    await fs.promises.mkdir(folder, { recursive: true });
    return registry.add(folder, path.basename(folder));
  });

  handle('vaults:remove', async (_e, id: string, deleteFiles: boolean) => {
    const v = vaultOf(id);
    if (v.remote && deleteFiles === true) throw new Error('ENOTSUP: Tessera never deletes the files of a remote vault');
    registry.remove(v.id);
    if (v.remote) remotes.removeVault(v.id);
    else if (deleteFiles === true) await shell.trashItem(v.path);
  });

  handle('vaults:open-in-new-window', (_e, id: string) => {
    createWindow(vaultOf(id).id);
  });

  handle('fs:list-all', async (e, id: string) => {
    const v = vaultOf(id);
    if (v.remote) return remotes.listAll(e.sender.id, v.id);
    const root = v.path;
    await ops.cleanStaleConfigTemps(root);
    const entries = await ops.listAll(root);
    const listing = { at: Date.now(), paths: entries.map((e) => e.path) };
    recentListings.set(root, listing);
    setTimeout(() => recentListings.get(root) === listing && recentListings.delete(root), LISTING_REUSE_MS).unref();
    return entries;
  });
  handle('fs:list', (e, id: string, folder: string) => byKind(id, (vid) => remotes.list(e.sender.id, vid, str(folder, 'folder')), (root) => ops.list(root, str(folder, 'folder'))));
  handle('fs:stat', (e, id: string, p: string) => byKind(id, (vid) => remotes.stat(e.sender.id, vid, str(p, 'path')), (root) => ops.stat(root, str(p, 'path'))));
  handle('fs:read-text', (e, id: string, p: string) => byKind(id, (vid) => remotes.readText(e.sender.id, vid, str(p, 'path')), (root) => ops.readText(root, str(p, 'path'))));
  handle('fs:read-text-many', (e, id: string, ps: string[]) => {
    if (!Array.isArray(ps)) throw new TypeError('paths must be an array');
    const paths = ps.map((p) => str(p, 'path'));
    return byKind(id, (vid) => remotes.readTextMany(e.sender.id, vid, paths), (root) => ops.readTextMany(root, paths));
  });
  handle('fs:read-binary', (e, id: string, p: string) => byKind(id, (vid) => remotes.readBinary(e.sender.id, vid, str(p, 'path')), (root) => ops.readBinary(root, str(p, 'path'))));
  const plainReason = (o: unknown): 'decrypt' | 'outside' | undefined => {
    const r = (o as { plain?: unknown } | undefined)?.plain;
    return r === 'decrypt' || r === 'outside' ? r : undefined;
  };
  handle('fs:write-text', (e, id: string, p: string, d: string, o?: unknown) => {
    const rel = str(p, 'path');
    const data = str(d, 'data');
    return trackWrite(e.sender.id, id, byKind(id, (vid) => remotes.writeText(e.sender.id, vid, rel, data, o), (root) => ops.writeAtomic(root, rel, data, { fsync: (o as { durable?: unknown } | undefined)?.durable === true, plain: plainReason(o) })));
  });
  handle('fs:write-binary', (e, id: string, p: string, d: Uint8Array, o?: unknown) => {
    if (!(d instanceof Uint8Array)) throw new TypeError('data must be a Uint8Array');
    const rel = str(p, 'path');
    return trackWrite(e.sender.id, id, byKind(id, (vid) => remotes.writeBinary(e.sender.id, vid, rel, d), (root) => ops.writeAtomic(root, rel, d, { plain: plainReason(o) })));
  });
  handle('fs:mkdir', (e, id: string, p: string) => byKind(id, (vid) => remotes.mkdir(e.sender.id, vid, str(p, 'path')), (root) => ops.mkdir(root, str(p, 'path'))));
  handle('fs:rename', (e, id: string, a: string, b: string) => byKind(id, (vid) => remotes.rename(e.sender.id, vid, str(a, 'from'), str(b, 'to')), (root) => ops.rename(root, str(a, 'from'), str(b, 'to'))));
  handle('fs:lock-roots', (_e, id: string, roots: unknown) => {
    const valid = (r: unknown): r is ops.PinnedLock => !!r && typeof r === 'object' && ((r as ops.PinnedLock).kind === 'folder' || (r as ops.PinnedLock).kind === 'note') && typeof (r as ops.PinnedLock).root === 'string';
    if (!Array.isArray(roots) || !roots.every(valid)) throw new Error('EINVAL: lock roots');
    ops.setPinnedLockRoots(localRoot(id), roots);
  });
  handle('fs:remove', (e, id: string, p: string) => byKind(id, (vid) => remotes.remove(e.sender.id, vid, str(p, 'path')), (root) => ops.remove(root, str(p, 'path'))));
  handle('fs:trash', async (_e, id: string, p: string) => {
    if (vaultOf(id).remote) throw new Error('ENOTSUP: a remote vault has no system trash; deleted files go to its .trash folder');
    const root = localRoot(id);
    if (resolveInside(root, str(p, 'path')) === path.resolve(root)) throw new Error('EINVAL: cannot trash the vault root');
    const abs = await ops.resolveReal(root, str(p, 'path'), 'entry');
    await shell.trashItem(abs);
  });
  handle('fs:reveal', async (_e, id: string, p: string) => {
    if (vaultOf(id).remote) throw new Error('ENOTSUP: files of a remote vault cannot be revealed in Finder');
    shell.showItemInFolder(await ops.resolveReal(localRoot(id), str(p, 'path'), 'entry'));
  });

  handle('fs:watch-start', (e, id: string) => {
    const v = vaultOf(id);
    if (v.remote) return remotes.watchStart(e.sender.id, v.id);
    const key = `${e.sender.id}:${v.id}`;
    if (watchers.has(key)) return;
    const sender = e.sender;
    const listing = recentListings.get(v.path);
    recentListings.delete(v.path);
    const fresh = listing && Date.now() - listing.at < LISTING_REUSE_MS ? listing.paths : undefined;
    watchers.set(
      key,
      watchVault(
        v.path,
        (events: FsEvent[]) => {
          if (!sender.isDestroyed()) sender.send('tessera:fs-events', v.id, events);
        },
        undefined,
        fresh,
      ),
    );
  });
  handle('fs:watch-stop', (e, id: string) => {
    if (registry.get(str(id, 'id'))?.remote) return remotes.watchStop(e.sender.id, id);
    const key = `${e.sender.id}:${str(id, 'id')}`;
    watchers.get(key)?.();
    watchers.delete(key);
  });

  handle('shell:open-external', async (_e, url: string) => {
    if (!isSafeExternalUrl(str(url, 'url'))) throw new Error('EACCES: scheme not allowed');
    await shell.openExternal(url);
  });

  // Remote vaults over SSH (electron/remote/manager.ts). Only host aliases leave the SSH config.
  handle('remote:hosts', () => (remoteTestLocal() ? [...TEST_SSH_HOSTS] : readSshConfigHosts(path.join(os.homedir(), '.ssh', 'config'))));
  handle('remote:browse', async (_e, host: string, folder: string, nodePath?: string) => {
    try {
      const a = remoteArgs(host, folder, nodePath);
      return await remotes.browse(a.host, a.folder, a.nodePath);
    } catch (err) {
      throw new Error(describeRemoteError(err));
    }
  });
  handle('remote:add', async (_e, host: string, folder: string, name?: string, nodePath?: string) => {
    let a: ReturnType<typeof remoteArgs>;
    try {
      a = remoteArgs(host, folder, nodePath);
      if (!a.folder.startsWith('/')) throw new Error('EINVAL: the folder must be an absolute path');
      await remotes.verify(a.host, a.folder, a.nodePath);
    } catch (err) {
      throw new Error(describeRemoteError(err));
    }
    return registry.addRemote(a.host, a.folder, optionalStr(name, 'name'), a.nodePath);
  });
  handle('remote:status', (_e, id: string) => remotes.status(remoteVaultOf(id)));
  handle('remote:reconnect', (_e, id: string) => remotes.reconnectNow(remoteVaultOf(id)));
  handle('remote:allow-offline-copy', (_e, id: string) => remotes.allowOfflineCopy(remoteVaultOf(id)));
  handle('remote:rescan', (e, id: string) => remotes.rescan(e.sender.id, remoteVaultOf(id)));
}

function registerProtocols(): void {
  protocol.handle('app', async (req) => {
    const url = new URL(req.url);
    if (url.host !== 'tessera') return new Response('not found', { status: 404 });
    // Model files of a read aloud engine that runs in the window, streamed from the app's data folder.
    if (url.pathname.startsWith(MODEL_ROUTE)) return readAloud ? readAloud.modelFile(url.pathname, req.method) : new Response('not found', { status: 404 });
    const rel = decodeURIComponent(url.pathname);
    let abs: string;
    try {
      abs = resolveInside(distDir(), rel === '/' ? 'index.html' : rel);
    } catch {
      return new Response('forbidden', { status: 403 });
    }
    const exists = await fs.promises.stat(abs).then((s) => s.isFile(), () => false);
    // Extensionless paths are client-side routes; real asset misses stay 404.
    if (!exists) {
      if (path.extname(abs)) return new Response('not found', { status: 404 });
      abs = path.join(distDir(), 'index.html');
    }
    if (rel === `/${FRAME_PAGE}`) {
      // The diagram engine's page: an opaque-origin sandbox that only the app may embed.
      const html = await fs.promises.readFile(abs, 'utf8');
      return new Response(html, { status: 200, headers: { 'Content-Security-Policy': FRAME_HEADER_CSP, 'Content-Type': 'text/html; charset=utf-8' } });
    }
    if (abs.endsWith('.html')) {
      const html = await fs.promises.readFile(abs, 'utf8');
      return new Response(html, { status: 200, headers: { 'Content-Security-Policy': cspFor(inlineScriptHashes(html)), 'Content-Type': 'text/html; charset=utf-8' } });
    }
    const res = await net.fetch(pathToFileURL(abs).toString());
    const headers = new Headers(res.headers);
    if (abs.endsWith('.wasm')) headers.set('Content-Type', 'application/wasm');
    else if (abs.endsWith('.webmanifest')) headers.set('Content-Type', 'application/manifest+json');
    return new Response(res.body, { status: res.status, headers });
  });

  protocol.handle('vault', async (req) => {
    const parsed = parseVaultUrl(req.url);
    const vault = parsed && registry.get(parsed.id);
    if (!parsed || !vault) return new Response('not found', { status: 404 });
    const shared: Record<string, string> = {
      'Accept-Ranges': 'bytes',
      'Cache-Control': 'no-cache',
      'X-Content-Type-Options': 'nosniff',
      // Lets the app page fetch attachments (and read them into canvas or workers) across the scheme boundary.
      'Access-Control-Allow-Origin': APP_ORIGIN,
      'Access-Control-Expose-Headers': 'Content-Range, Content-Length, Accept-Ranges',
    };
    // Only a vault a window already opened has a connection; this handler never starts one.
    if (vault.remote) return serveRemoteVaultFile(remotes.connection(vault.id), parsed.rel, req, shared);
    let abs: string;
    try {
      abs = await ops.resolveReal(vault.path, parsed.rel);
    } catch {
      return new Response('forbidden', { status: 403 });
    }
    let st: fs.Stats;
    try {
      st = await fs.promises.stat(abs);
      if (!st.isFile()) return new Response('not found', { status: 404 });
    } catch {
      return new Response('not found', { status: 404 });
    }
    const base: Record<string, string> = { 'Content-Type': mimeOf(path.basename(abs)), ...shared };
    const range = parseRange(req.headers.get('range'), st.size);
    if (range === 'unsatisfiable') return new Response(null, { status: 416, headers: { ...base, 'Content-Range': `bytes */${st.size}` } });
    if (range) {
      const body = Readable.toWeb(fs.createReadStream(abs, { start: range.start, end: range.end })) as ReadableStream;
      return new Response(body, {
        status: 206,
        headers: { ...base, 'Content-Range': `bytes ${range.start}-${range.end}/${st.size}`, 'Content-Length': String(range.end - range.start + 1) },
      });
    }
    if (req.method === 'HEAD') return new Response(null, { status: 200, headers: { ...base, 'Content-Length': String(st.size) } });
    return new Response(Readable.toWeb(fs.createReadStream(abs)) as ReadableStream, { status: 200, headers: { ...base, 'Content-Length': String(st.size) } });
  });
}

async function openVaultInNewWindowDialog(): Promise<void> {
  const vaults = registry.list();
  const focused = BrowserWindow.getFocusedWindow() ?? undefined;
  if (vaults.length === 0) {
    const folder = await chooseFolder(focused, { title: 'Open folder as vault', properties: ['openDirectory'] });
    if (folder) createWindow(registry.add(folder).id);
    return;
  }
  const buttons = [...vaults.map((v) => v.name), 'Choose folder...', 'Cancel'];
  const box: Electron.MessageBoxOptions = { type: 'question', message: 'Open vault in new window', buttons, cancelId: buttons.length - 1, defaultId: 0 };
  const r = focused ? await dialog.showMessageBox(focused, box) : await dialog.showMessageBox(box);
  if (r.response < vaults.length) createWindow(vaults[r.response].id);
  else if (r.response === vaults.length) {
    const folder = await chooseFolder(focused, { title: 'Open folder as vault', properties: ['openDirectory'] });
    if (folder) createWindow(registry.add(folder).id);
  }
}

app.on('second-instance', (_e, argv) => {
  const url = argv.find(isAppUrl);
  if (url) void handleAppUrl(url);
  else {
    const win = BrowserWindow.getAllWindows()[0];
    if (win) {
      if (win.isMinimized()) win.restore();
      win.focus();
    }
  }
});

app.on('open-url', (e, url) => {
  e.preventDefault();
  if (app.isReady() && registry) void handleAppUrl(url);
  else pendingUrls.push(url);
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) createWindow(registry.lastOpenedId());
});

app.on('before-quit', (e) => {
  if (!quitFlushed) {
    e.preventDefault();
    // The deadline also covers writes started during teardown and never resets on repeated quit requests.
    quitTimer ??= setTimeout(() => app.exit(0), FLUSH_TIMEOUT_MS);
    quitting ??= Promise.all(BrowserWindow.getAllWindows().map(flushWindow)).then(async () => {
      await pendingWrites.settle();
      quitFlushed = true;
      app.quit();
    });
    return;
  }
  for (const stop of watchers.values()) stop();
  watchers.clear();
  remotes?.closeAll();
  void readAloud?.dispose();
});

app.on('quit', () => clearTimeout(quitTimer));

app.on('will-quit', (e) => {
  if (!pendingWrites.waiting()) return;
  e.preventDefault();
  // Window teardown can start IPC writes after the renderer acknowledges its flush.
  exitDrain ??= pendingWrites.settle().finally(() => { exitDrain = undefined; app.quit(); });
});

void app.whenReady().then(async () => {
  const userData = app.getPath('userData');
  const testLink = remoteTestLocal() ? localShellTestLink() : null;
  if (testLink) {
    // Reached by end-to-end tests through `electronApp.evaluate`, which runs in this process.
    (globalThis as { __tesseraRemoteTestLink?: unknown }).__tesseraRemoteTestLink = {
      setDown: (down: boolean) => {
        testLink.setDown(down);
        if (!down) remotes.reconnectAll();
      },
    };
  }
  registry = new VaultRegistry(path.join(userData, 'vaults.json'));
  remotes = new RemoteVaults({
    cacheDir: path.join(userData, 'remote-cache'),
    bundlePath: defaultBundlePath(__dirname),
    appVersion: app.getVersion(),
    vault: (id) => {
      const v = registry.get(id);
      return v?.remote ? { id: v.id, ...v.remote } : null;
    },
    send: sendTo,
    // End-to-end tests play the remote host on this machine. A packaged app never honors the variable.
    spawn: testLink?.spawn,
    log: (m) => console.warn(`[remote] ${m}`),
  });
  const onlinePoll = new OnlinePoll(() => net.isOnline(), () => remotes.reconnectAll());
  remotes.onStatus((id, status) => {
    onlinePoll.setActive(remotes.openCount > 0);
    for (const wc of remotes.windowsUsing(id)) sendTo(wc, 'tessera:remote-status', id, status);
  });
  powerMonitor.on('resume', () => remotes.reconnectAll());
  windowStates = new WindowStateStore(path.join(userData, 'window-state.json'));
  nativeTheme.on('updated', () => {
    for (const win of windows.values()) {
      if (!win.isDestroyed() && windowAppearance.get(win)?.scheme === 'system' && !vibrantWindows.has(win)) syncWindowBackground(win);
    }
  });

  app.setAsDefaultProtocolClient('tessera');
  try {
    obsidianLinksAllowed = JSON.parse(fs.readFileSync(linkSettingsFile(), 'utf8')).obsidianLinks === true;
  } catch {
    // No choice saved yet: Obsidian links stay off.
  }
  // Tests have no packaged app to register, so they turn the choice on through the environment.
  if (!app.isPackaged && process.env.TESSERA_TEST_OBSIDIAN_LINKS === '1') obsidianLinksAllowed = true;
  // Fullscreen only for the app's own page (a diagram's presentation and focus modes); the diagram
  // engine's frame denies it in its `allow` attribute, and no other frame gets it here.
  session.defaultSession.setPermissionRequestHandler((_wc, permission, cb, details) =>
    cb(permission === 'media' || permission === 'clipboard-sanitized-write'
      || (permission === 'fullscreen' && details.isMainFrame && details.requestingUrl.startsWith(`${APP_ORIGIN}/`))));
  registerProtocols();
  registerIpc();
  registerSyncIpc(handle, userData, (id) => !!registry.get(id)?.remote); // sync: git HTTP channel and credentials, see electron/net.ts
  const readAloudLog = (line: string) => console.log(`[read-aloud] ${line}`);
  readAloud = registerReadAloudIpc({
    handle,
    on: (channel, fn) => ipcMain.on(channel, (e, ...args) => {
      if (trusted(e)) fn(e, ...args);
    }),
    userData,
    hosts: {
      ...testHelperHosts(process.env, app.isPackaged, process.execPath, readAloudLog),
      // The helper loads a native module, which cannot load from inside app.asar.
      ...neuttsHosts({
        helper: path.join(app.getAppPath(), 'dist-electron', 'neutts', 'neuttsHelper.cjs').replace(`app.asar${path.sep}`, `app.asar.unpacked${path.sep}`),
        execPath: process.execPath,
        log: readAloudLog,
      }),
    },
    log: readAloudLog,
    // The voice lab trial runs a Python helper, which cannot read from inside app.asar.
    voiceLab: process.platform === 'darwin' ? {
      helperDir: path.join(app.getAppPath(), 'dist-electron', 'voice-lab').replace(`app.asar${path.sep}`, `app.asar.unpacked${path.sep}`),
      chooseFolder: (wc) => chooseFolder(BrowserWindow.fromWebContents(wc), { title: 'Choose the voice lab folder', buttonLabel: 'Use this folder', properties: ['openDirectory'] }),
      vaults: () => registry.list().flatMap((v) => (v.remote ? [] : [v.path])),
      testRuntime: voiceLabTestRuntime(process.env, app.isPackaged),
    } : undefined,
  });
  registerGitIpc({
    handle,
    vaultPath: (id) => localRoot(id),
    chooseFolder,
    watchers,
    remote: {
      isRemote: (id) => typeof id === 'string' && !!registry.get(id)?.remote,
      call: (e, id, method, args) => remotes.git(e.sender.id, id, method, args),
      watch: (e, id) => remotes.watchGit(e.sender.id, id),
    },
  });
  registerTerminalIpc({
    handle,
    on: (channel, fn) => ipcMain.on(channel, (e, ...args) => {
      if (trusted(e)) fn(e, ...args);
    }),
    vaultRoot: (id) => byKind(id, () => null, (root) => root),
    watchers,
  });
  registerAgentIpc({
    handle,
    on: (channel, fn) => ipcMain.on(channel, (e, ...args) => {
      if (trusted(e)) fn(e, ...args);
    }),
    vaultRoot: (id) => byKind(id, () => null, (root) => root),
    vaultRoots: () => registry.list().flatMap((v) => (v.remote ? [] : [v.path])),
    watchers,
  });
  const menuActions = {
    openVaultInNewWindow: () => void openVaultInNewWindowDialog(),
    // Falls back to any window so menu commands still land when the app is not frontmost (automation, Dock menu).
    focusedWindow: () => BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows().find((w) => !w.isDestroyed()) ?? null,
  };
  // Each window sends the accelerators of its vault's keymap; the shared menu shows the focused window's.
  const keymaps = new Map<number, MenuKeymap>();
  let shownFor: number | null = null;
  const showMenuFor = (id: number | null) => {
    shownFor = id;
    try {
      Menu.setApplicationMenu(buildMenu(menuActions, (id !== null && keymaps.get(id)) || {}));
    } catch (err) {
      console.error('could not build the menu with the window keymap', err);
      Menu.setApplicationMenu(buildMenu(menuActions));
    }
  };
  ipcMain.on('tessera:menu-keymap', (e, keymap: unknown) => {
    if (!keymap || typeof keymap !== 'object') return;
    const clean: MenuKeymap = {};
    for (const [k, v] of Object.entries(keymap as Record<string, unknown>)) if (typeof v === 'string' || v === null) clean[k] = v;
    const id = e.sender.id;
    if (!keymaps.has(id)) e.sender.once('destroyed', () => keymaps.delete(id));
    keymaps.set(id, clean);
    const focused = BrowserWindow.getFocusedWindow();
    if (!focused || focused.webContents.id === id || shownFor === null) showMenuFor(id);
  });
  app.on('browser-window-focus', (_e, win) => {
    if (win.webContents.id !== shownFor && keymaps.has(win.webContents.id)) showMenuFor(win.webContents.id);
  });
  showMenuFor(null);

  const launchUrls = pendingUrls.length ? pendingUrls.splice(0) : process.argv.filter(isAppUrl).slice(0, 1);
  const testVault = process.env[TEST_VAULT_ENV];
  const startupVault = testVault ? registry.add(testVault) : registry.get(registry.lastOpenedId() ?? '');
  let fallbackAppearance = defaultAppearance;
  if (startupVault && !startupVault.remote && !windowStates.appearance) {
    // Profiles that predate the native cache still have their appearance in vault settings.
    try {
      const { appearance } = JSON.parse(await ops.readText(startupVault.path, '.tessera/settings.json'));
      const { themeName, theme, forcedMode: savedMode } = appearance ?? {};
      const key = typeof themeName === 'string' ? themeName : `builtin:${MOSAIC_ID}`;
      const scheme = forcedMode(key) ?? savedMode ?? theme;
      fallbackAppearance = {
        theme: key.startsWith('builtin:') && builtinThemeMeta(key.slice(8)) ? key.slice(8) : 'vanilla',
        scheme: scheme === 'dark' || scheme === 'light' ? scheme : 'system',
      };
    } catch {
      // A missing settings file uses the same defaults as the renderer.
    }
  }
  // A launch by a link must not connect to a remote vault on its own: the link's own question decides that.
  createWindow(launchUrls.length && startupVault?.remote ? null : startupVault?.id ?? null, fallbackAppearance);
  for (const url of launchUrls) await handleAppUrl(url);
});
