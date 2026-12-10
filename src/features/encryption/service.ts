import { createSignal, type Accessor } from 'solid-js';
import type { VaultFS } from '@/core/fs/VaultFS';
import { basename, dirname, isInside, joinPath } from '@/core/path';
import type { Vault } from '@/core/vault';
import type { CryptoApi, HeaderInput, UnlockInfo } from './cryptoCore';
import { EncryptionError, FORMAT_VERSION, type FileHeader, sha256Hex, isSafeLockPath, LOCK_FILE, type LockFile, type NamesMode, parseLockFile, randomId, serializeLockFile } from './lockFormat';
import type { VaultEntry } from '@/core/vault';
import { copyOrigin, encryptedPath, folderLockFiles, isEncrypted, noteLockFiles, partialPath, plainPath } from './paths';
import { isCiphertext } from './ciphertext';
import { KEY_FILE } from './lockNames';
import { canonicalPath, lockFileNear, rememberLockRoots } from './startupGuard';
import { isFromOutside, ownPlain } from '@/core/fs/writeGuard';
import { normalizePath } from '@/core/path';

export interface LockInfo {
  /** `folder:<path>` or `note:<encrypted path>`. */
  id: string;
  kind: 'folder' | 'note';
  root: string;
  files: { lock: string; key: string };
  lockFile: LockFile;
  /** A lock this device has unlocked before whose lock files are gone. It stays locked. */
  missing?: boolean;
  /** The lock file names another lock than the one this device pinned at this place. */
  replaced?: boolean;
}

export type Step = 'read' | 'write' | 'readback' | 'verify' | 'rename' | 'remove';

/** Per-device state kept outside the vault (IndexedDB in the app, memory in tests). */
export interface DeviceRecords {
  pin(uid: string): Promise<PinRecord | undefined>;
  setPin(uid: string, value: PinRecord): Promise<void>;
  pins(): Promise<{ uid: string; root: string }[]>;
  seq(fileId: string): Promise<number | undefined>;
  setSeq(fileId: string, seq: number): Promise<void>;
}

/** What this device remembers of a lock: its key pins and where it lives ('' once removed on purpose). */
export interface PinRecord {
  pin: string;
  generation: number;
  root: string;
  recoveryPin?: string;
}

export function memoryRecords(): DeviceRecords {
  const pins = new Map<string, PinRecord>();
  const seqs = new Map<string, number>();
  return {
    pin: async (uid) => pins.get(uid),
    setPin: async (uid, v) => void pins.set(uid, v),
    pins: async () => [...pins].map(([uid, v]) => ({ uid, root: v.root })),
    seq: async (id) => seqs.get(id),
    setSeq: async (id, n) => void seqs.set(id, n),
  };
}

/**
 * What windows on one vault tell each other: which locks exist and that one was locked. Never a
 * password, a key or a recipient; each window unlocks for itself.
 */
export type LockMessage =
  | { t: 'hello' | 'here' | 'bye' | 'changed'; from: string }
  | { t: 'add' | 'remove'; from: string; n: string; kind: 'folder' | 'note'; root: string }
  | { t: 'ack'; from: string; n: string }
  | { t: 'lock'; from: string; id: string };

export interface LockChannel {
  post(msg: LockMessage): void;
  on(fn: (msg: LockMessage) => void): () => void;
}

/** How long a new lock waits for the other windows to confirm that they know its place. */
const ACK_MS = 1_000;

export interface ServiceHooks {
  /** Saves any open editor of `path`, so the bytes read next are the latest. */
  flush?(path: string): Promise<void>;
  /** Runs after `to` is verified and before `from` is removed: move open tabs, purge caches. */
  moved?(from: string, to: string, direction: 'encrypt' | 'decrypt'): Promise<void>;
  /**
   * Holds the saves of an open editor of `path` while it is converted. `text()` is the editor's
   * current text; `release()` lets saves go on (only after a conversion that did not finish).
   */
  hold?(path: string): { text(): string; release(): void } | undefined;
  /** Failure injection for tests: throw to simulate a crash after `step`. */
  fault?(step: Step, path: string): void;
  /** Another window locked `id`: save its open notes, then call `lock(id, true)`. Without the hook the key is dropped at once. */
  lockRequested?(id: string): Promise<void>;
}

export interface FileResult {
  path: string;
  state: 'encrypted' | 'decrypted' | 'skipped' | 'failed';
  to?: string;
  error?: string;
}

export interface Progress {
  done: number;
  total: number;
  current?: string;
}

export interface BulkOptions {
  onProgress?: (p: Progress) => void;
  signal?: AbortSignal;
  /** Files converted at once. Encryption runs in the worker, so this only overlaps I/O. */
  concurrency?: number;
}

/** What opening an encrypted note found besides its text. */
export interface OpenNotice {
  kind: 'moved' | 'rollback' | 'other-lock' | 'retired' | 'copy';
  message: string;
}

export const MAX_FILE_BYTES = 256 * 1024 * 1024;
const DURABLE = { durable: true } as const;
const REPLACED = 'This place had another lock when this device last opened it. Someone may have replaced its lock files to collect what you write here. Tessera writes nothing here until you confirm.';
const noPlain = (lock: LockInfo) => new EncryptionError('wrong-key', `“${lock.root.split('/').pop() || 'Vault'}” is locked. Unlock it first: Tessera does not write unencrypted files into a locked folder.`);
/** Inside a dot folder at the vault's root (settings, trash, Git data): never vault data, even under a lock on the whole vault. */
const VAULT_DOT = /^\.[^/]*\//;
const folderId = (root: string) => `folder:${root}`;
const noteId = (path: string) => `note:${path}`;

/**
 * Lock bookkeeping, note I/O and crash-safe conversion between plaintext and encrypted files.
 * Keys stay in the crypto worker; this side only knows which locks exist and which are unlocked.
 */
export class EncryptionService {
  readonly locks = new Map<string, LockInfo>();
  private readonly unlockedSet: Accessor<ReadonlySet<string>>;
  private readonly setUnlocked: (s: ReadonlySet<string>) => void;
  private readonly versionSig: Accessor<number>;
  private readonly bump: () => void;
  /** Headers of encrypted files read since unlock, by disk path. */
  readonly headers = new Map<string, FileHeader>();
  /** Files that fail to decrypt or carry an invalid header. */
  readonly damaged = new Set<string>();
  /**
   * Public recipients per unlocked lock. Saves encrypt to them on this thread: a save the page
   * starts while it unloads cannot wait for a reply from the worker.
   */
  private readonly recipients = new Map<string, string[]>();
  /**
   * The text of the ciphertext last read or written per open note. The editor reads the disk right
   * before each save; unchanged bytes answer from here, so a save needs no worker round trip.
   */
  private readonly known = new Map<string, { ct: Uint8Array; text: string }>();
  /** Locks unlocked with warnings that their keys were replaced. Nothing is written to them until `trust`. */
  readonly untrusted = new Set<string>();
  private readonly trustInfo = new Map<string, UnlockInfo>();
  /** The lock uid from each unlocked lock's authenticated key file. The lock file's own is unauthenticated. */
  private readonly keyUid = new Map<string, string>();
  /** Encrypted files renamed in Tessera while locked; their header catches up on the next save. */
  private readonly ownRenames = new Set<string>();
  /** `from\0to` of each rename the guard itself is making, so the vault lets exactly that rename through. */
  private readonly passing = new Set<string>();
  /** The first successful `discover()`. Until it finishes, writes next to a lock file wait for it. */
  private found = false;
  private discovery?: Promise<void>;
  private readonly prevGuard: Vault['guard'];
  private readonly offRename: () => void;
  private readonly unguardStorage: () => void;
  /** Locks whose files are being decrypted back into place; their subfolders may be made again. */
  private readonly decrypting = new Set<string>();
  /** Key changes made in the worker whose key file is not written yet. */
  private readonly rotations = new Map<string, { keyFile: string; recoveryWrap: string; info: UnlockInfo; password: string }>();

  constructor(
    readonly fs: VaultFS,
    readonly vault: Vault,
    readonly crypto: CryptoApi,
    readonly hooks: ServiceHooks = {},
    readonly records: DeviceRecords = memoryRecords(),
    /** Encrypts to public recipients on this thread; without it every save goes through the worker. */
    readonly local?: (header: FileHeader, data: Uint8Array, recipients: string[]) => Promise<Uint8Array>,
    /** Messages to and from the other windows on this vault. */
    private channel?: LockChannel,
  ) {
    [this.unlockedSet, this.setUnlocked] = createSignal<ReadonlySet<string>>(new Set(), { equals: false });
    const [v, setV] = createSignal(0);
    this.versionSig = v;
    this.bump = () => {
      setV((n) => n + 1);
      // After the first search the lock list is whole, pinned locks included; before it, it would erase the record.
      if (this.found) rememberLockRoots(this.vault, this.rootsList().filter((l) => l.kind === 'folder').map((l) => l.root));
      void this.sendLockRoots().catch(() => {});
    };
    this.prevGuard = vault.guard;
    vault.guard = this.guardFn;
    this.unguardStorage = this.guardStorage();
    this.offChannel = channel?.on((m) => this.heard(m));
    channel?.post({ t: 'hello', from: this.me });
    // The lock moves with its folder in the same turn as the rename, so no write sees the old place.
    this.offRename = vault.on('rename', (e, old) => {
      if ([...this.locks.values()].some((l) => isInside(l.root, old))) void this.renameRoot(old, e.path);
    });
  }

  /** The lock list the main process has acknowledged, and the send in flight. */
  private ackedRoots = '';
  private sendingRoots?: { key: string; done: Promise<void> };

  private rootsList(): { kind: 'folder' | 'note'; root: string }[] {
    return [...this.locks.values()].map((l) => ({ kind: l.kind, root: l.root })).sort((a, b) => (a.root < b.root ? -1 : a.root > b.root ? 1 : 0));
  }

  private rootsKey(): string {
    return this.rootsList().map((l) => `${l.kind}:${l.root}`).join('\0');
  }

  /**
   * Sends the locks to a storage that resolves symlinks itself, so it refuses symlinked writes into
   * them even after their lock files are deleted. Resolves once the storage acknowledged the current
   * list; a failed send is tried again by the next call, and rejects meanwhile.
   */
  private sendLockRoots(): Promise<void> {
    if (!this.fs.setLockRoots) return Promise.resolve();
    const key = this.rootsKey();
    if (key === this.ackedRoots) return Promise.resolve();
    if (this.sendingRoots?.key === key) return this.sendingRoots.done;
    const done = this.fs.setLockRoots(this.rootsList()).then(
      () => {
        if (this.sendingRoots?.key === key) this.sendingRoots = undefined;
        this.ackedRoots = key;
      },
      (err) => {
        if (this.sendingRoots?.key === key) this.sendingRoots = undefined;
        throw err;
      },
    );
    this.sendingRoots = { key, done };
    done.catch((err) => console.warn('sending lock roots failed', err));
    return done;
  }

  /** True when the storage holds the current lock list (or needs none). */
  private rootsAcked(): boolean {
    return !this.fs.setLockRoots || this.rootsKey() === this.ackedRoots;
  }

  private readonly me = randomId();
  private readonly offChannel?: () => void;
  private readonly peers = new Set<string>();
  private readonly acks = new Map<string, { left: Set<string>; done: () => void }>();
  /** Locks another window announced, kept until they show up on disk or are removed there. */
  private readonly announced = new Map<string, { kind: 'folder' | 'note'; root: string }>();

  private placeholder(kind: 'folder' | 'note', root: string): LockInfo {
    return { id: kind === 'folder' ? folderId(root) : noteId(root), kind, root, files: kind === 'folder' ? folderLockFiles(root) : noteLockFiles(root), lockFile: { format: 'tessera-lock', version: 1, lock: '', hint: '', names: 'visible', created: '', recoveryWrap: '' }, missing: true };
  }

  /** A lock another window is making or this device's startup record names: locked here from now on. */
  learn(kind: 'folder' | 'note', root: string): void {
    const p = this.placeholder(kind, root);
    this.announced.set(p.id, { kind, root });
    if (!this.locks.has(p.id)) {
      this.locks.set(p.id, p);
      this.bump();
    }
  }

  /** The startup record changed in another window: announced folder locks it no longer names are checked again on disk. */
  keepAnnounced(roots: string[]): void {
    let dropped = false;
    for (const [id, a] of this.announced) if (a.kind === 'folder' && !roots.includes(a.root)) dropped = this.announced.delete(id) || dropped;
    if (dropped) void this.refresh();
  }

  private heard(m: LockMessage): void {
    if (m.from === this.me) return;
    if (m.t === 'hello') {
      this.peers.add(m.from);
      this.channel?.post({ t: 'here', from: this.me });
    } else if (m.t === 'here') this.peers.add(m.from);
    else if (m.t === 'bye') {
      this.peers.delete(m.from);
      for (const a of this.acks.values()) (a.left.delete(m.from), a.left.size || a.done());
    } else if (m.t === 'ack') {
      const a = this.acks.get(m.n);
      if (a && (a.left.delete(m.from), !a.left.size)) a.done();
    } else if (m.t === 'add') {
      this.learn(m.kind, m.root);
      this.channel?.post({ t: 'ack', from: this.me, n: m.n });
    } else if (m.t === 'remove') {
      this.announced.delete(m.kind === 'folder' ? folderId(m.root) : noteId(m.root));
      void this.refresh();
      this.channel?.post({ t: 'ack', from: this.me, n: m.n });
    } else if (m.t === 'changed') void this.refresh();
    else if (m.t === 'lock' && this.isUnlocked(m.id)) void (this.hooks.lockRequested ? this.hooks.lockRequested(m.id) : this.lock(m.id, true)).catch((err) => console.warn('locking after another window failed', err));
  }

  /** Reads the lock list again after another window changed it. The files it wrote may not be in this window's vault yet. */
  private async refresh(): Promise<void> {
    await this.discover([...this.locks.values()].map((l) => (l.kind === 'folder' ? l.root : dirname(l.root))), true).catch((err) => console.warn('finding locks failed', err));
  }

  /** Tells the other windows about a lock and waits, for a bounded time, until each one confirmed it. */
  private tell(t: 'add' | 'remove', kind: 'folder' | 'note', root: string): Promise<void> {
    if (!this.channel) return Promise.resolve();
    const n = randomId();
    return new Promise<void>((resolve) => {
      const done = () => {
        clearTimeout(timer);
        this.acks.delete(n);
        resolve();
      };
      const timer = setTimeout(done, ACK_MS);
      this.acks.set(n, { left: new Set(this.peers), done });
      this.channel!.post({ t, from: this.me, n, kind, root });
      if (!this.peers.size) done();
    });
  }

  private readonly guardFn: NonNullable<Vault['guard']> = (op, path, data, from) => this.guard(op, path, data, from);

  dispose(): void {
    if (this.vault.guard === this.guardFn) this.vault.guard = this.prevGuard;
    this.offRename();
    this.unguardStorage();
    this.channel?.post({ t: 'bye', from: this.me });
    this.offChannel?.();
    // A closing window locks itself only: nothing it does afterwards reaches the others.
    this.channel = undefined;
  }

  /** Reactive: changes whenever a lock is added, removed, locked or unlocked, or names are learned. */
  version(): number {
    this.unlockedSet();
    return this.versionSig();
  }

  changed(): void {
    this.bump();
  }

  isUnlocked(id: string): boolean {
    return this.unlockedSet().has(id);
  }

  anyUnlocked(): boolean {
    return this.unlockedSet().size > 0;
  }

  /** The lock that covers `path`: a note's own lock first, else the nearest locked ancestor folder. */
  lockOf(path: string): LockInfo | undefined {
    if (isEncrypted(path)) {
      const own = this.locks.get(noteId(path)) ?? this.copyLock(path);
      if (own) return own;
    }
    for (let d = dirname(path); ; d = dirname(d)) {
      const l = this.locks.get(folderId(d));
      if (l) return l;
      if (!d) return undefined;
    }
  }

  /** The note lock of the note `path` is a copy of (a sync conflict copy, " 2", "(1)"), if any. */
  private copyLock(path: string): LockInfo | undefined {
    if (!this.locks.size) return undefined;
    for (const origin of copyOrigin(path)) {
      const l = this.locks.get(noteId(origin));
      if (l) return l;
    }
    return undefined;
  }

  folderLock(folder: string): LockInfo | undefined {
    return this.locks.get(folderId(folder));
  }

  /**
   * Finds every lock from the encrypted files in the vault, the folders this device pinned and
   * `knownFolders`. One directory listing per folder involved.
   */
  discover(knownFolders: string[] = [], _again = false): Promise<void> {
    const run = this.discoverNow(knownFolders).then(() => {
      this.found = true;
    });
    this.discovery ??= run;
    // A failed first search is tried again by the next write that needs it.
    run.catch(() => {
      if (this.discovery === run) this.discovery = undefined;
    });
    return run;
  }

  private async discoverNow(knownFolders: string[]): Promise<void> {
    const dirs = new Set<string>();
    const addChain = (d: string) => {
      for (;;) {
        dirs.add(d);
        if (!d) break;
        d = dirname(d);
      }
    };
    const holdsEncrypted = this.vault.files().some((e) => isEncrypted(e.path));
    // Unreadable pins hide a lock whose lock files were deleted. That matters only while encrypted
    // files exist; a vault without any keeps working.
    const pinned = await this.records.pins().catch((err) => {
      if (holdsEncrypted) throw err;
      return [];
    });
    for (const e of this.vault.files()) if (isEncrypted(e.path)) addChain(dirname(e.path));
    for (const f of [...knownFolders, ...pinned.map((p) => p.root)]) if (this.vault.get(f)?.isFolder) addChain(f);
    const found = new Map<string, LockInfo>();
    await Promise.all(
      [...dirs].map(async (dir) => {
        let entries;
        try {
          entries = await this.fs.list(dir);
        } catch (err) {
          // A folder that vanished holds no lock. Any other error may hide one, so the search fails and is tried again.
          if ((err as { code?: unknown } | null)?.code === 'ENOENT' || /\bENOENT\b/.test(String(err)) || (dir && !this.vault.get(dir))) return;
          throw err;
        }
        for (const e of entries) {
          const name = basename(e.path);
          if (name === LOCK_FILE) {
            const info = await this.readLock('folder', dir);
            if (info && pinned.some((p) => p.root === dir && p.uid !== info.lockFile.lock)) info.replaced = true;
            if (info) found.set(info.id, info);
          } else if (name.startsWith('.') && name.endsWith('.age' + LOCK_FILE)) {
            const note = joinPath(dir, name.slice(1, -LOCK_FILE.length));
            const info = await this.readLock('note', note);
            if (info) found.set(info.id, info);
          }
        }
      }),
    );
    // A pinned folder whose lock files vanished stays locked on this device.
    for (const p of pinned) {
      const entry = this.vault.get(p.root);
      if (!entry?.isFolder || found.has(folderId(p.root)) || [...found.values()].some((l) => l.lockFile.lock === p.uid)) continue;
      found.set(folderId(p.root), { id: folderId(p.root), kind: 'folder', root: p.root, files: folderLockFiles(p.root), lockFile: { format: 'tessera-lock', version: 1, lock: p.uid, hint: '', names: 'visible', created: '', recoveryWrap: '' }, missing: true });
    }
    // A lock another window announced is locked here until its files show up or that window takes it back.
    for (const [id, a] of this.announced) {
      if (found.has(id)) this.announced.delete(id);
      else found.set(id, this.placeholder(a.kind, a.root));
    }
    this.locks.clear();
    for (const [id, l] of found) this.locks.set(id, l);
    rememberLockRoots(this.vault, [...new Set([...pinned.map((p) => p.root), ...[...found.values()].filter((l) => l.kind === 'folder').map((l) => l.root)])]);
    this.setUnlocked(new Set([...this.unlockedSet()].filter((id) => found.has(id))));
    for (const id of [...this.untrusted]) if (!found.has(id)) this.untrusted.delete(id);
    this.bump();
  }

  private async readLock(kind: 'folder' | 'note', root: string): Promise<LockInfo | null> {
    const files = kind === 'folder' ? folderLockFiles(root) : noteLockFiles(root);
    try {
      const lockFile = parseLockFile(await this.fs.readText(files.lock));
      return { id: kind === 'folder' ? folderId(root) : noteId(root), kind, root, files, lockFile };
    } catch (err) {
      console.warn(`unreadable lock file ${files.lock}`, err);
      return null;
    }
  }

  /** Creates the lock files and unlocks the new lock. Returns the printable recovery key. */
  /**
   * Why this vault neither unlocks nor creates locks, or null. On a remote host and in the mobile
   * app nothing checks symlinks into a lock or makes key file writes durable, so locks stay locked.
   */
  unsupported(): string | null {
    const k = this.fs.kind;
    if (k !== 'remote' && k !== 'capacitor') return null;
    return `Tessera does not unlock or create encrypted items ${k === 'remote' ? 'in a vault on a remote host' : 'in the mobile app'} yet. They stay locked here. Open this vault in the desktop app from a local folder to work with them.`;
  }

  /**
   * The folder for an attachment added to the note `source`: `folder` unless the note is encrypted.
   * An attachment of a note in a locked folder stays in that lock, where the guard encrypts it; a
   * note with its own lock has no such place, so the attachment is refused.
   */
  attachmentFolder(source: string, folder: string): string {
    const lock = isEncrypted(source) ? this.lockOf(source) : undefined;
    if (!lock) return folder;
    if (lock.kind === 'note') throw new EncryptionError('unsupported', 'A note with its own lock encrypts only its text. Move it into a locked folder to add attachments, so they are encrypted too.');
    if (!this.isUnlocked(lock.id)) throw noPlain(lock);
    return !this.hidden(lock) && this.folderLockAbove(joinPath(canonicalPath(this.vault, folder), 'x'))?.id === lock.id ? folder : this.hidden(lock) ? lock.root : dirname(source);
  }

  private supported(): void {
    const why = this.unsupported();
    if (why) throw new EncryptionError('unsupported', why);
  }
  async createLock(kind: 'folder' | 'note', root: string, password: string, opts: { hint: string; names: NamesMode; logN?: number }): Promise<{ lock: LockInfo; recoveryKey: string }> {
    this.supported();
    const id = kind === 'folder' ? folderId(root) : noteId(root);
    if (this.locks.has(id)) throw new Error('This item is already locked.');
    if (kind === 'folder' && (this.lockOf(joinPath(root, 'x')) || [...this.locks.values()].some((l) => l.kind === 'folder' && isInside(l.root, root)))) throw new Error('Locked folders cannot be nested.');
    const files = kind === 'folder' ? folderLockFiles(root) : noteLockFiles(root);
    // Other windows and the startup record learn the place before anything is written or encrypted.
    if (kind === 'folder') rememberLockRoots(this.vault, [...new Set([...this.rootsList().filter((l) => l.kind === 'folder').map((l) => l.root), root])]);
    await this.tell('add', kind, root);
    let made;
    try {
      made = await this.crypto.create(id, password, { ...opts, names: kind === 'note' ? 'visible' : opts.names });
      // The key file goes first: a lock file without it would advertise a lock nobody can open.
      await this.fs.writeText(files.key, made.keyFile, DURABLE);
      if ((await this.fs.readText(files.key)) !== made.keyFile) throw new EncryptionError('damaged', 'The key file did not read back correctly. Nothing was encrypted.');
      await this.fs.writeText(files.lock, serializeLockFile(made.lockFile), DURABLE);
    } catch (err) {
      await this.tell('remove', kind, root);
      this.bump();
      throw err;
    }
    const lock: LockInfo = { id, kind, root, files, lockFile: made.lockFile };
    this.locks.set(id, lock);
    this.channel?.post({ t: 'changed', from: this.me });
    this.keyUid.set(id, made.info.uid);
    await this.pin(lock, made.info, true);
    this.markUnlocked(id, true);
    return { lock, recoveryKey: made.recoveryKey };
  }

  private markUnlocked(id: string, on: boolean): void {
    void this.sendLockRoots().catch(() => {});
    if (on) void this.crypto.recipients(id).then((r) => this.recipients.set(id, r), () => this.recipients.delete(id));
    else this.recipients.delete(id);
    const next = new Set(this.unlockedSet());
    if (on) next.add(id);
    else next.delete(id);
    this.setUnlocked(next);
    this.bump();
  }

  /**
   * Compares the keys just unlocked with what this device remembers, by lock uid and by place. A
   * different lock at a pinned place, or changed keys without a newer generation, marks the lock
   * untrusted: nothing is written to it until the user confirms (`trust`). `creating` skips the
   * place check and moves the place to the new lock.
   */
  private async pin(lock: LockInfo, info: UnlockInfo, creating = false): Promise<string[]> {
    const warnings: string[] = [];
    let suspect = false;
    const prev = await this.records.pin(info.uid).catch(() => undefined);
    const atPlace = (await this.records.pins().catch(() => [])).filter((p) => p.root === lock.root && p.uid !== info.uid);
    if (atPlace.length && !creating) {
      warnings.push(REPLACED);
      suspect = true;
    }
    if (prev?.pin && !info.knownPins.includes(prev.pin)) {
      warnings.push('The keys of this lock changed since this device last unlocked it, and the old key is not among its retired keys. Someone may have replaced the lock files. Check before you save anything here.');
      suspect = true;
    }
    if (prev?.recoveryPin && info.generation <= prev.generation && prev.recoveryPin !== info.recoveryPin) {
      warnings.push('The recovery key of this lock changed without a password change. Someone may have replaced the key file.');
      suspect = true;
    }
    if (prev && info.generation < prev.generation) warnings.push('This lock is older than the one this device last unlocked. Its key file may have been rolled back.');
    if (info.uid !== lock.lockFile.lock || info.names !== lock.lockFile.names) warnings.push('The lock file does not match its key file. Tessera uses the key file.');
    if (lock.lockFile.version > FORMAT_VERSION) warnings.push(`This lock was written by a newer Tessera (lock format ${lock.lockFile.version}). Tessera opens it with format ${FORMAT_VERSION}; update Tessera if anything looks wrong.`);
    if (suspect) {
      this.untrusted.add(lock.id);
      this.trustInfo.set(lock.id, info);
      return warnings;
    }
    for (const p of atPlace) await this.records.setPin(p.uid, { ...((await this.records.pin(p.uid).catch(() => undefined)) ?? { pin: '', generation: 0 }), root: '' }).catch(() => {});
    await this.records.setPin(info.uid, { pin: info.pin, recoveryPin: info.recoveryPin, generation: Math.max(info.generation, prev?.generation ?? 0), root: lock.root }).catch(() => {});
    return warnings;
  }

  /** The user accepts where a note now sits: its header takes the new path. */
  async acceptPlace(path: string): Promise<void> {
    const lock = this.lockOf(path);
    if (!lock) return;
    this.ownRenames.delete(path);
    await this.rewriteHeader(path, lock, this.relPath(lock, plainPath(path)));
  }

  /** Throws `wrong-key` unless `current` is the lock's current password or its recovery key. */
  async authorize(id: string, current: string): Promise<void> {
    await this.crypto.authorize(id, current);
  }

  isUntrusted(id: string): boolean {
    this.versionSig();
    return this.untrusted.has(id);
  }

  /** The user confirmed that the lock's new keys are theirs: pin them here and allow writes. */
  async trust(id: string): Promise<void> {
    const lock = this.need(id);
    const info = this.trustInfo.get(id);
    if (!info) return;
    this.untrusted.delete(id);
    this.trustInfo.delete(id);
    for (const p of await this.records.pins().catch(() => [])) if (p.root === lock.root && p.uid !== info.uid) await this.records.setPin(p.uid, { ...((await this.records.pin(p.uid).catch(() => undefined)) ?? { pin: '', generation: 0 }), root: '' }).catch(() => {});
    await this.records.setPin(info.uid, { pin: info.pin, recoveryPin: info.recoveryPin, generation: info.generation, root: lock.root }).catch(() => {});
    lock.replaced = false;
    this.bump();
  }

  private writable(lock: LockInfo): void {
    if (this.untrusted.has(lock.id)) throw new EncryptionError('untrusted', REPLACED);
  }

  /**
   * Unlocks with the password. Throws `EncryptionError` with kind `wrong-key` for a wrong password
   * and `damaged` for a bad key file. Returns warnings to show (changed keys, mismatched lock file).
   */
  async unlock(id: string, password: string): Promise<string[]> {
    this.supported();
    const lock = this.need(id);
    if (lock.missing) throw new EncryptionError('damaged', 'The lock files of this folder are missing. Restore them from your sync history or backup, or decrypt with the recovery key outside Tessera.');
    const backup = await this.fs.readText(this.backupPath(lock)).catch(() => null);
    const keyFile = await this.fs.readText(lock.files.key).catch(() => {
      if (backup === null) throw new EncryptionError('damaged', 'The key file of this lock is missing.');
      return backup;
    });
    let info: UnlockInfo;
    const extra: string[] = [];
    try {
      info = await this.crypto.unlock(id, keyFile, password);
    } catch (err) {
      // A password change that stopped halfway leaves the previous key file beside the new one.
      if (backup === null || backup === keyFile || !(err instanceof EncryptionError)) throw err;
      info = await this.crypto.unlock(id, backup, password).catch(() => {
        throw err;
      });
      extra.push('The key file of this lock was damaged or unfinished; Tessera opened its previous version. Change the password to write a new one.');
    }
    // A sync tool may keep a second version of the key file beside it: the newer generation wins.
    const copies = await this.keyFileCopies(lock);
    if (copies.length) {
      let winner: string | null = null;
      for (const other of copies) {
        const theirs = await this.fs.readText(other).catch(() => null);
        const alt = theirs === null ? null : await this.crypto.unlock(id, theirs, password).catch(() => null);
        if (alt && alt.uid === info.uid && alt.generation > info.generation) {
          info = alt;
          winner = theirs;
          extra.push(`A newer version of the key file was found as “${basename(other)}”; Tessera used it. Rename it to “${basename(lock.files.key)}” once you have checked it.`);
        } else extra.push(`A second version of the key file, “${basename(other)}”, sits beside the lock. Tessera did not use it. Delete it once you have checked it.`);
      }
      // The worker holds the key it opened last: open the chosen one again.
      info = await this.crypto.unlock(id, winner ?? keyFile, password).catch(() => this.crypto.unlock(id, backup ?? keyFile, password));
    }
    return [...(await this.afterUnlock(lock, info)), ...extra];
  }

  async unlockWithRecovery(id: string, recoveryKey: string): Promise<string[]> {
    const lock = this.need(id);
    this.supported();
    const info = await this.crypto.unlockWithRecovery(id, lock.lockFile, recoveryKey);
    return this.afterUnlock(lock, info);
  }

  private async afterUnlock(lock: LockInfo, info: UnlockInfo): Promise<string[]> {
    this.keyUid.set(lock.id, info.uid);
    const warnings = await this.pin(lock, info);
    if (info.names !== lock.lockFile.names) lock.lockFile = { ...lock.lockFile, names: info.names };
    if (this.hidden(lock)) await this.loadHeaders(lock);
    this.markUnlocked(lock.id, true);
    return warnings;
  }

  /** Sync conflict copies of a lock's key file (`.tessera-key.sync-conflict-....age`, `.tessera-key (1).age` and so on). */
  private async keyFileCopies(lock: LockInfo): Promise<string[]> {
    const name = basename(lock.files.key);
    const stem = name.slice(0, -'.age'.length);
    const entries = await this.fs.list(dirname(lock.files.key)).catch(() => []);
    return entries
      .map((e) => e.path)
      .filter((p) => {
        const n = basename(p);
        return n !== name && n.startsWith(stem) && n.endsWith('.age') && !n.endsWith('.partial');
      });
  }

  private backupPath(lock: LockInfo): string {
    return `${lock.files.key}.previous`;
  }

  /**
   * Replaces the key file without ever leaving none that opens: the old one is copied aside first,
   * the new one is written durably, read back and opened with `password` in the worker, and only
   * then is the copy removed. A failed check restores the old file.
   */
  private async writeKeyFile(lock: LockInfo, keyFile: string, password: string): Promise<void> {
    const backup = this.backupPath(lock);
    const old = await this.fs.readText(lock.files.key).catch(() => null);
    if (old !== null) {
      await this.fs.writeText(backup, old, DURABLE);
      if ((await this.fs.readText(backup)) !== old) throw new EncryptionError('damaged', 'Could not keep a copy of the current key file. Nothing was changed.');
    }
    await this.fs.writeText(lock.files.key, keyFile, DURABLE);
    const back = await this.fs.readText(lock.files.key).catch(() => '');
    if (back !== keyFile || !(await this.crypto.checkKeyFile(lock.id, back, password))) {
      if (old !== null) await this.fs.writeText(lock.files.key, old, DURABLE);
      throw new EncryptionError('damaged', 'The new key file did not read back correctly. The previous one is still in place.');
    }
    if (old !== null) await this.fs.remove(backup).catch(() => {});
  }

  /**
   * Writes a new key file for an unlocked lock. Files stay as they are; old passwords are not
   * revoked. `current` is the current password or the recovery key; the worker checks it.
   */
  async changePassword(id: string, password: string, current?: string): Promise<void> {
    const lock = this.need(id);
    if (!this.isUnlocked(id)) throw new EncryptionError('wrong-key', 'Unlock this item first.');
    this.writable(lock);
    await this.writeKeyFile(lock, await this.crypto.rewrap(id, password, undefined, current), password);
  }

  /**
   * First step of a key change: new lock and recovery keys in the worker, nothing written yet.
   * Returns the new recovery key, for the user to store before `commitKeys` makes it count.
   */
  async beginKeyChange(id: string, password: string, current?: string, logN?: number): Promise<string> {
    const lock = this.need(id);
    if (!this.isUnlocked(id)) throw new EncryptionError('wrong-key', 'Unlock this item first.');
    this.writable(lock);
    const r = await this.crypto.rotate(id, password, logN, current);
    this.rotations.set(id, { keyFile: r.keyFile, recoveryWrap: r.recoveryWrap, info: r.info, password });
    return r.recoveryKey;
  }

  async cancelKeyChange(id: string): Promise<void> {
    this.rotations.delete(id);
    await this.crypto.cancelRotation(id);
  }

  /** Second step: writes the key and lock files for the new keys and switches to them. */
  async commitKeys(id: string): Promise<void> {
    const lock = this.need(id);
    const r = this.rotations.get(id);
    if (!r) throw new Error('No key change is pending.');
    await this.writeKeyFile(lock, r.keyFile, r.password);
    lock.lockFile = { ...lock.lockFile, recoveryWrap: r.recoveryWrap };
    await this.fs.writeText(lock.files.lock, serializeLockFile(lock.lockFile), DURABLE);
    await this.crypto.commitRotation(id);
    this.rotations.delete(id);
    this.recipients.set(id, await this.crypto.recipients(id));
    await this.pin(lock, r.info);
  }

  /**
   * New password, new lock and recovery keys. Resolves once the new keys are on disk, with the
   * recovery key; `results` re-encrypts every file meanwhile. Interface code shows the recovery key
   * between `beginKeyChange` and `commitKeys` instead.
   */
  async changePasswordAndReencrypt(id: string, password: string, opts: BulkOptions & { current?: string } = {}): Promise<{ recoveryKey: string; results: Promise<FileResult[]> }> {
    const recoveryKey = await this.beginKeyChange(id, password, opts.current);
    try {
      await this.commitKeys(id);
    } catch (err) {
      await this.cancelKeyChange(id);
      throw err;
    }
    return { recoveryKey, results: this.reencryptRetired(this.need(id), opts) };
  }

  /** Re-encrypts every file of the lock that only a retired key opens. */
  async reencryptRetired(lock: LockInfo, opts: BulkOptions = {}): Promise<FileResult[]> {
    const todo = this.filesOf(lock).filter(isEncrypted);
    return this.runBulk(
      todo,
      async (p) => {
        const { header, data, retired } = await this.crypto.decrypt(lock.id, await this.fs.readBinary(p));
        if (!retired) return { path: p, state: 'skipped' };
        await this.writeBytes(p, lock, { id: header.id, seq: header.seq + 1, path: header.path }, data);
        return { path: p, state: 'encrypted', to: p };
      },
      opts,
    );
  }

  /** Drops the key. Callers save open notes of this lock first. */
  async lock(id: string, fromOtherWindow = false): Promise<void> {
    // The other windows drop their keys for this lock too; each saves its own open notes first.
    if (!fromOtherWindow) this.channel?.post({ t: 'lock', from: this.me, id });
    await this.crypto.lock(id);
    this.rotations.delete(id);
    this.keyUid.delete(id);
    for (const p of [...this.known.keys()]) if (this.lockOf(p)?.id === id) this.known.delete(p);
    this.recipients.delete(id);
    for (const disk of [...this.headers.keys()]) if (this.lockOf(disk)?.id === id) this.headers.delete(disk);
    this.markUnlocked(id, false);
  }

  async lockAll(): Promise<void> {
    for (const id of this.unlockedSet()) this.channel?.post({ t: 'lock', from: this.me, id });
    await this.crypto.lockAll();
    this.rotations.clear();
    this.keyUid.clear();
    this.headers.clear();
    this.known.clear();
    this.recipients.clear();
    this.setUnlocked(new Set());
    this.bump();
  }

  /**
   * A lock renamed with its folder or note: carries the key and the lock files along. Everything
   * the guard reads moves before the first await, so a write right after the rename finds the lock
   * at its new place, unlocked as before.
   */
  async renameRoot(oldPath: string, newPath: string): Promise<void> {
    for (const p of [...this.known.keys()]) if (isInside(p, oldPath)) this.known.delete(p);
    const moves: { from: LockInfo; to: LockInfo }[] = [];
    for (const lock of [...this.locks.values()]) {
      if (!isInside(lock.root, oldPath)) continue;
      const root = newPath + lock.root.slice(oldPath.length);
      const id = lock.kind === 'folder' ? folderId(root) : noteId(root);
      const to = { ...lock, id, root, files: lock.kind === 'folder' ? folderLockFiles(root) : noteLockFiles(root) };
      moves.push({ from: lock, to });
      this.locks.delete(lock.id);
      this.locks.set(id, to);
    }
    for (const [disk, h] of [...this.headers]) {
      if (!isInside(disk, oldPath)) continue;
      this.headers.delete(disk);
      this.headers.set(newPath + disk.slice(oldPath.length), h);
    }
    if (!moves.length) return;
    const set = new Set(this.unlockedSet());
    for (const { from: { id: a }, to: { id: b } } of moves) {
      for (const m of [this.recipients, this.keyUid, this.trustInfo, this.rotations] as Map<string, unknown>[]) {
        if (!m.has(a)) continue;
        m.set(b, m.get(a));
        m.delete(a);
      }
      if (this.untrusted.delete(a)) this.untrusted.add(b);
      if (set.delete(a)) set.add(b);
    }
    this.setUnlocked(set);
    this.bump();
    // Worker requests run in order, so every later one already finds the key under its new id.
    const renamed = Promise.all(moves.map(({ from, to }) => this.crypto.rename(from.id, to.id)));
    for (const { from, to } of moves) {
      if (from.kind === 'note' && from.root === oldPath) {
        for (const k of ['key', 'lock'] as const) await this.fs.rename(from.files[k], to.files[k]).catch((err) => console.warn('moving lock file failed', err));
      }
      const uid = this.keyUid.get(to.id) ?? from.lockFile.lock;
      const pinned = await this.records.pin(uid).catch(() => undefined);
      if (pinned?.root) await this.records.setPin(uid, { ...pinned, root: to.root }).catch(() => {});
    }
    await renamed;
  }

  private need(id: string): LockInfo {
    const l = this.locks.get(id);
    if (!l) throw new Error('This lock no longer exists.');
    return l;
  }

  hidden(lock: LockInfo): boolean {
    return lock.kind === 'folder' && lock.lockFile.names === 'hidden';
  }

  /** Path of `disk` relative to its lock's folder (a note lock: the note's plain file name). */
  relPath(lock: LockInfo, plain: string): string {
    if (lock.kind === 'note') return basename(plainPath(plain));
    return plain.slice(lock.root ? lock.root.length + 1 : 0);
  }

  /** Files that belong to `lock`, encrypted or not, excluding notes with their own lock. */
  filesOf(lock: LockInfo): string[] {
    if (lock.kind === 'note') return this.vault.get(lock.root) ? [lock.root] : [];
    const out: string[] = [];
    for (const e of this.vault.all()) if (!e.isFolder && isInside(e.path, lock.root) && this.lockOf(e.path)?.id === lock.id) out.push(e.path);
    return out;
  }

  /** Plaintext files inside a folder lock: added from outside, or left by an interrupted run. */
  unencrypted(lock: LockInfo): string[] {
    return this.filesOf(lock).filter((p) => !isEncrypted(p));
  }

  /** Reads the header of every file of a hidden-names lock, decrypting only the first chunk. */
  private async loadHeaders(lock: LockInfo): Promise<void> {
    await Promise.all(
      this.filesOf(lock)
        .filter(isEncrypted)
        .map(async (disk) => {
          try {
            const { header } = await this.crypto.readHeader(lock.id, await this.fs.readBinary(disk));
            this.headers.set(disk, header);
            this.damaged.delete(disk);
          } catch {
            this.damaged.add(disk);
          }
        }),
    );
  }

  /**
   * The path a file shows as: for hidden names the header path inside the lock folder, with
   * " (copy)" for a later file claiming a path already taken; otherwise its plain path.
   */
  logicalPath(path: string): string {
    const lock = this.lockOf(path);
    const h = this.headers.get(path);
    if (!lock || !h || !this.hidden(lock)) return plainPath(path);
    const target = joinPath(lock.root, h.path);
    const first = [...this.headers].find(([d, o]) => o.path === h.path && this.lockOf(d)?.id === lock.id)?.[0];
    return first === path ? target : target.replace(/(\.[^./]+)?$/, ' (copy)$1');
  }

  /** Decrypted text of an encrypted note, with notices about where it came from. */
  async open(path: string): Promise<{ text: string; notices: OpenNotice[] }> {
    const lock = this.lockOf(path);
    if (!lock) throw new EncryptionError('wrong-key', 'No lock covers this file. Open it with the recovery key.');
    const { header, data, retired, ct } = await this.decryptKnown(lock, path);
    const notices: OpenNotice[] = [];
    if (header.lock !== (this.keyUid.get(lock.id) ?? lock.lockFile.lock)) notices.push({ kind: 'other-lock', message: 'This note was encrypted for another lock and copied or moved here outside Tessera.' });
    if (!this.hidden(lock) && header.path !== this.relPath(lock, plainPath(path)) && !this.ownRenames.has(path)) notices.push({ kind: 'moved', message: `This note was saved as "${header.path}". It was renamed, moved or swapped outside Tessera.` });
    const seen = await this.records.seq(header.id).catch(() => undefined);
    if (seen !== undefined && header.seq < seen) notices.push({ kind: 'rollback', message: 'This is an older version of the note than this device has seen. It may have been rolled back.' });
    else await this.records.setSeq(header.id, header.seq).catch(() => {});
    const twin = [...this.headers].find(([d, h]) => d !== path && h.id === header.id && this.lockOf(d)?.id === lock.id)?.[0];
    if (twin) notices.push({ kind: 'copy', message: `This note and “${displayNameOf(twin)}” are copies of one note, from a sync conflict or a restored backup. Both stay; keep the one you want.` });
    if (retired) notices.push({ kind: 'retired', message: 'This note was saved with a retired key. Tessera re-encrypts it on the next save.' });
    let text: string;
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(data);
    } catch {
      throw new EncryptionError('damaged', 'The decrypted note is not valid UTF-8 text.');
    }
    if (ct) this.known.set(path, { ct, text });
    return { text, notices };
  }

  async readText(path: string): Promise<string> {
    const k = this.known.get(path);
    if (k) {
      const lock = this.lockOf(path);
      const bytes = await this.fs.readBinary(path);
      if (lock && this.isUnlocked(lock.id) && sameBytes(bytes, k.ct)) return k.text;
    }
    const { text } = await this.open(path);
    return text;
  }

  async readBytes(path: string): Promise<Uint8Array> {
    const lock = this.lockOf(path);
    if (!lock) throw new EncryptionError('wrong-key', 'No lock covers this file.');
    return (await this.decryptKnown(lock, path)).data;
  }

  private async decryptKnown(lock: LockInfo, path: string) {
    if (lock.missing) throw new EncryptionError('wrong-key', 'The lock files of this folder are missing.');
    try {
      const ct = await this.fs.readBinary(path);
      const r = await this.crypto.decrypt(lock.id, ct);
      this.headers.set(path, r.header);
      if (this.damaged.delete(path)) this.bump();
      return { ...r, ct };
    } catch (err) {
      if (err instanceof EncryptionError && err.kind === 'damaged' && !this.damaged.has(path)) {
        this.damaged.add(path);
        this.bump();
      }
      throw err;
    }
  }

  /** Encrypts and writes through the vault, whose adapters replace the file atomically. */
  async writeText(path: string, text: string | Uint8Array): Promise<void> {
    const lock = this.lockOf(path);
    if (!lock) throw new EncryptionError('wrong-key', 'No lock covers this file.');
    this.writable(lock);
    let h = this.headers.get(path);
    if (!h) h = (await this.decryptKnown(lock, path)).header;
    const rel = this.hidden(lock) ? h.path : this.relPath(lock, plainPath(path));
    const header = { id: h.id, seq: h.seq + 1, path: rel };
    const data = typeof text === 'string' ? new TextEncoder().encode(text) : text;
    const to = this.recipients.get(lock.id);
    const uid = this.keyUid.get(lock.id);
    const ct = to && uid && this.local ? this.sealed(await this.local({ v: 1, lock: uid, ...header }, data, to)) : await this.encrypted(lock, header, data);
    await this.commit(path, lock, header, ct, typeof text === 'string' ? text : undefined);
    this.ownRenames.delete(path);
  }

  private async writeBytes(path: string, lock: LockInfo, header: HeaderInput, data: Uint8Array): Promise<void> {
    await this.commit(path, lock, header, await this.encrypted(lock, header, data));
  }

  /** Payloads this service encrypted itself. Its own writes take nothing else. */
  private readonly produced = new WeakSet<Uint8Array>();

  /**
   * Marks `ct` as a payload this service encrypted. Refuses anything that is not an age file: a
   * broken encrypt step that hands the plaintext back must not reach the disk.
   */
  private sealed(ct: Uint8Array): Uint8Array {
    if (!isCiphertext(ct)) throw new EncryptionError('damaged', 'Encryption did not produce an encrypted file. Nothing was written.');
    this.produced.add(ct);
    return ct;
  }

  private async encrypted(lock: LockInfo, header: HeaderInput, data: Uint8Array): Promise<Uint8Array> {
    return this.sealed(await this.crypto.encrypt(lock.id, header, data));
  }

  private own(ct: Uint8Array): Uint8Array {
    if (!this.produced.has(ct)) throw new EncryptionError('damaged', 'Tessera writes only payloads it encrypted itself. Nothing was written.');
    return ct;
  }

  private async commit(path: string, lock: LockInfo, header: HeaderInput, ct: Uint8Array, text?: string): Promise<void> {
    await this.vault.modify(path, this.own(ct));
    this.headers.set(path, { v: 1, lock: this.keyUid.get(lock.id) ?? lock.lockFile.lock, ...header });
    if (text === undefined) this.known.delete(path);
    else this.known.set(path, { ct, text });
    await this.records.setSeq(header.id, header.seq).catch(() => {});
  }

  /**
   * Writes a new encrypted file (a new note, a conflict copy, a file moved in) without overwriting
   * anything. `plain` is where it would sit unencrypted: inside a folder lock, or a copy of a note
   * with its own lock, which the copy then shares.
   */
  /**
   * Keeps text that could not be saved into the note `path` as a new encrypted note beside it,
   * under the same lock. Resolves with the copy's path. The name is one `copyOrigin` reads as a
   * copy, so the copy of a note with its own lock shares that lock.
   */
  keepUnsaved(path: string, text: string): Promise<string> {
    const stamp = new Date().toISOString().slice(0, 16).replace('T', ' ').replace(':', '');
    return this.createText(this.logicalPath(path).replace(/(\.[^./]+)?$/, ` (conflict unsaved ${stamp})$1`), text);
  }

  async createText(plain: string, data: string | Uint8Array): Promise<string> {
    const lock = this.lockOf(plain) ?? this.lockOf(encryptedPath(plain));
    if (!lock) throw new EncryptionError('wrong-key', 'No lock covers this place.');
    if (!this.isUnlocked(lock.id)) throw noPlain(lock);
    this.writable(lock);
    const hidden = this.hidden(lock);
    let target = hidden ? joinPath(lock.root, `${randomId()}.age`) : encryptedPath(plain);
    if (!hidden) for (let i = 2; this.vault.findCaseInsensitive(target) || this.locks.has(noteId(target)); i++) target = encryptedPath(plain.replace(/(\.[^./]+)?$/, ` ${i}$1`));
    const header: HeaderInput = { id: randomId(), seq: 1, path: hidden ? this.relPath(lock, plain) : this.relPath(lock, plainPath(target)) };
    const ct = await this.encrypted(lock, header, typeof data === 'string' ? new TextEncoder().encode(data) : data);
    await this.vault.create(target, this.own(ct));
    this.headers.set(target, { v: 1, lock: this.keyUid.get(lock.id) ?? lock.lockFile.lock, ...header });
    await this.records.setSeq(header.id, 1).catch(() => {});
    this.bump();
    return target;
  }

  /**
   * Encrypts one plaintext file under `lock`, crash-safe: ciphertext to a hidden `.partial`, read
   * back and verified, renamed into place, and only then the plaintext removed. Safe to run again
   * after any interruption.
   */
  async encryptFile(lock: LockInfo, plain: string): Promise<FileResult> {
    this.writable(lock);
    await this.hooks.flush?.(plain);
    // From here the editor's saves wait, so no edit reaches the plain file after it is read.
    const held = this.hooks.hold?.(plain);
    try {
      const r = await this.encryptHeld(lock, plain, held);
      if (r.state !== 'encrypted') held?.release();
      return r;
    } catch (err) {
      held?.release();
      throw err;
    }
  }

  private async encryptHeld(lock: LockInfo, plain: string, held: { text(): string } | undefined): Promise<FileResult> {
    const { fault } = this.hooks;
    const hidden = this.hidden(lock);
    const rel = this.relPath(lock, plain);
    const before = await this.fs.stat(plain);
    if (before && before.size > MAX_FILE_BYTES) return { path: plain, state: 'failed', error: 'Files above 256 MB are not encrypted.' };
    const bytes = await this.fs.readBinary(plain);
    fault?.('read', plain);
    const hash = await sha256Hex(bytes);
    const existing = hidden ? [...this.headers].find(([d, h]) => h.path === rel && this.lockOf(d)?.id === lock.id)?.[0] : this.vault.get(encryptedPath(plain)) ? encryptedPath(plain) : undefined;
    if (existing) {
      // An earlier run stopped after the rename: finish it when the ciphertext matches.
      let same = false;
      try {
        const r = await this.crypto.decrypt(lock.id, await this.fs.readBinary(existing));
        same = r.header.path === rel && (await sha256Hex(r.data)) === hash;
      } catch {
        same = false;
      }
      if (!same) return { path: plain, state: 'failed', error: `Both "${plain}" and "${existing}" exist and differ. Nothing was removed.` };
      await this.removePlain(plain, existing, before, held, bytes);
      return { path: plain, state: 'encrypted', to: existing };
    }
    const target = hidden ? joinPath(lock.root, `${randomId()}.age`) : encryptedPath(plain);
    const header: HeaderInput = { id: randomId(), seq: 1, path: rel };
    const part = partialPath(target);
    const ct = await this.encrypted(lock, header, bytes);
    await this.fs.writeBinary(part, this.own(ct));
    fault?.('write', plain);
    const back = await this.fs.readBinary(part);
    fault?.('readback', plain);
    if (!(await this.crypto.verify(lock.id, back, hash, header))) {
      await this.fs.remove(part).catch(() => {});
      return { path: plain, state: 'failed', error: 'The encrypted copy did not read back correctly. The original is untouched.' };
    }
    fault?.('verify', plain);
    await this.fs.rename(part, target);
    const stat = await this.fs.stat(target);
    if (stat) this.vault.applyExternalChanges([{ type: 'create', path: target, stat }]);
    this.headers.set(target, { v: 1, lock: lock.lockFile.lock, ...header });
    await this.records.setSeq(header.id, 1).catch(() => {});
    fault?.('rename', plain);
    try {
      await this.removePlain(plain, target, before, held, bytes);
    } catch (err) {
      // The plain file changed meanwhile: the new ciphertext is stale. Take it away so a retry starts clean.
      if (this.vault.exists(plain)) await this.vault.delete(target, 'permanent').catch(() => {});
      this.headers.delete(target);
      throw err;
    }
    this.bump();
    return { path: plain, state: 'encrypted', to: target };
  }

  private async removePlain(plain: string, target: string, before: { mtime: number; size: number } | null, held?: { text(): string }, bytes?: Uint8Array): Promise<void> {
    const now = await this.fs.stat(plain);
    if (before && now && (now.mtime !== before.mtime || now.size !== before.size)) throw new Error(`"${plain}" changed while it was being encrypted. Run the command again.`);
    // Edits typed while the file was converted are in the held editor only: encrypt them too.
    let last = held && bytes ? new TextDecoder().decode(bytes) : '';
    const catchUp = async () => {
      if (!held || held.text() === last) return;
      last = held.text();
      await this.writeText(target, last);
    };
    await catchUp();
    await this.hooks.moved?.(plain, target, 'encrypt');
    await catchUp();
    // Permanent: the system or vault trash would keep a plaintext copy.
    await this.vault.delete(plain, 'permanent');
    this.hooks.fault?.('remove', plain);
  }

  /** Writes the plaintext of an encrypted file back beside it and removes the ciphertext. Never overwrites. */
  async decryptFile(lock: LockInfo, enc: string): Promise<FileResult> {
    const { fault } = this.hooks;
    await this.hooks.flush?.(enc);
    let r;
    try {
      r = await this.decryptKnown(lock, enc);
    } catch (err) {
      return { path: enc, state: 'failed', error: `${(err as Error).message} It was left encrypted.` };
    }
    fault?.('read', enc);
    const { header, data } = r;
    let target: string;
    if (this.hidden(lock)) {
      target = joinPath(lock.root, header.path);
      if (!isSafeLockPath(header.path) || !isInside(target, lock.root) || target === lock.root) return { path: enc, state: 'failed', error: 'The file names a place outside its folder. It was left encrypted.' };
    } else target = plainPath(enc);
    const hash = await sha256Hex(data);
    const existing = await this.fs.stat(target);
    if (existing) {
      const same = existing.type === 'file' && (await sha256Hex(await this.fs.readBinary(target))) === hash;
      if (!same) return { path: enc, state: 'failed', error: `"${target}" already exists with other content. Nothing was overwritten.` };
    } else {
      const part = partialPath(target);
      // The one plaintext write the service makes inside a lock: the user asked to remove encryption.
      ownPlain(this.fs).add(part);
      try {
        await this.fs.writeBinary(part, data);
      } finally {
        ownPlain(this.fs).delete(part);
      }
      fault?.('write', enc);
      const back = await this.fs.readBinary(part);
      fault?.('readback', enc);
      if ((await sha256Hex(back)) !== hash) {
        await this.fs.remove(part).catch(() => {});
        return { path: enc, state: 'failed', error: 'The decrypted copy did not read back correctly. The encrypted file is untouched.' };
      }
      fault?.('verify', enc);
      await this.fs.rename(part, target);
      const stat = await this.fs.stat(target);
      if (stat) this.vault.applyExternalChanges([{ type: 'create', path: target, stat }]);
      fault?.('rename', enc);
    }
    await this.hooks.moved?.(enc, target, 'decrypt');
    await this.vault.delete(enc, 'permanent');
    this.headers.delete(enc);
    fault?.('remove', enc);
    this.bump();
    return { path: enc, state: 'decrypted', to: target };
  }

  /** The nearest folder lock above `path` (not a note's own lock). */
  private folderLockAbove(path: string): LockInfo | undefined {
    for (let d = dirname(path); ; d = dirname(d)) {
      const l = this.locks.get(folderId(d));
      if (l) return l;
      if (!d) return undefined;
    }
  }

  /**
   * The vault's write guard (`Vault.guard`): nothing unencrypted lands inside a lock. Inside an
   * unlocked lock a write or move is encrypted on the way in; inside a locked one it is refused.
   * Ciphertext passes, so the service's own writes and copied encrypted files go through.
   */
  private guard(op: 'create' | 'modify' | 'rename' | 'folder' | 'restore', path: string, data?: string | Uint8Array, from?: string): Promise<VaultEntry | undefined> | undefined {
    if (op === 'rename' && this.passing.has(`${from}\0${path}`)) return undefined;
    // A write may look outside every lock and reach one through a symlink, which only the main process can see.
    if (!this.rootsAcked()) return this.sendLockRoots().then(() => this.guard(op, path, data, from));
    if ((op === 'create' || op === 'modify') && isCiphertext(data)) return undefined;
    // Every spelling of a folder inside a lock (case, Unicode form, trailing dots) is that folder.
    const target = canonicalPath(this.vault, path, op !== 'rename');
    // Pinned locks are known only after the first search, so every write waits for it.
    if (!this.found) return this.firstSearch(op === 'folder' ? joinPath(target, 'x') : target).then(() => this.guard(op, path, data, from));
    if (!this.locks.size) return undefined;
    try {
      return this.decide(op, target, data, from, path);
    } catch (err) {
      return Promise.reject(err);
    }
  }

  /**
   * Wraps the write methods of the storage shared with the vault, so code that writes below Vault
   * cannot put plaintext in a lock either. It only refuses: encrypting stays with `vault.guard`.
   * Inside a lock a dot name passes only when it is one of the lock's own files; writes marked
   * `writeFromOutside` pass and are flagged.
   */
  private guardStorage(): () => void {
    type W = (...a: any[]) => Promise<any>; // eslint-disable-line @typescript-eslint/no-explicit-any
    const fs = this.fs as unknown as Record<'writeText' | 'writeBinary' | 'rename' | 'mkdir' | 'readBinary', W>;
    const keys = ['writeText', 'writeBinary', 'rename', 'mkdir'] as const;
    const saved = keys.map((k) => [k, Object.prototype.hasOwnProperty.call(fs, k), fs[k]] as const);
    const orig = Object.fromEntries(keys.map((k) => [k, fs[k].bind(fs)])) as Record<(typeof keys)[number], W>;
    fs.writeText = async (path: string, data: string, opts?: unknown) => {
      await this.beforeStorage(path);
      this.storageWrite(path, data);
      return orig.writeText(path, data, opts);
    };
    fs.writeBinary = async (path: string, data: Uint8Array) => {
      await this.beforeStorage(path);
      this.storageWrite(path, data);
      return orig.writeBinary(path, data);
    };
    fs.rename = async (from: string, to: string) => {
      await this.beforeStorage(to, false);
      await this.storageRename(from, to);
      return orig.rename(from, to);
    };
    fs.mkdir = async (path: string) => {
      await this.beforeStorage(joinPath(path, 'x'));
      this.storageFolder(path);
      return orig.mkdir(path);
    };
    return () => {
      for (const [k, own, f] of saved) {
        if (own) fs[k] = f;
        else delete (fs as Partial<typeof fs>)[k];
      }
    };
  }

  /**
   * Before the first search for locks has finished. The probe for lock files near `at` rejects on
   * any disk error but "not found", so a lock that cannot be checked refuses the write.
   */
  private async firstSearch(at: string): Promise<void> {
    await lockFileNear(this.fs, at);
    await (this.discovery ?? this.discover());
  }

  /** A storage write waits for the first search for locks and for the main process to hold the list. */
  private async beforeStorage(path: string, leaf = true): Promise<void> {
    if (!this.found && !VAULT_DOT.test(normalizePath(path))) await this.firstSearch(canonicalPath(this.vault, path, leaf));
    if (!this.rootsAcked()) await this.sendLockRoots();
  }

  /** A lock's own files: its lock file, key file and the key file's backup, directly in a folder lock. */
  private ownFile(lock: LockInfo, at: string): boolean {
    return ownPlain(this.fs).has(at) || (lock.kind === 'folder' && dirname(at) === lock.root && [LOCK_FILE, KEY_FILE, `${KEY_FILE}.previous`].includes(basename(at)));
  }

  private storageLock(path: string, leaf = true): LockInfo | undefined {
    const at = canonicalPath(this.vault, path, leaf);
    return isEncrypted(at) ? this.lockOf(at) : this.folderLockAbove(at);
  }

  private refusal(lock: LockInfo): EncryptionError {
    return this.isUnlocked(lock.id) ? new EncryptionError('wrong-key', `“${lock.root.split('/').pop() || 'Vault'}” is encrypted: Tessera does not write unencrypted files into a locked folder. Save through the vault to encrypt.`) : noPlain(lock);
  }

  private storageWrite(path: string, data: string | Uint8Array): void {
    const p = normalizePath(path);
    if (!this.locks.size || VAULT_DOT.test(p) || isCiphertext(data) || isFromOutside(this.fs, p)) return;
    const at = canonicalPath(this.vault, p);
    const lock = isEncrypted(at) ? this.lockOf(at) : this.folderLockAbove(at);
    if (!lock || this.ownFile(lock, at)) return;
    // A plain file already inside (flagged) may be saved while its lock is unlocked.
    const e = this.vault.get(at);
    if (e && !e.isFolder && !isEncrypted(e.path) && this.isUnlocked(lock.id)) return;
    throw this.refusal(lock);
  }

  private async storageRename(from: string, to: string): Promise<void> {
    const a = normalizePath(from);
    const b = normalizePath(to);
    if (!this.locks.size || VAULT_DOT.test(b)) return;
    const toLock = this.storageLock(b, false);
    if (!toLock || this.storageLock(a)?.id === toLock.id) return;
    const st = await this.fs.stat(a);
    if (st?.type === 'file' && isCiphertext(await this.fs.readBinary(a))) return;
    throw this.refusal(toLock);
  }

  private storageFolder(path: string): void {
    const p = normalizePath(path);
    if (!this.locks.size || !p || p.startsWith('.')) return;
    const at = canonicalPath(this.vault, p);
    const lock = this.folderLockAbove(joinPath(at, 'x'));
    if (!lock || lock.root === at || this.vault.get(at)?.isFolder || this.decrypting.has(lock.id)) return;
    if (this.hidden(lock)) throw new EncryptionError('wrong-key', `“${lock.root.split('/').pop() || 'Vault'}” hides its file names, so Tessera makes no folders inside it.`);
    if (!this.isUnlocked(lock.id)) throw noPlain(lock);
  }

  /**
   * Runs the guard on `target`, the vault's own spelling of `asked`. A write the guard lets through
   * must land where the guard looked, so inside a lock it is made again at `target`.
   */
  private decide(op: 'create' | 'modify' | 'rename' | 'folder' | 'restore', target: string, data: string | Uint8Array | undefined, from: string | undefined, asked: string): Promise<VaultEntry | undefined> | undefined {
    const r = this.guardNow(op, target, data, from, asked);
    if (r !== undefined || target === asked || op === 'folder') return r;
    if (!this.storageLock(target, op !== 'rename')) return undefined;
    if (op === 'create') return this.vault.create(target, data ?? '');
    if (op === 'modify') return this.vault.modify(target, data ?? '');
    if (op === 'rename') return this.vault.rename(from!, target);
    return this.vault.restoreTrash(from!, target).then(() => this.vault.get(target));
  }

  private guardNow(op: 'create' | 'modify' | 'rename' | 'folder' | 'restore', path: string, data: string | Uint8Array | undefined, from: string | undefined, asked: string): Promise<VaultEntry | undefined> | undefined {
    if (op === 'folder') return this.guardFolder(path, asked);
    if (op === 'rename') return this.guardRename(from!, path);
    if (op === 'restore') return this.guardRestore(from!, path);
    return this.guardWrite(op, path, data ?? '');
  }

  /** A file restored from the vault trash into a lock: ciphertext goes back as it is; plain text is encrypted, or refused while locked. */
  private async guardRestore(recovery: string, path: string): Promise<VaultEntry | undefined> {
    const lock = isEncrypted(path) ? this.lockOf(path) : this.folderLockAbove(path);
    if (!lock) return undefined;
    const data = await this.fs.readBinary(recovery);
    if (isCiphertext(data)) return undefined;
    if (!this.isUnlocked(lock.id)) throw noPlain(lock);
    this.writable(lock);
    const target = await this.createText(isEncrypted(path) ? plainPath(path) : path, data);
    await this.fs.remove(recovery);
    return this.vault.get(target);
  }

  private guardWrite(op: 'create' | 'modify', path: string, data: string | Uint8Array): Promise<VaultEntry> | undefined {
    if (isCiphertext(data)) return undefined;
    const exists = this.vault.exists(path);
    if (isEncrypted(path)) {
      const lock = this.lockOf(path);
      if (!lock) return undefined;
      if (!this.isUnlocked(lock.id)) throw noPlain(lock);
      if (exists) return this.writeText(path, data).then(() => this.vault.get(path)!);
      return this.createText(plainPath(path), data).then((p) => this.vault.get(p)!);
    }
    const lock = this.folderLockAbove(path);
    if (!lock) return undefined;
    // A plain file already inside stays plain and flagged when edited in Tessera, and is not
    // rewritten while its folder is locked. A new file is never plain.
    if (op === 'modify' && exists) {
      if (!this.isUnlocked(lock.id)) throw noPlain(lock);
      return undefined;
    }
    const twin = this.twinOf(lock, path);
    if (twin && op === 'create') return Promise.resolve(twin);
    if (!this.isUnlocked(lock.id)) throw noPlain(lock);
    if (twin) return this.writeText(twin.path, data).then(() => twin);
    return this.createText(path, data).then((p) => this.vault.get(p)!);
  }

  /** The encrypted file that is the note at plain path `path`, if one exists. */
  private twinOf(lock: LockInfo, path: string): VaultEntry | undefined {
    if (!this.hidden(lock)) return this.vault.get(encryptedPath(path));
    const rel = this.relPath(lock, path);
    const disk = [...this.headers].find(([d, h]) => h.path === rel && this.lockOf(d)?.id === lock.id)?.[0];
    return disk ? this.vault.get(disk) : undefined;
  }

  /**
   * Inside a locked lock nothing is created. With hidden names a subfolder exists only in the paths
   * inside the headers, so the request returns the lock folder and the notes made "in" it sit flat.
   */
  private guardFolder(path: string, asked = path): Promise<VaultEntry> | undefined {
    const lock = this.folderLockAbove(joinPath(path, 'x'));
    if (!lock || lock.root === path) return undefined;
    if (!this.isUnlocked(lock.id)) throw noPlain(lock);
    if (this.hidden(lock)) return Promise.resolve(this.vault.get(lock.root)!);
    // Another spelling of a folder inside: make it under the lock folder's own spelling.
    return path === asked ? undefined : this.vault.createFolder(path);
  }

  private guardRename(from: string, to: string): Promise<VaultEntry> | undefined {
    const entry = this.vault.get(from);
    if (!entry) return undefined;
    const toLock = this.folderLockAbove(to);
    const ownRoot = entry.isFolder ? this.folderLock(from) : isEncrypted(from) ? this.locks.get(noteId(from)) : undefined;
    if (ownRoot) {
      if (toLock && toLock.id !== ownRoot.id) throw new EncryptionError('wrong-key', 'A locked folder or note cannot move into another locked folder.');
      if (!entry.isFolder && !isEncrypted(to)) throw new EncryptionError('wrong-key', 'An encrypted note keeps its .age ending. Use Remove encryption to turn it back into a plain note.');
      return undefined;
    }
    const fromLock = this.folderLockAbove(from);
    if (entry.isFolder) {
      const files = [...this.vault.all()].filter((e) => !e.isFolder && isInside(e.path, from));
      const holdsLocks = [...this.locks.values()].some((l) => isInside(l.root, from));
      if (fromLock && fromLock.id === toLock?.id) return undefined;
      if (fromLock && files.some((e) => isEncrypted(e.path))) throw new EncryptionError('wrong-key', 'Encrypted files stay inside their locked folder. Remove the lock first to move them out.');
      if (!toLock) return undefined;
      if (holdsLocks || files.some((e) => isEncrypted(e.path))) throw new EncryptionError('wrong-key', 'A folder with encrypted files cannot move into another locked folder.');
      if (!this.isUnlocked(toLock.id)) throw noPlain(toLock);
      return this.moveFolderInto(from, to, toLock, files);
    }
    if (isEncrypted(from)) {
      const lock = this.lockOf(from);
      if (!lock) return undefined;
      if (lock.kind === 'folder' && toLock?.id !== lock.id) throw new EncryptionError('wrong-key', 'Encrypted files stay inside their locked folder. Remove encryption first to move one out.');
      if (lock.kind === 'note') return toLock ? Promise.reject(new EncryptionError('wrong-key', 'A copy of a locked note cannot move into a locked folder.')) : undefined;
      if (this.hidden(lock)) {
        if (!this.isUnlocked(lock.id)) throw noPlain(lock);
        return this.renameHidden(from, to, lock);
      }
      // Dropping ".age" from the name must not turn ciphertext into a "plain" file to encrypt again.
      return this.renameEncrypted(from, isEncrypted(to) ? to : encryptedPath(to), lock);
    }
    if (!toLock || toLock.id === fromLock?.id) return undefined;
    if (!this.isUnlocked(toLock.id)) throw noPlain(toLock);
    return this.importFile(from, to, toLock);
  }

  /** Renames under the guard's own permission, then brings the header's path up to date. */
  private async renameEncrypted(from: string, to: string, lock: LockInfo): Promise<VaultEntry> {
    const key = `${from}\0${to}`;
    this.passing.add(key);
    let e: VaultEntry;
    try {
      e = await this.vault.rename(from, to);
    } finally {
      this.passing.delete(key);
    }
    this.known.delete(from);
    const h = this.headers.get(from);
    this.headers.delete(from);
    if (h) this.headers.set(e.path, h);
    if (this.isUnlocked(lock.id)) await this.rewriteHeader(e.path, lock, this.relPath(lock, plainPath(e.path)));
    else this.ownRenames.add(e.path);
    return e;
  }

  /** A hidden-names file keeps its random disk name; only the name inside its header changes. */
  private async renameHidden(from: string, to: string, lock: LockInfo): Promise<VaultEntry> {
    const old = this.headers.get(from)?.path ?? '';
    let rel = this.relPath(lock, plainPath(to));
    if (!/\.[^./]+$/.test(basename(rel))) rel += /(\.[^./]+)$/.exec(old)?.[1] ?? '';
    await this.rewriteHeader(from, lock, rel);
    this.bump();
    return this.vault.get(from)!;
  }

  private async rewriteHeader(path: string, lock: LockInfo, rel: string): Promise<void> {
    this.writable(lock);
    const { header, data } = await this.decryptKnown(lock, path);
    if (header.path === rel) return;
    await this.writeBytes(path, lock, { id: header.id, seq: header.seq + 1, path: rel }, data);
  }

  /** Moves a plain file into an unlocked lock as ciphertext; the plain file is then deleted. */
  private async importFile(from: string, to: string, lock: LockInfo): Promise<VaultEntry> {
    await this.hooks.flush?.(from);
    const held = this.hooks.hold?.(from);
    try {
      const data = await this.fs.readBinary(from);
      const target = await this.createText(isEncrypted(to) ? plainPath(to) : to, data);
      if (held && held.text() !== new TextDecoder().decode(data)) await this.writeText(target, held.text());
      await this.hooks.moved?.(from, target, 'encrypt');
      if (held && held.text() !== new TextDecoder().decode(data)) await this.writeText(target, held.text());
      // Permanent: a moved file leaves no copy in a trash folder.
      await this.vault.delete(from, 'permanent');
      return this.vault.get(target)!;
    } catch (err) {
      held?.release();
      throw err;
    }
  }

  private async moveFolderInto(from: string, to: string, lock: LockInfo, files: VaultEntry[]): Promise<VaultEntry> {
    for (const f of files) await this.importFile(f.path, to + f.path.slice(from.length), lock);
    await this.vault.delete(from, 'permanent');
    return this.vault.get(to) ?? this.vault.get(lock.root)!;
  }

  /** Removes `.partial` files an interrupted run left in the lock's folders. */
  async cleanPartials(lock: LockInfo): Promise<number> {
    const folders = lock.kind === 'folder' ? [lock.root, ...this.vault.folders().map((f) => f.path).filter((p) => isInside(p, lock.root) && p !== lock.root)] : [dirname(lock.root)];
    let n = 0;
    for (const f of folders) {
      for (const e of await this.fs.list(f).catch(() => [])) {
        const name = basename(e.path);
        if (!name.startsWith('.') || !name.endsWith('.partial') || e.stat.type !== 'file') continue;
        if (lock.kind === 'note' && name !== basename(partialPath(lock.root)) && name !== basename(partialPath(plainPath(lock.root)))) continue;
        await this.fs.remove(e.path);
        n++;
      }
    }
    return n;
  }

  /** Encrypts every plaintext file of a folder lock. Resumes an interrupted run. */
  async encryptAll(lock: LockInfo, opts: BulkOptions = {}): Promise<FileResult[]> {
    await this.cleanPartials(lock);
    if (this.hidden(lock)) await this.loadHeaders(lock);
    const results = await this.runBulk(this.unencrypted(lock), (p) => this.encryptFile(lock, p), opts);
    if (this.hidden(lock)) await this.removeEmptyFolders(lock);
    return results;
  }

  /** With hidden names the files sit flat in the lock folder; subfolders left empty would still show their names. */
  private async removeEmptyFolders(lock: LockInfo): Promise<void> {
    const inner = this.vault
      .folders()
      .map((f) => f.path)
      .filter((p) => p !== lock.root && isInside(p, lock.root))
      .sort((a, b) => b.length - a.length);
    for (const f of inner) {
      const left = await this.fs.list(f).catch(() => null);
      if (left && !left.length) await this.vault.delete(f, 'permanent').catch((err) => console.warn('removing an empty folder failed', err));
    }
  }

  /** Removes encryption from every file of a lock, then the lock files. */
  async decryptAll(lock: LockInfo, opts: BulkOptions = {}): Promise<FileResult[]> {
    await this.cleanPartials(lock);
    const todo = this.filesOf(lock).filter(isEncrypted);
    this.decrypting.add(lock.id);
    let results: FileResult[];
    try {
      results = await this.runBulk(todo, (p) => this.decryptFile(lock, p), opts);
    } finally {
      this.decrypting.delete(lock.id);
    }
    if (!opts.signal?.aborted && results.every((r) => r.state !== 'failed') && !this.filesOf(lock).some(isEncrypted)) await this.removeLock(lock);
    return results;
  }

  private async removeLock(lock: LockInfo): Promise<void> {
    // The lock file goes first, the key file last, mirroring `createLock`.
    await this.fs.remove(lock.files.lock).catch(() => {});
    await this.fs.remove(lock.files.key).catch(() => {});
    await this.crypto.lock(lock.id);
    await this.forget(lock);
    this.locks.delete(lock.id);
    this.announced.delete(lock.id);
    this.markUnlocked(lock.id, false);
    await this.tell('remove', lock.kind, lock.root);
  }

  /** Forgets this device's pin, after the user removed a lock on purpose. */
  async forget(lock: LockInfo): Promise<void> {
    await this.records.setPin(lock.lockFile.lock, { pin: '', generation: 0, root: '' }).catch(() => {});
  }

  private async runBulk(todo: string[], one: (p: string) => Promise<FileResult>, opts: BulkOptions): Promise<FileResult[]> {
    const results: FileResult[] = [];
    let i = 0;
    let done = 0;
    opts.onProgress?.({ done, total: todo.length });
    const worker = async () => {
      while (i < todo.length && !opts.signal?.aborted) {
        const p = todo[i++];
        try {
          results.push(await one(p));
        } catch (err) {
          results.push({ path: p, state: 'failed', error: err instanceof Error ? err.message : String(err) });
        }
        opts.onProgress?.({ done: ++done, total: todo.length, current: p });
      }
    };
    await Promise.all(Array.from({ length: Math.max(1, opts.concurrency ?? 4) }, worker));
    for (const p of todo.slice(i)) results.push({ path: p, state: 'skipped' });
    return results;
  }
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

function displayNameOf(path: string): string {
  return basename(plainPath(path)).replace(/\.(md|markdown)$/i, '');
}
