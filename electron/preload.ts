import { contextBridge, ipcRenderer, webFrame } from 'electron';
import type { TesseraNative } from '../src/platform/tesseraNative';

// Sandboxed preloads may only import electron and plain JS, so this file holds no logic beyond forwarding.
const invoke = <T>(channel: string, ...args: unknown[]) => ipcRenderer.invoke(channel, ...args) as Promise<T>;

function subscribe<A extends unknown[]>(channel: string, cb: (...args: A) => void): () => void {
  const handler = (_e: unknown, ...args: unknown[]) => cb(...(args as A));
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
}

const reportMenuTarget = (e: MouseEvent) => {
  const el = e.target instanceof Element ? e.target : null;
  ipcRenderer.send('read-aloud:menu-target', !!el?.closest('.cm-content, .md-rendered'));
};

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
    writeText: (id, p, d, o) => (o ? invoke('fs:write-text', id, p, d, o) : invoke('fs:write-text', id, p, d)),
    writeBinary: (id, p, d, o) => (o ? invoke('fs:write-binary', id, p, d, o) : invoke('fs:write-binary', id, p, d)),
    mkdir: (id, p) => invoke('fs:mkdir', id, p),
    rename: (id, a, b) => invoke('fs:rename', id, a, b),
    remove: (id, p) => invoke('fs:remove', id, p),
    lockRoots: (id, roots) => invoke('fs:lock-roots', id, roots),
    trash: (id, p) => invoke('fs:trash', id, p),
    reveal: (id, p) => invoke('fs:reveal', id, p),
    watchStart: (id) => invoke('fs:watch-start', id),
    watchStop: (id) => invoke('fs:watch-stop', id),
    onEvents: (cb) => subscribe('tessera:fs-events', cb),
  },
  onCommand: (cb) => subscribe('tessera:command', cb),
  onOpenUrl: (cb) => subscribe('tessera:open-url', cb),
  pendingUrls: () => invoke('links:take-pending'),
  stopUrls: () => invoke('links:stop'),
  obsidianLinks: (on) => invoke('links:obsidian-handler', on),
  openExternal: (url) => invoke('shell:open-external', url),
  printDiagramPdf: (html, opts) => invoke('diagram:print-pdf', html, opts),
  setMenuKeymap: (keymap) => ipcRenderer.send('tessera:menu-keymap', keymap),
  setVibrancy: (on) => invoke('window:set-vibrancy', on),
  setWindowAppearance: (theme, scheme, remember = true) => invoke('window:set-appearance', theme, scheme, remember),
  releaseMemory: () => webFrame.clearCache(),
  onFlushRequest: (cb) => {
    flushHandlers.add(cb);
    return () => void flushHandlers.delete(cb);
  },
  // --- sync (electron/net.ts) ---
  sync: {
    setCredentials: (id, remoteUrl, username, token, allowPlaintext) => invoke('sync:set-credentials', id, remoteUrl, username, token, allowPlaintext),
    secureStorage: () => invoke('sync:secure-storage'),
    credentialsInfo: (id) => invoke('sync:credentials-info', id),
    clearCredentials: (id) => invoke('sync:clear-credentials', id),
    request: (id, req) => invoke('sync:request', id, req),
  },
  // --- end sync ---
  git: {
    repoInfo: (id) => invoke('git:repo-info', id),
    init: (id) => invoke('git:init', id),
    status: (id) => invoke('git:status', id),
    diff: (id, req) => invoke('git:diff', id, req),
    showFile: (id, ref, p) => invoke('git:show-file', id, ref, p),
    stage: (id, ps) => invoke('git:stage', id, ps),
    stageAll: (id) => invoke('git:stage-all', id),
    unstage: (id, ps) => invoke('git:unstage', id, ps),
    unstageAll: (id) => invoke('git:unstage-all', id),
    discard: (id, ps) => invoke('git:discard', id, ps),
    applyPatch: (id, patch, opts) => invoke('git:apply-patch', id, patch, opts),
    commit: (id, opts) => invoke('git:commit', id, opts),
    undoLastCommit: (id) => invoke('git:undo-last-commit', id),
    log: (id, req) => invoke('git:log', id, req),
    logFiles: (id, req) => invoke('git:log-files', id, req),
    commitDetails: (id, ref) => invoke('git:commit-details', id, ref),
    blame: (id, p) => invoke('git:blame', id, p),
    branches: (id) => invoke('git:branches', id),
    createBranch: (id, name, opts) => invoke('git:create-branch', id, name, opts),
    checkout: (id, ref) => invoke('git:checkout', id, ref),
    renameBranch: (id, from, to) => invoke('git:rename-branch', id, from, to),
    deleteBranch: (id, name, opts) => invoke('git:delete-branch', id, name, opts),
    merge: (id, ref) => invoke('git:merge', id, ref),
    rebase: (id, onto) => invoke('git:rebase', id, onto),
    cherryPick: (id, refs) => invoke('git:cherry-pick', id, refs),
    revert: (id, ref) => invoke('git:revert', id, ref),
    continueOperation: (id) => invoke('git:continue', id),
    abortOperation: (id) => invoke('git:abort', id),
    tags: (id) => invoke('git:tags', id),
    createTag: (id, name, opts) => invoke('git:create-tag', id, name, opts),
    deleteTag: (id, name) => invoke('git:delete-tag', id, name),
    remotes: (id) => invoke('git:remotes', id),
    addRemote: (id, name, url) => invoke('git:add-remote', id, name, url),
    removeRemote: (id, name) => invoke('git:remove-remote', id, name),
    setRemoteUrl: (id, name, url) => invoke('git:set-remote-url', id, name, url),
    fetch: (id, opts) => invoke('git:fetch', id, opts),
    pull: (id, opts) => invoke('git:pull', id, opts),
    push: (id, opts) => invoke('git:push', id, opts),
    stashes: (id) => invoke('git:stashes', id),
    stashPush: (id, opts) => invoke('git:stash-push', id, opts),
    stashApply: (id, i) => invoke('git:stash-apply', id, i),
    stashPop: (id, i) => invoke('git:stash-pop', id, i),
    stashDrop: (id, i) => invoke('git:stash-drop', id, i),
    worktrees: (id) => invoke('git:worktrees', id),
    worktreeAdd: (id, opts) => invoke('git:worktree-add', id, opts),
    worktreeRemove: (id, p, opts) => invoke('git:worktree-remove', id, p, opts),
    worktreePrune: (id) => invoke('git:worktree-prune', id),
    worktreeRepair: (id) => invoke('git:worktree-repair', id),
    onChange: (cb) => subscribe('tessera:git-change', cb),
  },
  readAloud: {
    engines: () => invoke('read-aloud:engines'),
    files: (id) => invoke('read-aloud:files', id),
    downloadable: () => invoke('read-aloud:downloadable'),
    download: (id, join) => invoke('read-aloud:download', id, join),
    cancelDownload: (id) => invoke('read-aloud:cancel-download', id),
    removeFiles: (id) => invoke('read-aloud:remove-files', id),
    modelFile: (id, name) => invoke('read-aloud:model-file', id, name),
    onProgress: (cb) => subscribe('tessera:read-aloud-progress', cb),
    load: (id, voice) => invoke('read-aloud:load', id, voice),
    unload: (id) => invoke('read-aloud:unload', id),
    check: (rid, samples, sampleRate) => invoke('read-aloud:check', rid, samples, sampleRate),
    stopCheck: () => invoke('read-aloud:stop-check'),
    synthesize: (rid, id, text, voice, context, attempt) => invoke('read-aloud:synthesize', rid, id, text, voice, context, attempt),
    voiceLab: () => invoke('read-aloud:voice-lab'),
    chooseVoiceLab: () => invoke('read-aloud:voice-lab-choose'),
    clearVoiceLab: (folder) => invoke('read-aloud:voice-lab-clear', folder),
    measureEngines: () => invoke('read-aloud:measure'),
    onMeasure: (cb) => subscribe('tessera:read-aloud-measure', cb),
    cancel: (rid) => ipcRenderer.send('read-aloud:cancel', rid),
    onEvent: (cb) => subscribe('tessera:read-aloud-event', cb),
    setContextMenu: (on) => {
      // Tells the main process whether a context menu opens on note text, before it builds the menu.
      if (on) window.addEventListener('contextmenu', reportMenuTarget, true);
      else window.removeEventListener('contextmenu', reportMenuTarget, true);
      ipcRenderer.send('read-aloud:context-menu', on);
    },
  },
  remote: {
    hosts: () => invoke('remote:hosts'),
    browse: (host, p, nodePath) => invoke('remote:browse', host, p, nodePath),
    add: (host, p, name, nodePath) => invoke('remote:add', host, p, name, nodePath),
    status: (id) => invoke('remote:status', id),
    reconnect: (id) => invoke('remote:reconnect', id),
    allowOfflineCopy: (id) => invoke('remote:allow-offline-copy', id),
    rescan: (id) => invoke('remote:rescan', id),
    onStatus: (cb) => subscribe('tessera:remote-status', cb),
  },
  terminal: {
    start: (id, vaultId, cols, rows) => invoke('terminal:start', id, vaultId, cols, rows),
    write: (id, data) => ipcRenderer.send('terminal:write', id, data),
    resize: (id, cols, rows) => ipcRenderer.send('terminal:resize', id, cols, rows),
    ack: (id, chars) => ipcRenderer.send('terminal:ack', id, chars),
    kill: (id) => ipcRenderer.send('terminal:kill', id),
    onData: (cb) => subscribe('tessera:terminal-data', cb),
    onExit: (cb) => subscribe('tessera:terminal-exit', cb),
  },
  agent: {
    probe: (cliPath, provider) => invoke('agent:probe', cliPath, provider),
    start: (id, opts) => invoke('agent:start', id, opts),
    write: (id, line) => ipcRenderer.send('agent:write', id, line),
    stop: (id) => ipcRenderer.send('agent:stop', id),
    onEvent: (cb) => subscribe('tessera:agent-event', cb),
    realPaths: (id, paths) => invoke('agent:real-paths', id, paths),
    symlinks: (id) => invoke('agent:symlinks', id),
    checkpoint: {
      snapshot: (id, exclude, policy) => invoke('agent:checkpoint-snapshot', id, exclude, policy),
      changes: (id, from, to) => invoke('agent:checkpoint-changes', id, from, to),
      read: (id, checkpoint, p) => invoke('agent:checkpoint-read', id, checkpoint, p),
      restore: (id, checkpoint, ps) => invoke('agent:checkpoint-restore', id, checkpoint, ps),
    },
  },
  notifications: {
    show: (n) => invoke('notify:show', n),
    close: (id) => invoke('notify:close', id),
    onAction: (cb) => subscribe('tessera:notification', cb),
  },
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
