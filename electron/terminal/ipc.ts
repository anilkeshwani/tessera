import { app, type IpcMainInvokeEvent, type WebContents } from 'electron';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type * as NodePty from 'node-pty';
import { resolveShell } from './shell';

type Handle = <A extends unknown[], R>(channel: string, fn: (e: IpcMainInvokeEvent, ...args: A) => R | Promise<R>) => void;

export interface TerminalIpcDeps {
  handle: Handle;
  /** Registers a one-way channel that drops messages from untrusted senders. */
  on(channel: string, fn: (e: { sender: WebContents }, ...args: unknown[]) => void): void;
  /** Folder of a local vault, or null for a remote one. Throws for an unknown id. */
  vaultRoot(id: unknown): string | null;
  /** The main process's watcher table: keys starting with `${webContentsId}:` stop when that window closes and at quit. */
  watchers: Map<string, () => void>;
}

interface Session {
  id: number;
  pty: NodePty.IPty;
  buffer: string;
  timer: NodeJS.Timeout | null;
  /** Characters sent to the renderer that it has not drawn yet. */
  unacked: number;
  paused: boolean;
}

const FLUSH_MS = 4;
const HIGH_WATER = 400_000;
const LOW_WATER = 50_000;

const size = (v: unknown, fallback: number) => (Number.isInteger(v) && (v as number) > 0 && (v as number) <= 2000 ? (v as number) : fallback);

/** The build copies node-pty next to the bundle; it loads on first use so startup does not pay for it. */
const loadPty = () => require(path.join(__dirname, 'node-pty')) as typeof NodePty;

/** One shell per window. Starting another replaces it. */
export function registerTerminalIpc(d: TerminalIpcDeps): void {
  const sessions = new Map<number, Session>();
  const hooked = new Set<number>();

  const stop = (wcId: number) => {
    d.watchers.delete(`${wcId}:terminal`);
    const s = sessions.get(wcId);
    if (!s) return;
    sessions.delete(wcId);
    if (s.timer) clearTimeout(s.timer);
    try {
      s.pty.kill();
    } catch {
      // The shell has already gone.
    }
  };
  const owned = (sender: WebContents, id: unknown) => {
    const s = sessions.get(sender.id);
    return s && s.id === id ? s : undefined;
  };

  d.handle('terminal:start', (e, id: unknown, vaultId: unknown, cols: unknown, rows: unknown) => {
    if (!Number.isInteger(id)) throw new TypeError('id must be an integer');
    const sender = e.sender;
    const wcId = sender.id;
    stop(wcId);
    const spec = resolveShell({
      platform: process.platform,
      env: process.env,
      userShell: os.userInfo().shell,
      home: os.homedir(),
      vaultRoot: d.vaultRoot(vaultId),
      isDirectory: (p) => fs.statSync(p, { throwIfNoEntry: false })?.isDirectory() ?? false,
      locale: app.getLocale(),
      version: app.getVersion(),
    });
    const pty = loadPty().spawn(spec.file, spec.args, { name: 'xterm-256color', cols: size(cols, 80), rows: size(rows, 24), cwd: spec.cwd, env: spec.env });
    const s: Session = { id: id as number, pty, buffer: '', timer: null, unacked: 0, paused: false };
    sessions.set(wcId, s);
    d.watchers.set(`${wcId}:terminal`, () => stop(wcId));

    const flush = () => {
      if (s.timer) clearTimeout(s.timer);
      s.timer = null;
      if (!s.buffer || sender.isDestroyed()) return;
      s.unacked += s.buffer.length;
      sender.send('tessera:terminal-data', s.id, s.buffer);
      s.buffer = '';
      if (s.unacked > HIGH_WATER && !s.paused) {
        s.paused = true;
        pty.pause();
      }
    };
    pty.onData((data) => {
      if (sessions.get(wcId) !== s) return;
      s.buffer += data;
      s.timer ??= setTimeout(flush, FLUSH_MS);
    });
    pty.onExit(({ exitCode }) => {
      if (sessions.get(wcId) !== s) return;
      flush();
      sessions.delete(wcId);
      d.watchers.delete(`${wcId}:terminal`);
      if (!sender.isDestroyed()) sender.send('tessera:terminal-exit', s.id, exitCode);
    });

    // A reloaded or crashed page has lost its terminal, so its shell must not linger.
    if (!hooked.has(wcId)) {
      hooked.add(wcId);
      sender.on('did-navigate', () => stop(wcId));
      sender.on('render-process-gone', () => stop(wcId));
      sender.once('destroyed', () => {
        hooked.delete(wcId);
        stop(wcId);
      });
    }
  });
  d.on('terminal:write', (e, id, data) => {
    if (typeof data === 'string') owned(e.sender, id)?.pty.write(data);
  });
  d.on('terminal:resize', (e, id, cols, rows) => {
    const s = owned(e.sender, id);
    if (s) s.pty.resize(size(cols, s.pty.cols), size(rows, s.pty.rows));
  });
  d.on('terminal:ack', (e, id, chars) => {
    const s = owned(e.sender, id);
    if (!s || typeof chars !== 'number') return;
    s.unacked = Math.max(0, s.unacked - chars);
    if (s.paused && s.unacked < LOW_WATER) {
      s.paused = false;
      s.pty.resume();
    }
  });
  d.on('terminal:kill', (e, id) => {
    if (owned(e.sender, id)) stop(e.sender.id);
  });
}
