import type { DirEntry, FileStat, FsEvent, VaultFS, WriteTextOptions } from './VaultFS';
import { normalizePath } from '../path';
import { plainReason } from './writeGuard';
import type { NativeVault, TesseraNative } from '@/platform/tesseraNative';

export function nativeApi(): TesseraNative {
  const api = window.tesseraNative;
  if (!api) throw new Error('window.tesseraNative is missing: not running inside the Electron shell');
  return api;
}

/**
 * VaultFS over the IPC API the Electron preload exposes; the main process maps the vault id to a
 * local folder or a remote vault. `vault` stays readable because a few features key caches by its id.
 */
abstract class NativeFS implements VaultFS {
  abstract readonly kind: string;
  readonly name: string;
  protected api = nativeApi();

  constructor(protected readonly vault: NativeVault) {
    this.name = vault.name;
  }

  listAll(): Promise<DirEntry[]> {
    return this.api.fs.listAll(this.vault.id);
  }
  list(folder: string): Promise<DirEntry[]> {
    return this.api.fs.list(this.vault.id, normalizePath(folder));
  }
  stat(path: string): Promise<FileStat | null> {
    return this.api.fs.stat(this.vault.id, normalizePath(path));
  }
  readText(path: string): Promise<string> {
    return this.api.fs.readText(this.vault.id, normalizePath(path));
  }
  readTextMany(paths: string[]): Promise<(string | null)[]> {
    return this.api.fs.readTextMany(this.vault.id, paths.map(normalizePath));
  }
  readBinary(path: string): Promise<Uint8Array> {
    return this.api.fs.readBinary(this.vault.id, normalizePath(path));
  }
  writeText(path: string, data: string, opts?: WriteTextOptions): Promise<FileStat> {
    const p = normalizePath(path);
    if (this.kind === 'remote') return opts?.expect ? this.api.fs.writeText(this.vault.id, p, data, { expect: opts.expect }) : this.api.fs.writeText(this.vault.id, p, data);
    const plain = plainReason(this, p);
    return opts?.durable || plain ? this.api.fs.writeText(this.vault.id, p, data, { ...(opts?.durable ? { durable: true } : {}), ...(plain ? { plain } : {}) }) : this.api.fs.writeText(this.vault.id, p, data);
  }
  writeBinary(path: string, data: Uint8Array): Promise<FileStat> {
    const p = normalizePath(path);
    const plain = this.kind === 'remote' ? undefined : plainReason(this, p);
    return plain ? this.api.fs.writeBinary(this.vault.id, p, data, { plain }) : this.api.fs.writeBinary(this.vault.id, p, data);
  }
  mkdir(path: string): Promise<void> {
    return this.api.fs.mkdir(this.vault.id, normalizePath(path));
  }
  rename(from: string, to: string): Promise<void> {
    return this.api.fs.rename(this.vault.id, normalizePath(from), normalizePath(to));
  }
  remove(path: string): Promise<void> {
    return this.api.fs.remove(this.vault.id, normalizePath(path));
  }
  async setLockRoots(locks: { kind: 'folder' | 'note'; root: string }[]): Promise<void> {
    if (this.kind !== 'remote') await this.api.fs.lockRoots(this.vault.id, locks.map((l) => ({ kind: l.kind, root: normalizePath(l.root) })));
  }

  /** Served by the main process through the `vault://` scheme, with range support for audio and video. */
  async resourceUrl(path: string): Promise<string> {
    const p = normalizePath(path);
    return `vault://${this.vault.id}/${p.split('/').map(encodeURIComponent).join('/')}`;
  }

  readonly watchesKeybindings = true;
  private watchers = 0;

  // The main process keeps one watcher per window and vault, so it starts with the first subscriber and
  // stops with the last.
  watch(onEvents: (events: FsEvent[]) => void): () => void {
    const id = this.vault.id;
    const off = this.api.fs.onEvents((vaultId, events) => {
      if (vaultId === id) onEvents(events);
    });
    if (this.watchers++ === 0) void this.api.fs.watchStart(id);
    let stopped = false;
    return () => {
      if (stopped) return;
      stopped = true;
      off();
      if (--this.watchers === 0) void this.api.fs.watchStop(id);
    };
  }
}

/** A vault folder on this computer. */
export class ElectronFS extends NativeFS {
  readonly kind = 'electron';

  systemTrash(path: string): Promise<void> {
    return this.api.fs.trash(this.vault.id, normalizePath(path));
  }

  absolutePath(path: string): string {
    const root = this.vault.path;
    if (root === undefined) throw new Error('ENOTSUP: a remote vault has no local path');
    const p = normalizePath(path);
    return p ? `${root}/${p}` : root;
  }

  /** Reveals a file in Finder. */
  reveal(path: string): Promise<void> {
    return this.api.fs.reveal(this.vault.id, normalizePath(path));
  }
}

/** A vault on an SSH host: no local path, no system trash and nothing to reveal in Finder. */
export class RemoteFS extends NativeFS {
  readonly kind = 'remote';
}
