import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import type { DirEntry, FileStat } from '../src/core/fs/VaultFS';
import { relativeInside, resolveInside } from './pathGuards';

const STAT_CONCURRENCY = 64;
const READ_CONCURRENCY = 32;
const PROCESS_STARTED = Date.now() - process.uptime() * 1000;
const writes = new Map<string, Promise<unknown>>();

export async function cleanStaleConfigTemps(root: string, before = PROCESS_STARTED): Promise<void> {
  const folder = resolveInside(root, '.tessera');
  const stat = await fs.promises.lstat(folder).catch(() => null);
  if (!stat?.isDirectory() || stat.isSymbolicLink()) return;
  for (const entry of await fs.promises.readdir(folder, { withFileTypes: true }).catch(() => [])) {
    if (!entry.isFile() || !/^\..+\.tessera-tmp-[a-f0-9]{8}$/.test(entry.name)) continue;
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

/**
 * Like `resolveInside`, and also refuses paths that leave the vault through a symlink.
 * Returns the real path. For a path that does not exist yet, the nearest existing ancestor
 * decides. With `leaf: 'entry'` the last segment is not followed, for operations that act on
 * the directory entry itself (rename, delete), so a symlink can still be moved or removed.
 */
export async function resolveReal(root: string, rel: string, leaf: 'follow' | 'entry' = 'follow'): Promise<string> {
  const lexical = resolveInside(root, rel);
  const realRoot = await fs.promises.realpath(root);
  if (lexical === path.resolve(root)) return realRoot;
  let existing = leaf === 'entry' ? path.dirname(lexical) : lexical;
  const tail: string[] = leaf === 'entry' ? [path.basename(lexical)] : [];
  let real: string;
  for (;;) {
    try {
      real = await fs.promises.realpath(existing);
      break;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
      // A dangling symlink has no real path but would still be written through.
      const isLink = await fs.promises.lstat(existing).then((s) => s.isSymbolicLink(), () => false);
      if (isLink) throw new Error(`EACCES: dangling symlink: ${rel}`);
      tail.unshift(path.basename(existing));
      existing = path.dirname(existing);
    }
  }
  if (real !== realRoot && !real.startsWith(realRoot + path.sep)) throw new Error(`EACCES: path leaves the vault through a symlink: ${rel}`);
  return path.join(real, ...tail);
}

/**
 * Recursive listing with `fs.promises.opendir`. Directories fan out in parallel and stats run under
 * a global concurrency limit. Dot entries and their subtrees are skipped. Symlinked folders are listed
 * but not entered, which avoids cycles.
 */
export async function listAll(root: string): Promise<DirEntry[]> {
  const out: DirEntry[] = [];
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
    const children: Promise<void>[] = [];
    try {
      for await (const d of dir) {
        if (d.name.startsWith('.')) continue;
        const childAbs = path.join(abs, d.name);
        const childRel = rel ? `${rel}/${d.name}` : d.name;
        const nfc = childRel.normalize('NFC');
        children.push(
          (async () => {
            await acquire();
            try {
              const s = await fs.promises.stat(childAbs);
              out.push({ path: nfc, stat: toFileStat(s) });
              if (s.isDirectory() && !d.isSymbolicLink()) pending.push(walk(childAbs, childRel));
            } catch {
              // Broken symlink or a file removed during the walk.
            } finally {
              release();
            }
          })(),
        );
      }
    } catch {
      // Directory vanished mid-read.
    }
    await Promise.all(children);
  };

  await walk(path.resolve(root), '');
  // walk() pushes sub-walks while running; drain until none remain.
  for (let i = 0; i < pending.length; i++) await pending[i];
  return out;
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
  const res = await mapLimit(names, STAT_CONCURRENCY, async (n) => {
    try {
      return { path: (base ? `${base}/${n}` : n).normalize('NFC'), stat: toFileStat(await fs.promises.stat(path.join(abs, n))) };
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

export async function readBinary(root: string, rel: string): Promise<Uint8Array> {
  return new Uint8Array(await fs.promises.readFile(await resolveReal(root, rel)));
}

export async function readText(root: string, rel: string): Promise<string> {
  return fs.promises.readFile(await resolveReal(root, rel), 'utf8');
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
  const fh = await fs.promises.open(await resolveReal(root, rel), 'r');
  try {
    const st = await fh.stat();
    if (st.isDirectory()) throw new Error(`EISDIR: ${rel}`);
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

export interface WriteOptions {
  /**
   * What the write expects to replace. Equal mtime and size pass; otherwise the current bytes are
   * hashed and pass when they hash to `hash` (the file was only touched). When they already equal
   * `data` the write succeeds without writing. Anything else, or a missing file, fails with an error
   * whose message starts with `ECONFLICT`. `undefined` and `null` both mean no check.
   */
  ifMatch?: { mtime: number; size: number; hash?: string } | null;
  /** Fsync the data before the rename and the folder after it. */
  fsync?: boolean;
  /** Succeed without writing when the bytes on disk already equal `data`. */
  skipIfSame?: boolean;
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

const tempName = (abs: string) => path.join(path.dirname(abs), `.${path.basename(abs)}.tessera-tmp-${crypto.randomBytes(4).toString('hex')}`);

/**
 * The new bytes go to a temporary file first, hashed on the way, so a streamed upload is never held
 * in memory and every check can compare hashes. Then the temporary file replaces the target, or is
 * copied into it in place, or is discarded when the target already holds the same bytes.
 */
async function writeNow(root: string, rel: string, data: WriteData, opts: WriteOptions): Promise<WriteOutcome> {
  if (resolveInside(root, rel) === path.resolve(root)) throw new Error('EISDIR: vault root');
  // A symlinked note keeps its link: the write goes to the real file, which must be inside the vault.
  const abs = await resolveReal(root, rel);
  const ifMatch = opts.ifMatch ?? null;
  const cur = await statOrNull(abs);
  if (ifMatch && (!cur || !cur.isFile())) throw new Error(`ECONFLICT: ${rel} no longer exists`);
  await fs.promises.mkdir(path.dirname(abs), { recursive: true });
  const tmp = tempName(abs);
  let tmpExists = true;
  try {
    const h = crypto.createHash('sha256');
    let size = 0;
    const fh = await fs.promises.open(tmp, 'w');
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
    if (ifMatch && cur) {
      const now = toFileStat(cur);
      if (now.mtime === ifMatch.mtime && now.size === ifMatch.size) expected = cur;
      else {
        const curHash = await sha256File(abs);
        if (ifMatch.hash && curHash === ifMatch.hash) expected = cur;
        else if (cur.size === size && curHash === newHash) unchanged = true;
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

export async function mkdir(root: string, rel: string): Promise<void> {
  await fs.promises.mkdir(await resolveReal(root, rel), { recursive: true });
}

export async function rename(root: string, from: string, to: string): Promise<void> {
  if (resolveInside(root, from) === path.resolve(root) || resolveInside(root, to) === path.resolve(root)) throw new Error('EINVAL: cannot move the vault root');
  const a = await resolveReal(root, from, 'entry');
  const b = await resolveReal(root, to, 'entry');
  if (b.startsWith(a + path.sep)) throw new Error(`EINVAL: cannot move ${from} into itself`);
  await fs.promises.lstat(a);
  const exists = await fs.promises.lstat(b).then(() => true, () => false);
  // Case-only renames on case-insensitive volumes resolve to the same inode, so allow them.
  if (exists && a.toLowerCase() !== b.toLowerCase()) throw new Error(`EEXIST: ${to}`);
  await fs.promises.mkdir(path.dirname(b), { recursive: true });
  await fs.promises.rename(a, b);
}

export async function remove(root: string, rel: string): Promise<void> {
  if (resolveInside(root, rel) === path.resolve(root)) throw new Error('EINVAL: cannot remove the vault root');
  const abs = await resolveReal(root, rel, 'entry');
  await fs.promises.rm(abs, { recursive: true, force: true });
}

export { relativeInside };
