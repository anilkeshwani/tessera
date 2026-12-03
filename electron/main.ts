import { app, BrowserWindow, dialog, ipcMain, Menu, net, protocol, session, shell, type IpcMainInvokeEvent } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pathToFileURL } from 'node:url';
import type { FsEvent } from '../src/core/fs/VaultFS';
import { mimeOf } from '../src/core/fs/memory';
import type { NativeVault } from '../src/platform/tesseraNative';
import * as ops from './fsOps';
import { buildMenu } from './menu';
import { isSafeExternalUrl, parseRange, parseTesseraUrl, parseVaultUrl, resolveInside } from './pathGuards';
import { uniqueFolder, VaultRegistry } from './registry';
import { watchVault } from './watcher';
import { WindowStateStore } from './windowState';

const APP_ORIGIN = 'app://tessera';
const START_KEY = 'start';

const CSP = [
  "default-src 'self'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' vault: blob: data: https:",
  "media-src 'self' vault: blob: data:",
  "font-src 'self' data:",
  "connect-src 'self' vault: blob: https:",
  "frame-src 'self' vault: blob:",
  "object-src vault: blob:",
  "worker-src 'self' blob:",
  "base-uri 'self'",
  "form-action 'none'",
].join('; ');

protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, codeCache: true } },
  { scheme: 'vault', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } },
]);

if (!app.requestSingleInstanceLock()) {
  app.quit();
  process.exit(0);
}

let registry: VaultRegistry;
let windowStates: WindowStateStore;
const windows = new Map<string, BrowserWindow>();
const watchers = new Map<string, () => void>();
let pendingUrl: string | null = null;

const distDir = () => path.join(app.getAppPath(), 'dist');

function windowKey(vaultId: string | null): string {
  return vaultId ?? START_KEY;
}

function createWindow(vaultId: string | null): BrowserWindow {
  const key = windowKey(vaultId);
  const existing = windows.get(key);
  if (existing && !existing.isDestroyed()) {
    if (existing.isMinimized()) existing.restore();
    existing.focus();
    return existing;
  }
  const state = windowStates.initial(key);
  const win = new BrowserWindow({
    ...state.bounds,
    minWidth: 420,
    minHeight: 320,
    show: false,
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 14, y: 14 },
    backgroundColor: '#1e1e1e',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webSecurity: true,
      spellcheck: true,
    },
  });
  windows.set(key, win);
  windowStates.track(key, win);
  if (state.maximized) win.maximize();
  if (state.fullScreen) win.setFullScreen(true);
  win.once('ready-to-show', () => win.show());

  const wcId = win.webContents.id;
  win.on('closed', () => {
    windows.delete(key);
    for (const [k, stop] of watchers) {
      if (k.startsWith(`${wcId}:`)) {
        stop();
        watchers.delete(k);
      }
    }
  });

  // Navigation stays inside the app; links to the outside open in the default browser.
  win.webContents.on('will-navigate', (e, url) => {
    if (!url.startsWith(`${APP_ORIGIN}/`)) {
      e.preventDefault();
      if (isSafeExternalUrl(url)) void shell.openExternal(url);
    }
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

function handleTesseraUrl(raw: string): void {
  const req = parseTesseraUrl(raw);
  if (!req || !registry.get(req.vault)) return;
  const existing = windows.get(req.vault);
  const win = existing && !existing.isDestroyed() ? existing : createWindow(req.vault);
  win.focus();
  const send = () => win.webContents.send('tessera:open-url', req);
  if (win.webContents.isLoading()) win.webContents.once('did-finish-load', send);
  else send();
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

function registerIpc(): void {
  handle('vaults:list', () => registry.list());
  handle('vaults:get', (_e, id: string) => registry.get(str(id, 'id')));
  handle('vaults:last-opened', () => registry.lastOpenedId());
  handle('vaults:mark-opened', (_e, id: string) => registry.markOpened(str(id, 'id')));

  handle('vaults:pick', async (e) => {
    const win = BrowserWindow.fromWebContents(e.sender) ?? undefined;
    const r = await dialog.showOpenDialog(win!, { title: 'Open folder as vault', properties: ['openDirectory', 'createDirectory'] });
    return r.canceled || !r.filePaths[0] ? null : registry.add(r.filePaths[0]);
  });

  handle('vaults:create', async (e, name: string) => {
    const clean = str(name, 'name').replace(/[\\/:*?"<>|]/g, ' ').trim();
    if (!clean) throw new Error('EINVAL: empty vault name');
    const win = BrowserWindow.fromWebContents(e.sender) ?? undefined;
    const r = await dialog.showOpenDialog(win!, { title: 'Choose where to create the vault', buttonLabel: 'Create vault here', properties: ['openDirectory', 'createDirectory'] });
    if (r.canceled || !r.filePaths[0]) return null;
    const folder = path.join(r.filePaths[0], clean);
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
    registry.remove(v.id);
    if (deleteFiles === true) await shell.trashItem(v.path);
  });

  handle('vaults:open-in-new-window', (_e, id: string) => {
    createWindow(vaultOf(id).id);
  });

  handle('fs:list-all', (_e, id: string) => ops.listAll(vaultOf(id).path));
  handle('fs:list', (_e, id: string, folder: string) => ops.list(vaultOf(id).path, str(folder, 'folder')));
  handle('fs:stat', (_e, id: string, p: string) => ops.stat(vaultOf(id).path, str(p, 'path')));
  handle('fs:read-text', (_e, id: string, p: string) => ops.readText(vaultOf(id).path, str(p, 'path')));
  handle('fs:read-text-many', (_e, id: string, ps: string[]) => {
    if (!Array.isArray(ps)) throw new TypeError('paths must be an array');
    return ops.readTextMany(vaultOf(id).path, ps.map((p) => str(p, 'path')));
  });
  handle('fs:read-binary', (_e, id: string, p: string) => ops.readBinary(vaultOf(id).path, str(p, 'path')));
  handle('fs:write-text', (_e, id: string, p: string, d: string) => ops.writeAtomic(vaultOf(id).path, str(p, 'path'), str(d, 'data')));
  handle('fs:write-binary', (_e, id: string, p: string, d: Uint8Array) => {
    if (!(d instanceof Uint8Array)) throw new TypeError('data must be a Uint8Array');
    return ops.writeAtomic(vaultOf(id).path, str(p, 'path'), d);
  });
  handle('fs:mkdir', (_e, id: string, p: string) => ops.mkdir(vaultOf(id).path, str(p, 'path')));
  handle('fs:rename', (_e, id: string, a: string, b: string) => ops.rename(vaultOf(id).path, str(a, 'from'), str(b, 'to')));
  handle('fs:remove', (_e, id: string, p: string) => ops.remove(vaultOf(id).path, str(p, 'path')));
  handle('fs:trash', async (_e, id: string, p: string) => {
    const root = vaultOf(id).path;
    if (resolveInside(root, str(p, 'path')) === path.resolve(root)) throw new Error('EINVAL: cannot trash the vault root');
    const abs = await ops.resolveReal(root, str(p, 'path'), 'entry');
    await shell.trashItem(abs);
  });
  handle('fs:reveal', async (_e, id: string, p: string) => {
    shell.showItemInFolder(await ops.resolveReal(vaultOf(id).path, str(p, 'path'), 'entry'));
  });

  handle('fs:watch-start', (e, id: string) => {
    const v = vaultOf(id);
    const key = `${e.sender.id}:${v.id}`;
    if (watchers.has(key)) return;
    const sender = e.sender;
    watchers.set(
      key,
      watchVault(v.path, (events: FsEvent[]) => {
        if (!sender.isDestroyed()) sender.send('tessera:fs-events', v.id, events);
      }),
    );
  });
  handle('fs:watch-stop', (e, id: string) => {
    const key = `${e.sender.id}:${str(id, 'id')}`;
    watchers.get(key)?.();
    watchers.delete(key);
  });

  handle('shell:open-external', async (_e, url: string) => {
    if (!isSafeExternalUrl(str(url, 'url'))) throw new Error('EACCES: scheme not allowed');
    await shell.openExternal(url);
  });
}

function registerProtocols(): void {
  protocol.handle('app', async (req) => {
    const url = new URL(req.url);
    if (url.host !== 'tessera') return new Response('not found', { status: 404 });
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
    const res = await net.fetch(pathToFileURL(abs).toString());
    const headers = new Headers(res.headers);
    if (abs.endsWith('.html')) {
      headers.set('Content-Security-Policy', CSP);
      headers.set('Content-Type', 'text/html; charset=utf-8');
    } else if (abs.endsWith('.wasm')) headers.set('Content-Type', 'application/wasm');
    else if (abs.endsWith('.webmanifest')) headers.set('Content-Type', 'application/manifest+json');
    return new Response(res.body, { status: res.status, headers });
  });

  protocol.handle('vault', async (req) => {
    const parsed = parseVaultUrl(req.url);
    const vault = parsed && registry.get(parsed.id);
    if (!parsed || !vault) return new Response('not found', { status: 404 });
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
    const base: Record<string, string> = {
      'Content-Type': mimeOf(path.basename(abs)),
      'Accept-Ranges': 'bytes',
      'Cache-Control': 'no-cache',
      'X-Content-Type-Options': 'nosniff',
    };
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
    const r = await dialog.showOpenDialog(focused!, { title: 'Open folder as vault', properties: ['openDirectory'] });
    if (!r.canceled && r.filePaths[0]) createWindow(registry.add(r.filePaths[0]).id);
    return;
  }
  const buttons = [...vaults.map((v) => v.name), 'Choose folder...', 'Cancel'];
  const r = await dialog.showMessageBox(focused!, { type: 'question', message: 'Open vault in new window', buttons, cancelId: buttons.length - 1, defaultId: 0 });
  if (r.response < vaults.length) createWindow(vaults[r.response].id);
  else if (r.response === vaults.length) {
    const pick = await dialog.showOpenDialog(focused!, { title: 'Open folder as vault', properties: ['openDirectory'] });
    if (!pick.canceled && pick.filePaths[0]) createWindow(registry.add(pick.filePaths[0]).id);
  }
}

app.on('second-instance', (_e, argv) => {
  const url = argv.find((a) => a.startsWith('tessera://'));
  if (url) handleTesseraUrl(url);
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
  if (app.isReady() && registry) handleTesseraUrl(url);
  else pendingUrl = url;
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) createWindow(registry.lastOpenedId());
});

app.on('before-quit', () => {
  for (const stop of watchers.values()) stop();
  watchers.clear();
});

void app.whenReady().then(() => {
  const userData = app.getPath('userData');
  registry = new VaultRegistry(path.join(userData, 'vaults.json'));
  windowStates = new WindowStateStore(path.join(userData, 'window-state.json'));

  app.setAsDefaultProtocolClient('tessera');
  session.defaultSession.setPermissionRequestHandler((_wc, permission, cb) => cb(permission === 'media' || permission === 'clipboard-sanitized-write'));
  registerProtocols();
  registerIpc();
  Menu.setApplicationMenu(
    buildMenu({
      openVaultInNewWindow: () => void openVaultInNewWindowDialog(),
      focusedWindow: () => BrowserWindow.getFocusedWindow(),
    }),
  );

  const launchUrl = pendingUrl ?? process.argv.find((a) => a.startsWith('tessera://')) ?? null;
  createWindow(registry.lastOpenedId());
  if (launchUrl) handleTesseraUrl(launchUrl);
});
