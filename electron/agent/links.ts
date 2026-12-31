import fs from 'node:fs';
import path from 'node:path';
import { relativeInside } from '../pathGuards';

const MAX_LINKS = 5000;
const MAX_ENTRIES = 200_000;

const missing = (err: unknown) => (err as NodeJS.ErrnoException).code === 'ENOENT';

async function realPath(abs: string): Promise<string | null> {
  const tail: string[] = [];
  for (let cur = abs; ; cur = path.dirname(cur)) {
    try {
      const real = await fs.promises.realpath(cur);
      // Joining `..` onto a real path would resolve it by spelling and could name another file.
      return tail.includes('..') ? null : path.join(real, ...tail);
    } catch (err) {
      if (!missing(err) || cur === path.dirname(cur)) return null;
    }
    // A dangling link is written through, so its own location says nothing about where that leads.
    const absent = await fs.promises.lstat(cur).then(() => false, missing);
    if (!absent) return null;
    tail.unshift(path.basename(cur));
  }
}

export function realPaths(paths: string[]): Promise<(string | null)[]> {
  return Promise.all(paths.map(realPath));
}

export async function symlinks(root: string, limits = { links: MAX_LINKS, entries: MAX_ENTRIES }): Promise<{ path: string; target: string | null }[]> {
  const realRoot = await fs.promises.realpath(root);
  const out: { path: string; target: string | null }[] = [];
  let visited = 0;
  const dirs = [''];
  for (let next = 0; next < dirs.length; next++) {
    const rel = dirs[next];
    const entries = await fs.promises.readdir(path.join(realRoot, rel), { withFileTypes: true }).catch((err: NodeJS.ErrnoException) => {
      // Any other failure could hide links, so it fails the whole scan.
      if (err.code === 'ENOENT' || err.code === 'ENOTDIR') return [];
      throw err;
    });
    for (const e of entries) {
      if (e.name === '.git' || e.name === '.trash') continue;
      // A partial list would leave some links unchecked, so a vault past the limits gets no list at all.
      if (++visited > limits.entries || out.length >= limits.links) throw new Error('The vault has too many files or symbolic links to check.');
      const child = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) dirs.push(child);
      else if (e.isSymbolicLink()) {
        const real = await fs.promises.realpath(path.join(realRoot, child)).catch(() => null);
        out.push({ path: child.normalize('NFC'), target: real === null ? null : relativeInside(realRoot, real) });
      }
    }
  }
  return out;
}
