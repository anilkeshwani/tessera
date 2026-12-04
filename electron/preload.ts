import { contextBridge, ipcRenderer, webFrame } from 'electron';
import type { TesseraNative } from '../src/platform/tesseraNative';

// Sandboxed preloads may only import electron and plain JS, so this file holds no logic beyond forwarding.
const invoke = <T>(channel: string, ...args: unknown[]) => ipcRenderer.invoke(channel, ...args) as Promise<T>;

function subscribe<A extends unknown[]>(channel: string, cb: (...args: A) => void): () => void {
  const handler = (_e: unknown, ...args: unknown[]) => cb(...(args as A));
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
}

const flushHandlers = new Set<() => Promise<void>>();
// The main process asks every window to finish pending writes before it closes; the ack always goes back, even with no handler.
ipcRenderer.on('tessera:flush', (_e, token: string) => {
  void Promise.allSettled([...flushHandlers].map((h) => h())).then(() => ipcRenderer.send('tessera:flush-done', token));
});

const api: TesseraNative = {
  platform: process.platform,
  vaults: {
    list: () => invoke('vaults:list'),
    get: (id) => invoke('vaults:get', id),
    pick: () => invoke('vaults:pick'),
    create: (name) => invoke('vaults:create', name),
    createInDocuments: (name) => invoke('vaults:create-in-documents', name),
    remove: (id, deleteFiles) => invoke('vaults:remove', id, deleteFiles),
    lastOpenedId: () => invoke('vaults:last-opened'),
    markOpened: (id) => invoke('vaults:mark-opened', id),
    openInNewWindow: (id) => invoke('vaults:open-in-new-window', id),
  },
  fs: {
    listAll: (id) => invoke('fs:list-all', id),
    list: (id, folder) => invoke('fs:list', id, folder),
    stat: (id, p) => invoke('fs:stat', id, p),
    readText: (id, p) => invoke('fs:read-text', id, p),
    readTextMany: (id, ps) => invoke('fs:read-text-many', id, ps),
    readBinary: (id, p) => invoke('fs:read-binary', id, p),
    writeText: (id, p, d) => invoke('fs:write-text', id, p, d),
    writeBinary: (id, p, d) => invoke('fs:write-binary', id, p, d),
    mkdir: (id, p) => invoke('fs:mkdir', id, p),
    rename: (id, a, b) => invoke('fs:rename', id, a, b),
    remove: (id, p) => invoke('fs:remove', id, p),
    trash: (id, p) => invoke('fs:trash', id, p),
    reveal: (id, p) => invoke('fs:reveal', id, p),
    watchStart: (id) => invoke('fs:watch-start', id),
    watchStop: (id) => invoke('fs:watch-stop', id),
    onEvents: (cb) => subscribe('tessera:fs-events', cb),
  },
  onCommand: (cb) => subscribe('tessera:command', cb),
  onOpenUrl: (cb) => subscribe('tessera:open-url', cb),
  openExternal: (url) => invoke('shell:open-external', url),
  setMenuKeymap: (keymap) => ipcRenderer.send('tessera:menu-keymap', keymap),
  releaseMemory: () => webFrame.clearCache(),
  onFlushRequest: (cb) => {
    flushHandlers.add(cb);
    return () => void flushHandlers.delete(cb);
  },
  // --- sync (electron/net.ts) ---
  sync: {
    setCredentials: (id, remoteUrl, username, token, allowPlaintext) => invoke('sync:set-credentials', id, remoteUrl, username, token, allowPlaintext),
    credentialsInfo: (id) => invoke('sync:credentials-info', id),
    clearCredentials: (id) => invoke('sync:clear-credentials', id),
    request: (id, req) => invoke('sync:request', id, req),
  },
  // --- end sync ---
};

contextBridge.exposeInMainWorld('tesseraNative', api);

// Fullscreen hides the traffic lights, so the stylesheet's inset rules must switch off ('native' is the non-inset layout).
const applyFullscreen = (full: boolean) => {
  document.documentElement.dataset.titlebar = process.platform === 'darwin' && !full ? 'inset' : 'native';
  document.documentElement.classList.toggle('is-fullscreen', full);
};
ipcRenderer.on('tessera:fullscreen', (_e, full: boolean) => applyFullscreen(full));

// Lets the stylesheet reserve room for the traffic lights under the hiddenInset title bar.
window.addEventListener('DOMContentLoaded', () => {
  document.documentElement.dataset.titlebar = process.platform === 'darwin' ? 'inset' : 'native';
  document.documentElement.classList.add('is-electron');
});
