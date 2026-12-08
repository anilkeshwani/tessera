import 'fake-indexeddb/auto';
import { MemoryFS } from '@/core/fs/memory';
import { createHash } from 'node:crypto';
import type { DirEntry, FileStat, VaultFS, WriteExpect, WriteTextOptions } from '@/core/fs/VaultFS';
import { Vault } from '@/core/vault';
import type { App } from '@/core/app';
import { idbJournalStore, type JournalRecord } from '@/core/remote/pendingJournal';
import type { RemoteVaultStatus, TesseraNative } from '@/platform/tesseraNative';

/** A rejection as it reaches the renderer through `ipcRenderer.invoke`: no `.code`, a wrapped message. */
export const ipcError = (code: string, msg: string) => new Error(`Error invoking remote method 'tessera:fs:writeText': Error: ${code}: ${msg}`);

const CONFLICTED = Symbol('conflicted');

const sha = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');

/**
 * A remote vault as the renderer sees it, over a MemoryFS that plays the server. Like
 * `RemoteVaults.writeText`, a write with `expect` is checked against it, and one without carries an
 * implicit `ifMatch`: the text this window last read (by any reader) or wrote.
 */
export class FakeRemoteFS implements VaultFS {
  readonly kind = 'remote';
  readonly name = 'remote';
  readonly vault: { id: string };
  readonly mem: MemoryFS;
  offline = false;
  seen = new Map<string, string | typeof CONFLICTED>();
  /** The main process's text cache, which answers reads while offline. */
  cache = new Map<string, string>();
  writeAttempts: string[] = [];
  /** The `expect` of each write attempt, in order. */
  expects: (WriteExpect | undefined)[] = [];
  beforeWrite?: (path: string, data: string) => void | Promise<void>;

  constructor(id: string, files: Record<string, string>) {
    this.vault = { id };
    this.mem = new MemoryFS('server', files);
  }

  listAll(): Promise<DirEntry[]> {
    return this.mem.listAll();
  }
  list(folder: string): Promise<DirEntry[]> {
    return this.mem.list(folder);
  }
  stat(path: string): Promise<FileStat | null> {
    return this.mem.stat(path);
  }
  readBinary(path: string): Promise<Uint8Array> {
    return this.mem.readBinary(path);
  }
  async readTextMany(paths: string[]): Promise<(string | null)[]> {
    const out = await this.mem.readTextMany(paths);
    paths.forEach((p, i) => {
      const t = out[i];
      if (t === null) this.seen.delete(p);
      else this.seen.set(p, t);
    });
    return out;
  }
  async readText(path: string): Promise<string> {
    if (this.offline) {
      const cached = this.cache.get(path);
      if (cached === undefined) throw ipcError('EDISCONNECTED', `${path} is not available offline`);
      this.seen.set(path, cached);
      return cached;
    }
    try {
      const text = await this.mem.readText(path);
      this.seen.set(path, text);
      this.cache.set(path, text);
      return text;
    } catch {
      this.seen.delete(path);
      this.cache.delete(path);
      throw ipcError('ENOENT', `no such file: ${path}`);
    }
  }
  async writeText(path: string, data: string, opts?: WriteTextOptions): Promise<FileStat> {
    this.writeAttempts.push(path);
    this.expects.push(opts?.expect);
    await this.beforeWrite?.(path, data);
    if (this.offline) throw ipcError('EDISCONNECTED', 'alice@box is offline; the change was not saved');
    const seen = this.seen.get(path);
    const expect = opts?.expect;
    if (expect) {
      const cur = (await this.mem.stat(path)) ? await this.mem.readText(path) : null;
      const ok = cur === data || ('absent' in expect ? cur === null : cur !== null && sha(cur) === expect.hash);
      if (!ok) {
        this.seen.set(path, CONFLICTED);
        throw ipcError('ECONFLICT', `${path} changed on the server since this window read it`);
      }
    } else if (seen !== undefined) {
      const cur = (await this.mem.stat(path)) ? await this.mem.readText(path) : null;
      if (cur === null || (cur !== seen && cur !== data)) {
        this.seen.set(path, CONFLICTED);
        throw ipcError('ECONFLICT', `${path} changed on the server since this window read it`);
      }
    }
    const stat = await this.mem.writeText(path, data);
    this.seen.set(path, data);
    this.cache.set(path, data);
    return stat;
  }
  writeBinary(path: string, data: Uint8Array): Promise<FileStat> {
    return this.mem.writeBinary(path, data);
  }
  mkdir(path: string): Promise<void> {
    return this.mem.mkdir(path);
  }
  rename(from: string, to: string): Promise<void> {
    return this.mem.rename(from, to);
  }
  remove(path: string): Promise<void> {
    return this.mem.remove(path);
  }
  resourceUrl(path: string): Promise<string> {
    return this.mem.resourceUrl(path);
  }

  /** Another client's write: the window's record is left alone. */
  server(path: string, text: string): Promise<FileStat> {
    return this.mem.writeText(path, text);
  }
  serverText(path: string): Promise<string> {
    return this.mem.readText(path);
  }
}

/** `window.tesseraNative.remote` with a status the test drives. */
export function installNative(initial: RemoteVaultStatus['state'] = 'connected') {
  const subs = new Set<(id: string, s: RemoteVaultStatus) => void>();
  let state = initial;
  const status = (): RemoteVaultStatus => ({ state, pending: 0, stderr: [] });
  const native = {
    remote: {
      onStatus(cb: (id: string, s: RemoteVaultStatus) => void) {
        subs.add(cb);
        return () => subs.delete(cb);
      },
      status: async () => status(),
    },
  } as unknown as TesseraNative;
  (window as { tesseraNative?: TesseraNative }).tesseraNative = native;
  return {
    set(id: string, s: RemoteVaultStatus['state']) {
      state = s;
      for (const cb of [...subs]) cb(id, status());
    },
    uninstall() {
      delete (window as { tesseraNative?: TesseraNative }).tesseraNative;
    },
  };
}

let seq = 0;
/** A fresh vault id, so each test gets its own IndexedDB database. */
export const newVaultId = () => `v${Date.now().toString(36)}${seq++}`;

/** `cold` leaves the offline cache empty, as for a vault never read on this computer. */
export async function remoteApp(id: string, files: Record<string, string>, cold = false) {
  const fs = new FakeRemoteFS(id, files);
  if (!cold) for (const [p, t] of Object.entries(files)) fs.cache.set(p, t);
  const vault = new Vault(fs);
  await vault.load();
  const notices: { message: string; kind?: string }[] = [];
  const app = { vault, ui: { notice: (message: string, o?: { kind?: string }) => notices.push({ message, kind: o?.kind }) } } as unknown as App;
  return { fs, vault, app, notices };
}

export async function journalRecords(id: string): Promise<JournalRecord[]> {
  return (await idbJournalStore(id).all()).sort((a, b) => a.path.localeCompare(b.path));
}

export const BASE = '# Title\n\nFirst paragraph.\n\nSecond paragraph.\n';
