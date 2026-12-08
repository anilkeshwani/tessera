import { describe, expect, it } from 'vitest';
import path from 'node:path';
import { addressableNames, matchOtherSpelling, resolveReal, setDuplicateLogger, type ResolveIO } from '../../electron/fsOps';

const NFC = 'caf\u00e9.md';
const NFD = NFC.normalize('NFD');
const ROOT = '/vault';

type Node = 'dir' | 'file' | { link: string };

/** A fake tree: keys are absolute paths. Symlinks are followed segment by segment like realpath does. */
function fakeIO(nodes: Record<string, Node>, reads: string[] = []): ResolveIO {
  const all: Record<string, Node> = { '/': 'dir', ...nodes };
  const enoent = (p: string) => Object.assign(new Error(`ENOENT: ${p}`), { code: 'ENOENT' });
  const real = (p: string, depth = 0): string => {
    if (depth > 20) throw Object.assign(new Error('ELOOP'), { code: 'ELOOP' });
    let cur = '/';
    const parts = p.split('/').filter(Boolean);
    for (let i = 0; i < parts.length; i++) {
      const next = path.join(cur, parts[i]);
      const n = all[next];
      if (!n) throw enoent(p);
      if (typeof n === 'object') return real(path.join(n.link, ...parts.slice(i + 1)), depth + 1);
      cur = next;
    }
    return cur;
  };
  return {
    realpath: async (p) => real(p),
    lstat: async (p) => {
      const n = all[p];
      if (!n) throw enoent(p);
      return { isSymbolicLink: () => typeof n === 'object' };
    },
    readdir: async (p) => {
      reads.push(p);
      return Object.keys(all)
        .filter((k) => k !== p && path.dirname(k) === p)
        .map((k) => path.basename(k));
    },
  };
}

const base: Record<string, Node> = { '/vault': 'dir' };

describe('matchOtherSpelling', () => {
  it('returns the one entry with the same NFC form', () => {
    expect(matchOtherSpelling(['a.md', NFD], NFC)).toBe(NFD);
  });
  it('returns null when nothing matches', () => {
    expect(matchOtherSpelling(['a.md', 'cafe.md'], NFC)).toBeNull();
  });
  it('throws ENOENT when two other spellings match', () => {
    const a = 'a\u0323\u0301';
    const b = 'a\u0301\u0323';
    expect(a.normalize('NFC')).toBe(b.normalize('NFC'));
    expect(() => matchOtherSpelling([a, b], a.normalize('NFC'))).toThrow(/ENOENT/);
  });
  it('refuses a match whose hidden-ness differs', () => {
    expect(matchOtherSpelling(['.' + NFD], NFC)).toBeNull();
    expect(matchOtherSpelling([NFD], '.' + NFC)).toBeNull();
    expect(matchOtherSpelling(['.' + NFD], '.' + NFC)).toBe('.' + NFD);
  });
});

describe('resolveReal with other Unicode spellings', () => {
  it('uses the NFD name on disk for an NFC request and reads the folder once', async () => {
    const reads: string[] = [];
    const io = fakeIO({ ...base, [`/vault/${NFD}`]: 'file' }, reads);
    expect(await resolveReal(ROOT, NFC, 'follow', io)).toBe(`/vault/${NFD}`);
    expect(reads).toEqual(['/vault']);
  });

  it('does not read any folder on an exact hit', async () => {
    const reads: string[] = [];
    const io = fakeIO({ ...base, [`/vault/${NFC}`]: 'file', [`/vault/${NFD}`]: 'file' }, reads);
    expect(await resolveReal(ROOT, NFC, 'follow', io)).toBe(`/vault/${NFC}`);
    expect(reads).toEqual([]);
  });

  it('adopts a folder segment and finds the exact child below it', async () => {
    const dirNfd = 'd\u00e9j\u00e0'.normalize('NFD');
    const io = fakeIO({ ...base, [`/vault/${dirNfd}`]: 'dir', [`/vault/${dirNfd}/n.md`]: 'file' });
    expect(await resolveReal(ROOT, 'd\u00e9j\u00e0/n.md', 'follow', io)).toBe(`/vault/${dirNfd}/n.md`);
  });

  it('creates under the requested NFC name when no spelling exists', async () => {
    const reads: string[] = [];
    const io = fakeIO({ ...base, '/vault/other.md': 'file' }, reads);
    expect(await resolveReal(ROOT, NFC, 'follow', io)).toBe(`/vault/${NFC}`);
    expect(reads).toEqual(['/vault']);
    expect(await resolveReal(ROOT, `new/${NFC}`, 'follow', io)).toBe(`/vault/new/${NFC}`);
  });

  it('skips the folder read for ASCII names', async () => {
    const reads: string[] = [];
    const io = fakeIO(base, reads);
    expect(await resolveReal(ROOT, 'new.md', 'follow', io)).toBe('/vault/new.md');
    expect(reads).toEqual([]);
  });

  it('fails with ENOENT when two spellings match and none is exact', async () => {
    const a = 'a\u0323\u0301';
    const b = 'a\u0301\u0323';
    const io = fakeIO({ ...base, [`/vault/${a}`]: 'file', [`/vault/${b}`]: 'file' });
    await expect(resolveReal(ROOT, a.normalize('NFC'), 'follow', io)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('leaves the entry itself unfollowed for rename and remove', async () => {
    const io = fakeIO({ ...base, [`/vault/${NFD}`]: { link: '/vault/target' }, '/vault/target': 'file' });
    expect(await resolveReal(ROOT, NFC, 'entry', io)).toBe(`/vault/${NFD}`);
  });

  it('refuses a matched symlink that points outside the vault', async () => {
    const io = fakeIO({ ...base, '/outside': 'dir', '/outside/x': 'file', [`/vault/${NFD}`]: { link: '/outside/x' } });
    await expect(resolveReal(ROOT, NFC, 'follow', io)).rejects.toThrow(/EACCES/);
  });

  it('refuses a matched dangling symlink', async () => {
    const io = fakeIO({ ...base, [`/vault/${NFD}`]: { link: '/vault/gone' } });
    await expect(resolveReal(ROOT, NFC, 'follow', io)).rejects.toThrow(/EACCES: dangling/);
  });

  it('refuses to read a folder reached through a symlink out of the vault', async () => {
    const reads: string[] = [];
    const io = fakeIO({ ...base, '/outside': 'dir', [`/outside/${NFD}`]: 'file', '/vault/link': { link: '/outside' } }, reads);
    await expect(resolveReal(ROOT, `link/${NFC}`, 'follow', io)).rejects.toThrow(/EACCES/);
    expect(reads).toEqual([]);
  });

  it('follows a matched symlinked folder that stays inside the vault', async () => {
    const dirNfd = '\u00e9'.normalize('NFD');
    const io = fakeIO({ ...base, '/vault/real': 'dir', '/vault/real/n.md': 'file', [`/vault/${dirNfd}`]: { link: '/vault/real' } });
    expect(await resolveReal(ROOT, '\u00e9/n.md', 'follow', io)).toBe('/vault/real/n.md');
  });

  it('does not turn a visible request into a hidden entry', async () => {
    const io = fakeIO({ ...base, [`/vault/.${NFD}`]: 'file' });
    expect(await resolveReal(ROOT, NFC, 'follow', io)).toBe(`/vault/${NFC}`);
  });

  it('adopts a hidden name when the request is hidden too', async () => {
    const io = fakeIO({ ...base, [`/vault/.${NFD}`]: 'file' });
    expect(await resolveReal(ROOT, `.${NFC}`, 'follow', io)).toBe(`/vault/.${NFD}`);
  });

  it('still rejects paths that escape lexically', async () => {
    await expect(resolveReal(ROOT, '../x', 'follow', fakeIO(base))).rejects.toThrow(/EACCES/);
  });
});

describe('addressableNames', () => {
  it('keeps every name when no two share an NFC form', () => {
    expect(addressableNames(['a', NFD, 'b'], '')).toEqual(['a', NFD, 'b']);
  });

  it('keeps only the NFC spelling of a duplicate and logs the folder once', () => {
    const lines: string[] = [];
    setDuplicateLogger((m) => lines.push(m));
    expect(addressableNames([NFD, NFC, 'x'], 'notes')).toEqual([NFC, 'x']);
    addressableNames([NFD, NFC], 'notes');
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('notes');
    expect(lines[0]).not.toContain('caf');
    setDuplicateLogger(null);
  });

  it('lists neither spelling when none is byte-exact NFC', () => {
    const a = 'a\u0323\u0301';
    const b = 'a\u0301\u0323';
    expect(addressableNames([a, b], '')).toEqual([]);
  });
});
