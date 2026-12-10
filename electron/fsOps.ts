import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import type { DirEntry, FileStat } from '../src/core/fs/VaultFS';
import { isCiphertext } from '../src/features/encryption/ciphertext';
import { relativeInside, resolveInside } from './pathGuards';

const STAT_CONCURRENCY = 64;
const READ_CONCURRENCY = 32;
const PROCESS_STARTED = Date.now() - process.uptime() * 1000;
const writes = new Map<string, Promise<unknown>>();

/** Names `tempName` produces: a dot, the target's name (or a short stand-in), then this suffix. */
export const TEMP_NAME_PATTERN = /^\..+\.tessera-tmp-[a-f0-9]{8}$/;
const TEMP_MAX_AGE_MS = 3600 * 1000;

/**
 * Removes upload temporaries that a server killed mid-write left behind. Walks the non-hidden folders
 * (the same ones the snapshot scan lists) without following symlinks and unlinks only regular files
 * that match `TEMP_NAME_PATTERN` and are older than `maxAgeMs`. Returns the number removed.
 */
export async function cleanStaleUploadTemps(root: string, maxAgeMs = TEMP_MAX_AGE_MS, now = Date.now()): Promise<number> {
  let removed = 0;
  const walk = async (dir: string): Promise<void> => {
    let entries: fs.Dirent[];
    try {
      entries = await fs.promises.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (!e.name.startsWith('.')) await walk(full);
      } else if (e.isFile() && TEMP_NAME_PATTERN.test(e.name)) {
        const st = await fs.promises.lstat(full).catch(() => null);
        if (st?.isFile() && now - st.mtimeMs > maxAgeMs) {
          await fs.promises.unlink(full).then(() => removed++, () => {});
        }
      }
    }
  };
  await walk(path.resolve(root));
  return removed;
}

export async function cleanStaleConfigTemps(root: string, before = PROCESS_STARTED): Promise<void> {
  const folder = resolveInside(root, '.tessera');
  const stat = await fs.promises.lstat(folder).catch(() => null);
  if (!stat?.isDirectory() || stat.isSymbolicLink()) return;
  for (const entry of await fs.promises.readdir(folder, { withFileTypes: true }).catch(() => [])) {
    if (!entry.isFile() || !TEMP_NAME_PATTERN.test(entry.name)) continue;
    const file = path.join(folder, entry.name);
    const current = await fs.promises.lstat(file).catch(() => null);
    if (current?.isFile() && current.mtimeMs < before && current.ctimeMs < before) await fs.promises.unlink(file).catch(() => {});
  }
}

async function mapLimit<T, R>(items: readonly T[], limit: number, fn: (t: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        out[i] = await fn(items[i]);
      }
    }),
  );
  return out;
}

export function toFileStat(s: fs.Stats): FileStat {
  return {
    type: s.isDirectory() ? 'folder' : 'file',
    size: s.isDirectory() ? 0 : s.size,
    mtime: Math.round(s.mtimeMs),
    ctime: Math.round(s.birthtimeMs || s.ctimeMs),
  };
}

const norm = (rel: string) => rel.split(path.sep).join('/').normalize('NFC');

/** The file system calls the resolver makes; tests replace them with a fake folder tree. */
export interface ResolveIO {
  realpath(p: string): Promise<string>;
  lstat(p: string): Promise<{ isSymbolicLink(): boolean }>;
  readdir(p: string): Promise<string[]>;
}

const realIO: ResolveIO = {
  realpath: (p) => fs.promises.realpath(p),
  lstat: (p) => fs.promises.lstat(p),
  readdir: (p) => fs.promises.readdir(p),
};

const errno = (code: string, message: string) => Object.assign(new Error(`${code}: ${message}`), { code });

const isAscii = (s: string) => /^[\x00-\x7f]*$/.test(s);

/**
 * The entry of `names` that spells `want` in another Unicode form, for file systems that keep NFC and
 * NFD names apart. Null when none does; throws ENOENT when several do, because no spelling can be
 * chosen. Hidden-ness must agree, so the fallback never turns a visible name into a hidden one.
 */
export function matchOtherSpelling(names: readonly string[], want: string): string | null {
  const key = want.normalize('NFC');
  const hits = names.filter((n) => n !== want && n.normalize('NFC') === key && n.startsWith('.') === want.startsWith('.'));
  if (hits.length > 1) throw errno('ENOENT', `ambiguous spelling of ${want}`);
  return hits[0] ?? null;
}

/**
 * Like `resolveInside`, and also refuses paths that leave the vault through a symlink.
 * Returns the real path. For a path that does not exist yet, the nearest existing ancestor
 * decides. With `leaf: 'entry'` the last segment is not followed, for operations that act on
 * the directory entry itself (rename, delete), so a symlink can still be moved or removed.
 *
 * Wire paths are NFC, but a Linux folder can hold the same name in NFD. Where a segment is missing
 * with the exact bytes, its folder is read once and a single entry with the same NFC form supplies
 * the real name. The folder is real-pathed and checked against the root before it is read, and each
 * adopted segment goes through the same symlink checks as an exact one.
 */
export async function resolveReal(root: string, rel: string, leaf: 'follow' | 'entry' = 'follow', io: ResolveIO = realIO): Promise<string> {
  let cur = resolveInside(root, rel);
  const realRoot = await io.realpath(root);
  if (cur === path.resolve(root)) return realRoot;
  const inside = (p: string) => p === realRoot || p.startsWith(realRoot + path.sep);
  for (;;) {
    let existing = leaf === 'entry' ? path.dirname(cur) : cur;
    const tail: string[] = leaf === 'entry' ? [path.basename(cur)] : [];
    let real: string;
    for (;;) {
      try {
        real = await io.realpath(existing);
        break;
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
        // A dangling symlink has no real path but would still be written through.
        const isLink = await io.lstat(existing).then((s) => s.isSymbolicLink(), () => false);
        if (isLink) throw new Error(`EACCES: dangling symlink: ${rel}`);
        tail.unshift(path.basename(existing));
        existing = path.dirname(existing);
      }
    }
    if (!inside(real)) throw new Error(`EACCES: path leaves the vault through a symlink: ${rel}`);
    // Only the first missing segment can exist in another spelling; below a missing folder nothing exists.
    if (!tail.length || isAscii(tail[0])) return path.join(real, ...tail);
    const names = await io.readdir(real).catch(() => null);
    const hit = names && matchOtherSpelling(names, tail[0]);
    if (!hit) return path.join(real, ...tail);
    const next = path.join(real, hit);
    if (tail.length === 1 && leaf === 'entry') return next;
    // The adopted name is checked like any other: the next pass real-paths it and tests the root.
    cur = path.join(next, ...tail.slice(1));
  }
}

/** A listed entry with the path as stored on disk, which differs from `path` (NFC) for NFD names on Linux. */
export interface DiskEntry extends DirEntry {
  disk: string;
}

let duplicateLogger: ((message: string) => void) | null = null;
const loggedDuplicateFolders = new Set<string>();

/** Where unreachable duplicates are reported; each folder is reported once until the logger is set again. */
export function setDuplicateLogger(fn: ((message: string) => void) | null): void {
  duplicateLogger = fn;
  loggedDuplicateFolders.clear();
}

/**
 * Names that can be addressed by their NFC path. When several entries share one NFC form, only the
 * byte-exact NFC entry stays (none if there is none), because the other spellings cannot be written
 * as an NFC path. Reports the folder, never a file name, once.
 */
export function addressableNames(names: readonly string[], folderNfc: string): string[] {
  const groups = new Map<string, string[]>();
  for (const n of names) {
    const k = n.normalize('NFC');
    const g = groups.get(k);
    if (g) g.push(n);
    else groups.set(k, [n]);
  }
  if (groups.size === names.length) return [...names];
  const out: string[] = [];
  for (const [k, g] of groups) {
    if (g.length === 1) out.push(g[0]);
    else {
      if (g.includes(k)) out.push(k);
      if (!loggedDuplicateFolders.has(folderNfc)) {
        loggedDuplicateFolders.add(folderNfc);
        duplicateLogger?.(`folder ${folderNfc || '.'} holds entries whose names differ only in Unicode normalization; the other spellings are not listed`);
      }
    }
  }
  return out;
}

/**
 * Recursive listing with `fs.promises.opendir`. Directories fan out in parallel and stats run under
 * a global concurrency limit. Dot entries and their subtrees are skipped. Symlinked folders are listed
 * but not entered, which avoids cycles.
 */
export async function listAllDisk(root: string): Promise<DiskEntry[]> {
  const out: DiskEntry[] = [];
  const pending: Promise<void>[] = [];
  let inflight = 0;
  const waiters: (() => void)[] = [];
  const acquire = async () => {
    if (inflight >= STAT_CONCURRENCY) await new Promise<void>((r) => waiters.push(r));
    inflight++;
  };
  const release = () => {
    inflight--;
    waiters.shift()?.();
  };

  const walk = async (abs: string, rel: string): Promise<void> => {
    let dir: fs.Dir;
    try {
      dir = await fs.promises.opendir(abs);
    } catch {
      return;
    }
    const links = new Map<string, boolean>();
    try {
      for await (const d of dir) if (!d.name.startsWith('.')) links.set(d.name, d.isSymbolicLink());
    } catch {
      // Directory vanished mid-read.
    }
    const children: Promise<void>[] = [];
    for (const name of addressableNames([...links.keys()], rel.normalize('NFC'))) {
      const childAbs = path.join(abs, name);
      const childRel = rel ? `${rel}/${name}` : name;
      const nfc = childRel.normalize('NFC');
      children.push(
        (async () => {
          await acquire();
          try {
            const s = await fs.promises.stat(childAbs);
            // FIFOs, sockets and devices would hang a read, so they are not listed.
            if (!s.isDirectory() && !s.isFile()) return;
            out.push({ path: nfc, disk: childRel, stat: toFileStat(s) });
            if (s.isDirectory() && !links.get(name)) pending.push(walk(childAbs, childRel));
          } catch {
            // Broken symlink or a file removed during the walk.
          } finally {
            release();
          }
        })(),
      );
    }
    await Promise.all(children);
  };

  await walk(path.resolve(root), '');
  // walk() pushes sub-walks while running; drain until none remain.
  for (let i = 0; i < pending.length; i++) await pending[i];
  return out;
}

export async function listAll(root: string): Promise<DirEntry[]> {
  return (await listAllDisk(root)).map(({ path: p, stat: st }) => ({ path: p, stat: st }));
}

export async function list(root: string, folder: string): Promise<DirEntry[]> {
  const abs = await resolveReal(root, folder);
  let names: string[];
  try {
    names = await fs.promises.readdir(abs);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT' || (e as NodeJS.ErrnoException).code === 'ENOTDIR') return [];
    throw e;
  }
  const base = folder ? norm(folder) : '';
  const res = await mapLimit(addressableNames(names, base), STAT_CONCURRENCY, async (n) => {
    try {
      const s = await fs.promises.stat(path.join(abs, n));
      if (!s.isDirectory() && !s.isFile()) return null;
      return { path: (base ? `${base}/${n}` : n).normalize('NFC'), stat: toFileStat(s) };
    } catch {
      return null;
    }
  });
  return res.filter((e): e is DirEntry => e !== null);
}

export async function stat(root: string, rel: string): Promise<FileStat | null> {
  try {
    return toFileStat(await fs.promises.stat(await resolveReal(root, rel)));
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') return null;
    throw e;
  }
}

/**
 * Opens `abs` for reading only when it is a regular file. A FIFO is refused before the open, which
 * would block on it, and the handle is checked again in case the path was swapped in between.
 */
export async function openRegular(abs: string, label = abs): Promise<fs.promises.FileHandle> {
  const before = await fs.promises.stat(abs);
  if (before.isDirectory()) throw new Error(`EISDIR: ${label}`);
  if (!before.isFile()) throw new Error(`EINVAL: ${label} is not a regular file`);
  const fh = await fs.promises.open(abs, fs.constants.O_RDONLY | fs.constants.O_NONBLOCK);
  try {
    const st = await fh.stat();
    if (st.isDirectory()) throw new Error(`EISDIR: ${label}`);
    if (!st.isFile()) throw new Error(`EINVAL: ${label} is not a regular file`);
    return fh;
  } catch (e) {
    await fh.close().catch(() => {});
    throw e;
  }
}

export async function readBinary(root: string, rel: string): Promise<Uint8Array> {
  const fh = await openRegular(await resolveReal(root, rel), rel);
  try {
    return new Uint8Array(await fh.readFile());
  } finally {
    await fh.close();
  }
}

export async function readText(root: string, rel: string): Promise<string> {
  const fh = await openRegular(await resolveReal(root, rel), rel);
  try {
    return await fh.readFile('utf8');
  } finally {
    await fh.close();
  }
}

export async function readTextMany(root: string, rels: string[]): Promise<(string | null)[]> {
  return mapLimit(rels, READ_CONCURRENCY, async (r) => {
    try {
      return await readText(root, r);
    } catch {
      return null;
    }
  });
}

/** A text read with the stat of the same open handle, taken before the read so a cache keyed on it errs toward refetching. */
export async function readTextWithStat(root: string, rel: string): Promise<{ text: string; stat: FileStat }> {
  const fh = await openRegular(await resolveReal(root, rel), rel);
  try {
    const st = await fh.stat();
    return { stat: toFileStat(st), text: await fh.readFile('utf8') };
  } finally {
    await fh.close();
  }
}

export async function readTextManyWithStat(root: string, rels: string[]): Promise<({ text: string; stat: FileStat } | null)[]> {
  return mapLimit(rels, READ_CONCURRENCY, async (r) => {
    try {
      return await readTextWithStat(root, r);
    } catch {
      return null;
    }
  });
}

const HASH_SLICE = 1024 * 1024;

/**
 * SHA-256 of the file's text as `readText` returns it, encoded back to UTF-8. It differs from the
 * file's own hash only when the file is not valid UTF-8, which the decode replaces with U+FFFD.
 */
async function sha256DecodedFile(abs: string): Promise<string> {
  return sha256Buffer(Buffer.from((await fs.promises.readFile(abs)).toString('utf8'), 'utf8'));
}

/** SHA-256 hex of a buffer, fed in slices with a yield between them so a large file never blocks the event loop for long. */
export async function sha256Buffer(data: Uint8Array): Promise<string> {
  const h = crypto.createHash('sha256');
  for (let off = 0; off < data.length; off += HASH_SLICE) {
    if (off) await new Promise((r) => setImmediate(r));
    h.update(data.subarray(off, off + HASH_SLICE));
  }
  return h.digest('hex');
}

export async function sha256File(abs: string): Promise<string> {
  const h = crypto.createHash('sha256');
  for await (const chunk of fs.createReadStream(abs, { highWaterMark: HASH_SLICE })) h.update(chunk as Buffer);
  return h.digest('hex');
}

/**
 * What a checked write expects to replace. `{ mtime, size, hash? }`: equal mtime and size pass, else
 * current bytes hashing to `hash`. `{ hash }`: the current file always hashes to it. `{ absent: true }`:
 * no file exists. Bytes already equal to the new data pass in every case, without a write.
 */
export type WriteMatch = { mtime: number; size: number; hash?: string } | { hash: string } | { absent: true };

export interface WriteOptions {
  /** Anything that fails the check, including a missing file where one is expected, throws `ECONFLICT: ...`. Null means no check. */
  ifMatch?: WriteMatch | null;
  /** Fsync the data before the rename and the folder after it. */
  fsync?: boolean;
  /** Succeed without writing when the bytes on disk already equal `data`. */
  skipIfSame?: boolean;
  /**
   * Why plain bytes may land inside a lock: the user removes encryption, or the Git sync brings a
   * file from another device. Without one, `refusePlainIntoLock` refuses them.
   */
  plain?: 'decrypt' | 'outside';
  /** Report the SHA-256 of the bytes on disk in the result. */
  hash?: boolean;
}

export interface WriteOutcome {
  stat: FileStat;
  /** SHA-256 hex of the bytes on disk; null unless asked for or computed for a check. */
  hash: string | null;
  /** False when the bytes on disk already matched and nothing was written. */
  written: boolean;
}

/** Writes via a dot-prefixed temp file in the same folder, then renames over the target. */
export function writeAtomic(root: string, rel: string, data: WriteData, opts: WriteOptions = {}): Promise<FileStat> {
  return writeChecked(root, rel, data, opts).then((r) => r.stat);
}

/** `writeAtomic` with the full outcome. Writes to one path run in request order. */
export function writeChecked(root: string, rel: string, data: WriteData, opts: WriteOptions = {}): Promise<WriteOutcome> {
  const key = path.resolve(root, rel);
  const previous = writes.get(key);
  const run = () => writeNow(root, rel, data, opts);
  const next = previous ? previous.catch(() => {}).then(run) : run();
  writes.set(key, next);
  const done = () => { if (writes.get(key) === next) writes.delete(key); };
  void next.then(done, done);
  return next;
}

async function statOrNull(abs: string): Promise<fs.Stats | null> {
  try {
    return await fs.promises.stat(abs);
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') return null;
    throw e;
  }
}

const sameFile = (a: fs.Stats, b: fs.Stats) => a.ino === b.ino && a.size === b.size && a.mtimeMs === b.mtimeMs;

export type WriteData = string | Uint8Array | AsyncIterable<Uint8Array>;

async function* sourceChunks(data: WriteData): AsyncGenerator<Uint8Array> {
  if (typeof data === 'string') data = Buffer.from(data, 'utf8');
  if (data instanceof Uint8Array) {
    for (let off = 0; off < data.length; off += HASH_SLICE) yield data.subarray(off, off + HASH_SLICE);
    return;
  }
  yield* data;
}

/** A name over 255 bytes fails with ENAMETOOLONG, so a long target gets a short stand-in; both match `TEMP_NAME_PATTERN`. */
export function tempName(abs: string): string {
  const suffix = `.tessera-tmp-${crypto.randomBytes(4).toString('hex')}`;
  const own = `.${path.basename(abs)}${suffix}`;
  return path.join(path.dirname(abs), Buffer.byteLength(own) > 255 ? `.t${suffix}` : own);
}

/**
 * Bytes go to a temporary file first, hashed on the way, so an upload is never held in memory and
 * checks compare hashes; then the file replaces the target, is copied in place or is discarded.
 */
async function writeNow(root: string, rel: string, data: WriteData, opts: WriteOptions): Promise<WriteOutcome> {
  if (resolveInside(root, rel) === path.resolve(root)) throw new Error('EISDIR: vault root');
  // A symlinked note keeps its link: the write goes to the real file, which must be inside the vault.
  const abs = await resolveReal(root, rel);
  await refuseLinkIntoLock(root, rel, abs);
  await refusePlainIntoLock(root, abs, data, opts.plain);
  const ifMatch = opts.ifMatch ?? null;
  const absent = !!ifMatch && 'absent' in ifMatch;
  const cur = await statOrNull(abs);
  if (ifMatch && !absent && (!cur || !cur.isFile())) throw new Error(`ECONFLICT: ${rel} no longer exists`);
  if (absent && cur && !cur.isFile()) throw new Error(`ECONFLICT: ${rel} already exists`);
  await fs.promises.mkdir(path.dirname(abs), { recursive: true });
  let tmp = tempName(abs);
  let tmpExists = false;
  try {
    const h = crypto.createHash('sha256');
    let size = 0;
    // 'wx' never writes through a path that already exists, such as a planted symlink.
    let fh: fs.promises.FileHandle | undefined;
    for (let attempt = 0; !fh; attempt++) {
      try {
        fh = await fs.promises.open(tmp, 'wx');
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'EEXIST' || attempt >= 5) throw e;
        tmp = tempName(abs);
      }
    }
    tmpExists = true;
    try {
      for await (const chunk of sourceChunks(data)) {
        h.update(chunk);
        let off = 0;
        while (off < chunk.length) off += (await fh.write(chunk, off, chunk.length - off)).bytesWritten;
        size += chunk.length;
      }
      // Setuid, setgid and sticky bits are never carried over to the new file.
      if (cur) await fh.chmod(cur.mode & 0o777);
      if (opts.fsync) await fh.sync();
    } finally {
      await fh.close();
    }
    const newHash = h.digest('hex');

    /** The stat that must still hold just before the file is replaced. */
    let expected: fs.Stats | null = null;
    let unchanged = false;
    if (ifMatch && 'absent' in ifMatch) {
      if (cur) {
        if (cur.size === size && (await sha256File(abs)) === newHash) unchanged = true;
        else throw new Error(`ECONFLICT: ${rel} already exists`);
      }
    } else if (ifMatch && cur) {
      const now = toFileStat(cur);
      if ('mtime' in ifMatch && now.mtime === ifMatch.mtime && now.size === ifMatch.size) expected = cur;
      else {
        const curHash = await sha256File(abs);
        if (ifMatch.hash && curHash === ifMatch.hash) expected = cur;
        else if (cur.size === size && curHash === newHash) unchanged = true;
        // A writer that hashed the decoded text of a file that is not valid UTF-8 matches this one.
        else if (!('mtime' in ifMatch) && (await sha256DecodedFile(abs)) === ifMatch.hash) expected = cur;
        else throw new Error(`ECONFLICT: ${rel} changed since it was read`);
      }
    } else if (opts.skipIfSame && cur?.isFile() && cur.size === size) {
      unchanged = (await sha256File(abs)) === newHash;
    }
    if (unchanged) return { stat: toFileStat(cur!), hash: newHash, written: false };

    // Checked again after the slow part so the gap to the replace is one stat call. Another process
    // can still change the file inside that gap; no portable compare-and-rename exists to close it.
    const recheck = async () => {
      if (!expected) return;
      const now = await statOrNull(abs);
      if (!now || !sameFile(now, expected)) throw new Error(`ECONFLICT: ${rel} changed while it was being written`);
    };
    const uid = process.getuid?.();
    // A file owned by someone else would change owner on rename, so its bytes go in place. A hard-linked
    // file never does: its other name may sit outside the vault, so a save breaks the link instead.
    // The in-place path is not atomic: a crash mid-copy leaves a partly written file.
    const target = cur?.isFile() && cur.nlink === 1 && uid !== undefined && cur.uid !== uid ? await openInPlace(abs, cur) : null;
    if (target) {
      try {
        await recheck();
        await copyInto(target, tmp, size, opts.fsync === true);
      } finally {
        await target.close();
      }
    } else if (absent) {
      await createExclusive(tmp, abs, rel);
      tmpExists = false;
      if (opts.fsync) await syncFolder(path.dirname(abs));
    } else {
      await recheck();
      await fs.promises.rename(tmp, abs);
      tmpExists = false;
      if (opts.fsync) await syncFolder(path.dirname(abs));
    }
    const stat = toFileStat(await fs.promises.stat(abs));
    return { stat, hash: opts.hash || ifMatch || opts.skipIfSame ? newHash : null, written: true };
  } finally {
    if (tmpExists) await fs.promises.rm(tmp, { force: true }).catch(() => {});
  }
}

/**
 * Moves `tmp` to `abs` only if nothing exists at `abs`. A hard link fails with EEXIST atomically; where
 * the file system has no hard links a stat and a rename stand in, which leaves a small race.
 */
async function createExclusive(tmp: string, abs: string, rel: string): Promise<void> {
  try {
    await fs.promises.link(tmp, abs);
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === 'EEXIST') throw new Error(`ECONFLICT: ${rel} already exists`);
    if (code !== 'EPERM' && code !== 'ENOTSUP' && code !== 'EOPNOTSUPP' && code !== 'EXDEV' && code !== 'EMLINK') throw e;
    if (await statOrNull(abs)) throw new Error(`ECONFLICT: ${rel} already exists`);
    await fs.promises.rename(tmp, abs);
    return;
  }
  // The note is in place; a temporary left behind is removed by the stale upload cleanup.
  await fs.promises.unlink(tmp).catch(() => {});
}

/**
 * Opens `abs` for an in-place write only when it is still the single-link regular file `expected`
 * describes: no symlink swapped in (O_NOFOLLOW), no new hard link, same dev and inode. Null otherwise.
 */
export async function openInPlace(abs: string, expected: { dev: number; ino: number }): Promise<fs.promises.FileHandle | null> {
  let fh: fs.promises.FileHandle;
  try {
    fh = await fs.promises.open(abs, fs.constants.O_RDWR | fs.constants.O_NOFOLLOW);
  } catch {
    return null;
  }
  const st = await fh.stat().catch(() => null);
  if (st?.isFile() && st.nlink === 1 && st.dev === expected.dev && st.ino === expected.ino) return fh;
  await fh.close();
  return null;
}

async function copyInto(fh: fs.promises.FileHandle, from: string, size: number, sync: boolean): Promise<void> {
  let pos = 0;
  for await (const chunk of fs.createReadStream(from, { highWaterMark: HASH_SLICE })) {
    const b = chunk as Buffer;
    let off = 0;
    while (off < b.length) off += (await fh.write(b, off, b.length - off, pos + off)).bytesWritten;
    pos += b.length;
  }
  await fh.truncate(size);
  if (sync) await fh.sync();
}

async function syncFolder(dir: string): Promise<void> {
  const fh = await fs.promises.open(dir, 'r');
  try {
    await fh.sync();
  } catch (e) {
    // Some file systems refuse fsync on a folder; the data itself is already synced.
    if ((e as NodeJS.ErrnoException).code !== 'EINVAL' && (e as NodeJS.ErrnoException).code !== 'ENOTSUP') throw e;
  } finally {
    await fh.close();
  }
}

export interface PinnedLock {
  kind: 'folder' | 'note';
  /** Vault path: the folder, or the note's `.age` path. */
  root: string;
}

const pinnedLocks = new Map<string, readonly PinnedLock[]>();
const caseInsensitive = new Map<string, Promise<boolean>>();

/**
 * Whether the volume holding `realRoot` ignores case, found by looking up the root (or its nearest
 * ancestor with a letter in its name) under another case. Detected once per root, never assumed.
 */
function volumeIgnoresCase(realRoot: string, io: Pick<ResolveIO, 'lstat'>): Promise<boolean> {
  let known = caseInsensitive.get(realRoot);
  if (!known) {
    known = (async () => {
      for (let d = realRoot; path.dirname(d) !== d; d = path.dirname(d)) {
        const name = path.basename(d);
        const flipped = [...name].map((c) => (c === c.toLowerCase() ? c.toUpperCase() : c.toLowerCase())).join('');
        if (flipped === name) continue;
        return io.lstat(path.join(path.dirname(d), flipped)).then(
          () => true,
          (err: NodeJS.ErrnoException) => {
            if (err?.code === 'ENOENT') return false;
            throw err;
          },
        );
      }
      return false;
    })();
    caseInsensitive.set(realRoot, known);
  }
  return known;
}

/** The one key for comparing a vault path with a pinned lock: NFC, '/' separators, case folded only on a volume that ignores case. */
const pinKey = (p: string, foldCase: boolean) => {
  const k = p.split(path.sep).join('/').replace(/\\/g, '/').normalize('NFC');
  return foldCase ? k.toLowerCase() : k;
};

/**
 * The locks the renderer knows, pinned ones included, for `refuseLinkIntoLock`. A folder or note
 * whose lock files were deleted stays locked for that check.
 */
export function setPinnedLockRoots(root: string, locks: readonly PinnedLock[]): void {
  pinnedLocks.set(path.resolve(root), locks.map((l) => ({ kind: l.kind, root: l.root })));
}

/**
 * The main-process half of the write guard (docs/ENCRYPTION_FORMAT.md, "The write guard"). The
 * renderer guards locks by vault path and has already chosen the vault's own spelling, so when the
 * resolved `real` target differs from the requested path, a symlink or a differently spelled name
 * lies on the way and the renderer could not judge it. Such a write is refused when the real
 * target is inside a lock. Any error but "not found" while looking refuses it too.
 */
export async function refuseLinkIntoLock(root: string, rel: string, real: string, io: Pick<ResolveIO, 'realpath' | 'lstat'> = realIO): Promise<void> {
  const realRoot = await io.realpath(root);
  if (real === path.join(realRoot, rel)) return;
  const refuse = () => new Error(`EACCES: ${rel} leads through a symlink or another spelling into a locked folder or note`);
  const exists = (p: string) =>
    io.lstat(p).then(
      () => true,
      (err: NodeJS.ErrnoException) => {
        if (err?.code === 'ENOENT' || err?.code === 'ENOTDIR') return false;
        throw err;
      },
    );
  const name = path.basename(real);
  if (/\.age$/i.test(name)) throw refuse();
  if ((await exists(path.join(path.dirname(real), `.${name}.tessera-lock`))) || (await exists(path.join(path.dirname(real), `.${name}.age.tessera-lock`)))) throw refuse();
  // Identity of a known lock: the volume's own idea of "the same name" applies here, unlike the
  // strict real-path comparison above.
  const pins = pinnedLocks.get(path.resolve(root)) ?? [];
  const fold = pins.length ? await volumeIgnoresCase(realRoot, io) : false;
  const folders = new Set(pins.filter((l) => l.kind === 'folder').map((l) => pinKey(l.root, fold)));
  const notes = new Set(pins.filter((l) => l.kind === 'note').map((l) => pinKey(l.root, fold)));
  const target = pinKey(path.relative(realRoot, real), fold);
  if (notes.has(target) || notes.has(`${target}.age`)) throw refuse();
  for (let d = path.dirname(real); d === realRoot || d.startsWith(realRoot + path.sep); d = path.dirname(d)) {
    if (folders.has(pinKey(path.relative(realRoot, d), fold)) || (await exists(path.join(d, '.tessera-lock'))) || (await exists(path.join(d, '.tessera-key.age')))) throw refuse();
    if (d === realRoot) break;
  }
}

/** The pinned lock that holds the real path `real`: a folder lock above it or the note lock on it. */
async function pinnedLockOf(root: string, real: string): Promise<{ kind: 'folder' | 'note'; dir: string } | null> {
  const pins = pinnedLocks.get(path.resolve(root)) ?? [];
  if (!pins.length) return null;
  const realRoot = await realIO.realpath(root);
  const fold = await volumeIgnoresCase(realRoot, realIO);
  const key = (p: string) => pinKey(path.relative(realRoot, p), fold);
  if (pins.some((l) => l.kind === 'note' && pinKey(l.root, fold) === key(real))) return { kind: 'note', dir: path.dirname(real) };
  const folders = new Set(pins.filter((l) => l.kind === 'folder').map((l) => pinKey(l.root, fold)));
  for (let d = path.dirname(real); d === realRoot || d.startsWith(realRoot + path.sep); d = path.dirname(d)) {
    if (folders.has(key(d))) return { kind: 'folder', dir: d };
    if (d === realRoot) break;
  }
  return null;
}

const LOCK_OWN_FILES = new Set(['.tessera-lock', '.tessera-key.age', '.tessera-key.age.previous']);
const plainRefused = (real: string) => new Error(`EACCES: Tessera does not write unencrypted files into a locked folder or note (${path.basename(real)})`);

/**
 * The main process sees the writes of every window, so a window whose lock list is stale cannot
 * put plaintext into a lock another window sent. Inside a pinned lock a write must be an age file,
 * one of the lock's own files, a rewrite of a plain file already there (flagged in the interface),
 * or carry one of the two reasons in `WriteOptions.plain`.
 */
export async function refusePlainIntoLock(root: string, real: string, data: WriteData, reason?: unknown): Promise<void> {
  const lock = await pinnedLockOf(root, real);
  if (!lock || reason === 'decrypt' || reason === 'outside') return;
  if (lock.kind === 'folder' && path.dirname(real) === lock.dir && LOCK_OWN_FILES.has(path.basename(real))) return;
  if (data instanceof Uint8Array && isCiphertext(data)) return;
  const cur = await fs.promises.lstat(real).catch(() => null);
  if (cur?.isFile() && !/\.age$/i.test(real)) {
    const fh = await fs.promises.open(real, 'r');
    try {
      const head = new Uint8Array(Math.min(cur.size, 65_536));
      await fh.read(head, 0, head.length, 0);
      if (!isCiphertext(head)) return;
    } finally {
      await fh.close();
    }
  }
  throw plainRefused(real);
}

export async function mkdir(root: string, rel: string): Promise<void> {
  const abs = await resolveReal(root, rel);
  await refuseLinkIntoLock(root, rel, abs);
  await fs.promises.mkdir(abs, { recursive: true });
}

/** A file moved into a pinned lock from outside it must be an age file. Folders are the renderer's to judge. */
async function refusePlainMoveIntoLock(root: string, from: string, to: string): Promise<void> {
  const lock = await pinnedLockOf(root, to);
  if (!lock) return;
  const src = await pinnedLockOf(root, from);
  if (src && src.dir === lock.dir) return;
  const st = await fs.promises.lstat(from).catch(() => null);
  if (!st?.isFile()) return;
  const fh = await fs.promises.open(from, 'r');
  try {
    const head = new Uint8Array(Math.min(st.size, 65_536));
    await fh.read(head, 0, head.length, 0);
    // The whole file must be there for the payload length check when it is shorter than the header window.
    if (isCiphertext(st.size > head.length ? Buffer.concat([head, Buffer.alloc(32)]) : head)) return;
  } finally {
    await fh.close();
  }
  throw plainRefused(to);
}

/**
 * A rename may land on an existing name only when that name is the source itself under another
 * spelling (a case-only rename on a case-insensitive volume): same device and inode.
 */
export function renameMayReplace(source: Pick<fs.Stats, 'dev' | 'ino'>, target: Pick<fs.Stats, 'dev' | 'ino'> | null): boolean {
  return !target || (source.dev === target.dev && source.ino === target.ino);
}

export async function rename(root: string, from: string, to: string): Promise<void> {
  if (resolveInside(root, from) === path.resolve(root) || resolveInside(root, to) === path.resolve(root)) throw new Error('EINVAL: cannot move the vault root');
  const a = await resolveReal(root, from, 'entry');
  const b = await resolveReal(root, to, 'entry');
  await refuseLinkIntoLock(root, to, b);
  await refusePlainMoveIntoLock(root, a, b);
  if (b.startsWith(a + path.sep)) throw new Error(`EINVAL: cannot move ${from} into itself`);
  const source = await fs.promises.lstat(a);
  const target = await fs.promises.lstat(b).catch(() => null);
  if (!renameMayReplace(source, target)) throw new Error(`EEXIST: ${to}`);
  await fs.promises.mkdir(path.dirname(b), { recursive: true });
  await fs.promises.rename(a, b);
}

export async function remove(root: string, rel: string): Promise<void> {
  if (resolveInside(root, rel) === path.resolve(root)) throw new Error('EINVAL: cannot remove the vault root');
  const abs = await resolveReal(root, rel, 'entry');
  await fs.promises.rm(abs, { recursive: true, force: true });
}

export { relativeInside };
