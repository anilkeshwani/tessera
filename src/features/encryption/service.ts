import { createSignal, type Accessor } from 'solid-js';
import type { VaultFS } from '@/core/fs/VaultFS';
import { basename, dirname, isInside, joinPath } from '@/core/path';
import type { Vault } from '@/core/vault';
import type { CryptoApi, HeaderInput, UnlockInfo } from './cryptoCore';
import { EncryptionError, type FileHeader, sha256Hex, isSafeLockPath, LOCK_FILE, type LockFile, type NamesMode, parseLockFile, randomId, serializeLockFile } from './lockFormat';
import { encryptedPath, folderLockFiles, isEncrypted, noteLockFiles, partialPath, plainPath } from './paths';

export interface LockInfo {
  /** `folder:<path>` or `note:<encrypted path>`. */
  id: string;
  kind: 'folder' | 'note';
  root: string;
  files: { lock: string; key: string };
  lockFile: LockFile;
  /** A lock this device has unlocked before whose lock files are gone. It stays locked. */
  missing?: boolean;
}

export type Step = 'read' | 'write' | 'readback' | 'verify' | 'rename' | 'remove';

/** Per-device state kept outside the vault (IndexedDB in the app, memory in tests). */
export interface DeviceRecords {
  pin(uid: string): Promise<{ pin: string; generation: number; root: string } | undefined>;
  setPin(uid: string, value: { pin: string; generation: number; root: string }): Promise<void>;
  pins(): Promise<{ uid: string; root: string }[]>;
  seq(fileId: string): Promise<number | undefined>;
  setSeq(fileId: string, seq: number): Promise<void>;
}

export function memoryRecords(): DeviceRecords {
  const pins = new Map<string, { pin: string; generation: number; root: string }>();
  const seqs = new Map<string, number>();
  return {
    pin: async (uid) => pins.get(uid),
    setPin: async (uid, v) => void pins.set(uid, v),
    pins: async () => [...pins].map(([uid, v]) => ({ uid, root: v.root })),
    seq: async (id) => seqs.get(id),
    setSeq: async (id, n) => void seqs.set(id, n),
  };
}

export interface ServiceHooks {
  /** Saves any open editor of `path`, so the bytes read next are the latest. */
  flush?(path: string): Promise<void>;
  /** Runs after `to` is verified and before `from` is removed: move open tabs, purge caches. */
  moved?(from: string, to: string, direction: 'encrypt' | 'decrypt'): Promise<void>;
  /** Failure injection for tests: throw to simulate a crash after `step`. */
  fault?(step: Step, path: string): void;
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
  kind: 'moved' | 'rollback' | 'other-lock' | 'retired';
  message: string;
}

export const MAX_FILE_BYTES = 256 * 1024 * 1024;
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

  constructor(
    readonly fs: VaultFS,
    readonly vault: Vault,
    readonly crypto: CryptoApi,
    readonly hooks: ServiceHooks = {},
    readonly records: DeviceRecords = memoryRecords(),
    /** Encrypts to public recipients on this thread; without it every save goes through the worker. */
    readonly local?: (header: FileHeader, data: Uint8Array, recipients: string[]) => Promise<Uint8Array>,
  ) {
    [this.unlockedSet, this.setUnlocked] = createSignal<ReadonlySet<string>>(new Set(), { equals: false });
    const [v, setV] = createSignal(0);
    this.versionSig = v;
    this.bump = () => setV((n) => n + 1);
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
      const own = this.locks.get(noteId(path));
      if (own) return own;
    }
    for (let d = dirname(path); ; d = dirname(d)) {
      const l = this.locks.get(folderId(d));
      if (l) return l;
      if (!d) return undefined;
    }
  }

  folderLock(folder: string): LockInfo | undefined {
    return this.locks.get(folderId(folder));
  }

  /**
   * Finds every lock from the encrypted files in the vault, the folders this device pinned and
   * `knownFolders`. One directory listing per folder involved.
   */
  async discover(knownFolders: string[] = []): Promise<void> {
    const dirs = new Set<string>();
    const addChain = (d: string) => {
      for (;;) {
        dirs.add(d);
        if (!d) break;
        d = dirname(d);
      }
    };
    const pinned = await this.records.pins().catch(() => []);
    for (const e of this.vault.files()) if (isEncrypted(e.path)) addChain(dirname(e.path));
    for (const f of [...knownFolders, ...pinned.map((p) => p.root)]) if (this.vault.get(f)?.isFolder) addChain(f);
    const found = new Map<string, LockInfo>();
    await Promise.all(
      [...dirs].map(async (dir) => {
        let entries;
        try {
          entries = await this.fs.list(dir);
        } catch {
          return;
        }
        for (const e of entries) {
          const name = basename(e.path);
          if (name === LOCK_FILE) {
            const info = await this.readLock('folder', dir);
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
    this.locks.clear();
    for (const [id, l] of found) this.locks.set(id, l);
    this.setUnlocked(new Set([...this.unlockedSet()].filter((id) => found.has(id))));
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
  async createLock(kind: 'folder' | 'note', root: string, password: string, opts: { hint: string; names: NamesMode; logN?: number }): Promise<{ lock: LockInfo; recoveryKey: string }> {
    const id = kind === 'folder' ? folderId(root) : noteId(root);
    if (this.locks.has(id)) throw new Error('This item is already locked.');
    if (kind === 'folder' && (this.lockOf(joinPath(root, 'x')) || [...this.locks.values()].some((l) => l.kind === 'folder' && isInside(l.root, root)))) throw new Error('Locked folders cannot be nested.');
    const files = kind === 'folder' ? folderLockFiles(root) : noteLockFiles(root);
    const made = await this.crypto.create(id, password, { ...opts, names: kind === 'note' ? 'visible' : opts.names });
    // The key file goes first: a lock file without it would advertise a lock nobody can open.
    await this.fs.writeText(files.key, made.keyFile);
    await this.fs.writeText(files.lock, serializeLockFile(made.lockFile));
    const lock: LockInfo = { id, kind, root, files, lockFile: made.lockFile };
    this.locks.set(id, lock);
    await this.pin(lock, made.info);
    this.markUnlocked(id, true);
    return { lock, recoveryKey: made.recoveryKey };
  }

  private markUnlocked(id: string, on: boolean): void {
    if (on) void this.crypto.recipients(id).then((r) => this.recipients.set(id, r), () => this.recipients.delete(id));
    else this.recipients.delete(id);
    const next = new Set(this.unlockedSet());
    if (on) next.add(id);
    else next.delete(id);
    this.setUnlocked(next);
    this.bump();
  }

  private async pin(lock: LockInfo, info: UnlockInfo): Promise<string[]> {
    const warnings: string[] = [];
    const prev = await this.records.pin(info.uid).catch(() => undefined);
    if (prev && !info.knownPins.includes(prev.pin)) warnings.push('The keys of this lock changed since this device last unlocked it, and the old key is not among its retired keys. Someone may have replaced the lock files. Check before you save anything here.');
    if (prev && info.generation < prev.generation) warnings.push('This lock is older than the one this device last unlocked. Its key file may have been rolled back.');
    if (info.uid !== lock.lockFile.lock || info.names !== lock.lockFile.names) warnings.push('The lock file does not match its key file. Tessera uses the key file.');
    await this.records.setPin(info.uid, { pin: info.pin, generation: Math.max(info.generation, prev?.generation ?? 0), root: lock.kind === 'folder' ? lock.root : '' }).catch(() => {});
    return warnings;
  }

  /**
   * Unlocks with the password. Throws `EncryptionError` with kind `wrong-key` for a wrong password
   * and `damaged` for a bad key file. Returns warnings to show (changed keys, mismatched lock file).
   */
  async unlock(id: string, password: string): Promise<string[]> {
    const lock = this.need(id);
    if (lock.missing) throw new EncryptionError('damaged', 'The lock files of this folder are missing. Restore them from your sync history or backup, or decrypt with the recovery key outside Tessera.');
    const keyFile = await this.fs.readText(lock.files.key).catch(() => {
      throw new EncryptionError('damaged', 'The key file of this lock is missing.');
    });
    const info = await this.crypto.unlock(id, keyFile, password);
    return this.afterUnlock(lock, info);
  }

  async unlockWithRecovery(id: string, recoveryKey: string): Promise<string[]> {
    const lock = this.need(id);
    const info = await this.crypto.unlockWithRecovery(id, lock.lockFile, recoveryKey);
    return this.afterUnlock(lock, info);
  }

  private async afterUnlock(lock: LockInfo, info: UnlockInfo): Promise<string[]> {
    const warnings = await this.pin(lock, info);
    if (info.names !== lock.lockFile.names) lock.lockFile = { ...lock.lockFile, names: info.names };
    if (this.hidden(lock)) await this.loadHeaders(lock);
    this.markUnlocked(lock.id, true);
    return warnings;
  }

  /** Writes a new key file for an unlocked lock. Files stay as they are; old passwords are not revoked. */
  async changePassword(id: string, password: string): Promise<void> {
    const lock = this.need(id);
    if (!this.isUnlocked(id)) throw new EncryptionError('wrong-key', 'Unlock this item first.');
    await this.fs.writeText(lock.files.key, await this.crypto.rewrap(id, password));
  }

  /**
   * New password, new lock and recovery keys, then every file re-encrypted. Resumable: files
   * still under a retired key are redone by `reencryptRetired`. Returns the new recovery key.
   */
  async changePasswordAndReencrypt(id: string, password: string, opts: BulkOptions = {}): Promise<{ recoveryKey: string; results: FileResult[] }> {
    const lock = this.need(id);
    if (!this.isUnlocked(id)) throw new EncryptionError('wrong-key', 'Unlock this item first.');
    const r = await this.crypto.rotate(id, password);
    await this.fs.writeText(lock.files.key, r.keyFile);
    lock.lockFile = { ...lock.lockFile, recoveryWrap: r.recoveryWrap };
    await this.fs.writeText(lock.files.lock, serializeLockFile(lock.lockFile));
    await this.crypto.commitRotation(id);
    this.recipients.set(id, await this.crypto.recipients(id));
    await this.pin(lock, r.info);
    return { recoveryKey: r.recoveryKey, results: await this.reencryptRetired(lock, opts) };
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
  async lock(id: string): Promise<void> {
    await this.crypto.lock(id);
    for (const p of [...this.known.keys()]) if (this.lockOf(p)?.id === id) this.known.delete(p);
    this.recipients.delete(id);
    for (const disk of [...this.headers.keys()]) if (this.lockOf(disk)?.id === id) this.headers.delete(disk);
    this.markUnlocked(id, false);
  }

  async lockAll(): Promise<void> {
    await this.crypto.lockAll();
    this.headers.clear();
    this.known.clear();
    this.recipients.clear();
    this.setUnlocked(new Set());
    this.bump();
  }

  /** A lock renamed with its folder or note: carries the key and the lock files along. */
  async renameRoot(oldPath: string, newPath: string): Promise<void> {
    for (const p of [...this.known.keys()]) if (isInside(p, oldPath)) this.known.delete(p);
    const moves: [string, string][] = [];
    for (const lock of [...this.locks.values()]) {
      if (!isInside(lock.root, oldPath)) continue;
      const root = newPath + lock.root.slice(oldPath.length);
      if (lock.kind === 'note' && lock.root === oldPath) {
        const next = noteLockFiles(root);
        for (const k of ['key', 'lock'] as const) await this.fs.rename(lock.files[k], next[k]).catch((err) => console.warn('moving lock file failed', err));
      }
      const nextId = lock.kind === 'folder' ? folderId(root) : noteId(root);
      moves.push([lock.id, nextId]);
      this.locks.delete(lock.id);
      this.locks.set(nextId, { ...lock, id: nextId, root, files: lock.kind === 'folder' ? folderLockFiles(root) : noteLockFiles(root) });
      if (lock.kind === 'folder') await this.records.setPin(lock.lockFile.lock, { ...((await this.records.pin(lock.lockFile.lock)) ?? { pin: '', generation: 0 }), root }).catch(() => {});
    }
    for (const [disk, h] of [...this.headers]) {
      if (!isInside(disk, oldPath)) continue;
      this.headers.delete(disk);
      this.headers.set(newPath + disk.slice(oldPath.length), h);
    }
    if (!moves.length) return;
    const set = new Set(this.unlockedSet());
    for (const [a, b] of moves) {
      await this.crypto.rename(a, b);
      const to = this.recipients.get(a);
      this.recipients.delete(a);
      if (to) this.recipients.set(b, to);
      if (set.delete(a)) set.add(b);
    }
    this.setUnlocked(set);
    this.bump();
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
    if (header.lock !== lock.lockFile.lock) notices.push({ kind: 'other-lock', message: 'This note was encrypted for another lock and copied or moved here outside Tessera.' });
    if (!this.hidden(lock) && header.path !== this.relPath(lock, plainPath(path))) notices.push({ kind: 'moved', message: `This note was saved as "${header.path}". It was renamed, moved or swapped outside Tessera.` });
    const seen = await this.records.seq(header.id).catch(() => undefined);
    if (seen !== undefined && header.seq < seen) notices.push({ kind: 'rollback', message: 'This is an older version of the note than this device has seen. It may have been rolled back.' });
    else await this.records.setSeq(header.id, header.seq).catch(() => {});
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
  async writeText(path: string, text: string): Promise<void> {
    const lock = this.lockOf(path);
    if (!lock) throw new EncryptionError('wrong-key', 'No lock covers this file.');
    let h = this.headers.get(path);
    if (!h) h = (await this.decryptKnown(lock, path)).header;
    const rel = this.hidden(lock) ? h.path : this.relPath(lock, plainPath(path));
    const header = { id: h.id, seq: h.seq + 1, path: rel };
    const data = new TextEncoder().encode(text);
    const to = this.recipients.get(lock.id);
    const ct = to && this.local ? await this.local({ v: 1, lock: lock.lockFile.lock, ...header }, data, to) : await this.crypto.encrypt(lock.id, header, data);
    await this.commit(path, lock, header, ct, text);
  }

  private async writeBytes(path: string, lock: LockInfo, header: HeaderInput, data: Uint8Array): Promise<void> {
    await this.commit(path, lock, header, await this.crypto.encrypt(lock.id, header, data));
  }

  private async commit(path: string, lock: LockInfo, header: HeaderInput, ct: Uint8Array, text?: string): Promise<void> {
    await this.vault.modify(path, ct);
    this.headers.set(path, { v: 1, lock: lock.lockFile.lock, ...header });
    if (text === undefined) this.known.delete(path);
    else this.known.set(path, { ct, text });
    await this.records.setSeq(header.id, header.seq).catch(() => {});
  }

  /** Writes a new encrypted note (a conflict copy or a new note) without overwriting anything. */
  async createText(plain: string, text: string): Promise<string> {
    const lock = this.lockOf(plain);
    if (!lock || lock.kind !== 'folder') throw new EncryptionError('wrong-key', 'No folder lock covers this place.');
    const hidden = this.hidden(lock);
    let target = hidden ? joinPath(lock.root, `${randomId()}.age`) : encryptedPath(plain);
    if (!hidden) for (let i = 2; this.vault.findCaseInsensitive(target); i++) target = encryptedPath(plain.replace(/(\.[^./]+)?$/, ` ${i}$1`));
    const header: HeaderInput = { id: randomId(), seq: 1, path: hidden ? this.relPath(lock, plain) : this.relPath(lock, plainPath(target)) };
    const ct = await this.crypto.encrypt(lock.id, header, new TextEncoder().encode(text));
    await this.vault.create(target, ct);
    this.headers.set(target, { v: 1, lock: lock.lockFile.lock, ...header });
    this.bump();
    return target;
  }

  /**
   * Encrypts one plaintext file under `lock`, crash-safe: ciphertext to a hidden `.partial`, read
   * back and verified, renamed into place, and only then the plaintext removed. Safe to run again
   * after any interruption.
   */
  async encryptFile(lock: LockInfo, plain: string): Promise<FileResult> {
    const { fault } = this.hooks;
    const hidden = this.hidden(lock);
    const rel = this.relPath(lock, plain);
    await this.hooks.flush?.(plain);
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
      await this.removePlain(plain, existing, before);
      return { path: plain, state: 'encrypted', to: existing };
    }
    const target = hidden ? joinPath(lock.root, `${randomId()}.age`) : encryptedPath(plain);
    const header: HeaderInput = { id: randomId(), seq: 1, path: rel };
    const part = partialPath(target);
    const ct = await this.crypto.encrypt(lock.id, header, bytes);
    await this.fs.writeBinary(part, ct);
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
      await this.removePlain(plain, target, before);
    } catch (err) {
      // The plain file changed meanwhile: the new ciphertext is stale. Take it away so a retry starts clean.
      if (this.vault.exists(plain)) await this.vault.delete(target, 'permanent').catch(() => {});
      this.headers.delete(target);
      throw err;
    }
    this.bump();
    return { path: plain, state: 'encrypted', to: target };
  }

  private async removePlain(plain: string, target: string, before: { mtime: number; size: number } | null): Promise<void> {
    const now = await this.fs.stat(plain);
    if (before && now && (now.mtime !== before.mtime || now.size !== before.size)) throw new Error(`"${plain}" changed while it was being encrypted. Run the command again.`);
    await this.hooks.moved?.(plain, target, 'encrypt');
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
      await this.fs.writeBinary(part, data);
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
    return this.runBulk(this.unencrypted(lock), (p) => this.encryptFile(lock, p), opts);
  }

  /** Removes encryption from every file of a lock, then the lock files. */
  async decryptAll(lock: LockInfo, opts: BulkOptions = {}): Promise<FileResult[]> {
    await this.cleanPartials(lock);
    const todo = this.filesOf(lock).filter(isEncrypted);
    const results = await this.runBulk(todo, (p) => this.decryptFile(lock, p), opts);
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
    this.markUnlocked(lock.id, false);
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
