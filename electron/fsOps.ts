import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import type { DirEntry, FileStat } from '../src/core/fs/VaultFS';
import { relativeInside, resolveInside } from './pathGuards';

const STAT_CONCURRENCY = 64;
const READ_CONCURRENCY = 32;
const PROCESS_STARTED = Date.now() - process.uptime() * 1000;
const writes = new Map<string, Promise<FileStat>>();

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

/** Writes via a dot-prefixed temp file in the same folder, then renames over the target. */
export function writeAtomic(root: string, rel: string, data: string | Uint8Array): Promise<FileStat> {
  const key = path.resolve(root, rel);
  const previous = writes.get(key);
  const next = previous ? previous.catch(() => {}).then(() => writeAtomicNow(root, rel, data)) : writeAtomicNow(root, rel, data);
  writes.set(key, next);
  const done = () => { if (writes.get(key) === next) writes.delete(key); };
  void next.then(done, done);
  return next;
}

async function writeAtomicNow(root: string, rel: string, data: string | Uint8Array): Promise<FileStat> {
  if (resolveInside(root, rel) === path.resolve(root)) throw new Error('EISDIR: vault root');
  // A symlinked note keeps its link: the write goes to the real file, which must be inside the vault.
  const abs = await resolveReal(root, rel);
  await fs.promises.mkdir(path.dirname(abs), { recursive: true });
  const tmp = path.join(path.dirname(abs), `.${path.basename(abs)}.tessera-tmp-${crypto.randomBytes(4).toString('hex')}`);
  try {
    await fs.promises.writeFile(tmp, data);
    await fs.promises.rename(tmp, abs);
  } catch (e) {
    await fs.promises.rm(tmp, { force: true }).catch(() => {});
    throw e;
  }
  return toFileStat(await fs.promises.stat(abs));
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
