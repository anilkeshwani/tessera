import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { lstat, readdir, readFile, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { entryParts, unpackTarGz, unpackZip } from '../../electron/readAloud/archives';
import { makeTarGz, makeZip, paxRecord, type TarItem, type ZipItem } from './helpers/read_aloud_archives';

/**
 * The unpackers behind runtime packs. An archive is untrusted even after its checksum matched, so
 * every way a zip or tar can reach outside its folder must fail and leave nothing outside it.
 */

let dir: string;
const LIMITS = { maxFiles: 50, maxBytes: 1_000_000 };

beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'tessera-archives-'));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

function archive(bytes: Buffer, name = 'a.bin'): string {
  const file = path.join(dir, name);
  writeFileSync(file, bytes);
  return file;
}

const zip = (items: ZipItem[], opts = LIMITS) => unpackZip(archive(makeZip(items)), path.join(dir, 'out'), opts);
const tar = (items: TarItem[], opts = LIMITS) => unpackTarGz(archive(makeTarGz(items)), path.join(dir, 'out'), opts);

/** Everything under the test folder, so a write outside `out/` shows up. */
async function tree(): Promise<string[]> {
  const all = await readdir(dir, { recursive: true });
  return all.filter((f) => f !== 'a.bin').sort();
}

describe('entry names', () => {
  it('accepts plain relative names', () => {
    expect(entryParts('pkg/mod.py')).toEqual(['pkg', 'mod.py']);
    expect(entryParts('./python/bin/')).toEqual(['python', 'bin']);
  });

  it.each([
    ['../evil'], ['a/../../evil'], ['a/..'], ['/etc/passwd'], ['C:/x'], ['c:evil'], ['a\\..\\b'], ['a//b'], ['a/./b'], [''], ['./'], ['a\u0000b'], ['a\nb'],
    ['x/'.repeat(40) + 'f'], ['n'.repeat(300)],
  ])('refuses %j', (name) => {
    expect(() => entryParts(name)).toThrow();
  });
});

describe('unpackZip', () => {
  it('unpacks files and folders with their content and plain modes', async () => {
    const r = await zip([
      { name: 'pkg/' },
      { name: 'pkg/__init__.py', data: 'x = 1\n' },
      { name: 'pkg/lib.so', data: Buffer.alloc(3000, 7), mode: 0o100755 },
      { name: 'pkg/stored.txt', data: 'stored', store: true },
      { name: 'pkg/empty', data: '' },
      { name: 'pkg/setuid', data: 's', mode: 0o104777 },
    ]);
    expect(r).toEqual({ files: 5, bytes: 6 + 3000 + 6 + 1, skippedLinks: 0 });
    expect(await readFile(path.join(dir, 'out/pkg/__init__.py'), 'utf8')).toBe('x = 1\n');
    expect((await readFile(path.join(dir, 'out/pkg/lib.so'))).equals(Buffer.alloc(3000, 7))).toBe(true);
    expect((await stat(path.join(dir, 'out/pkg/lib.so'))).mode & 0o7777).toBe(0o755);
    expect((await stat(path.join(dir, 'out/pkg/__init__.py'))).mode & 0o7777).toBe(0o644);
    // Set-user-id and world-write bits never reach the disk.
    expect((await stat(path.join(dir, 'out/pkg/setuid'))).mode & 0o7777).toBe(0o755);
  });

  it.each([
    ['a parent path (zip slip)', [{ name: '../evil.py', data: 'x' }]],
    ['a nested parent path', [{ name: 'pkg/../../evil.py', data: 'x' }]],
    ['an absolute path', [{ name: '/tmp/evil.py', data: 'x' }]],
    ['a backslash path', [{ name: '..\\evil.py', data: 'x' }]],
    ['a symbolic link', [{ name: 'link', data: '/etc/passwd', mode: 0o120777 }]],
    ['a device', [{ name: 'dev', data: '', mode: 0o020644 }]],
    ['a name used twice', [{ name: 'a.py', data: '1' }, { name: 'a.py', data: '2' }]],
    ['names that differ only in case', [{ name: 'A.py', data: '1' }, { name: 'a.py', data: '2' }]],
    ['a file inside a file', [{ name: 'a', data: '1' }, { name: 'a/b', data: '2' }]],
    ['a folder where a file is', [{ name: 'a', data: '1' }, { name: 'a/' }]],
  ] as [string, ZipItem[]][])('refuses %s and writes nothing outside', async (_what, items) => {
    await expect(zip([{ name: 'ok.py', data: 'ok' }, ...items])).rejects.toThrow();
    for (const f of await tree()) expect(f === 'out' || f.startsWith(`out${path.sep}`)).toBe(true);
    expect(await tree()).not.toContain('evil.py');
  });

  it('checks every name before it writes anything', async () => {
    await expect(zip([{ name: 'ok.py', data: 'ok' }, { name: '../evil.py', data: 'x' }])).rejects.toThrow(/Unsafe archive entry/);
    expect(await tree()).toEqual([]);
  });

  it('refuses a local header that names another file than the directory', async () => {
    await expect(zip([{ name: 'good.py', localName: 'evil.py', data: 'x' }])).rejects.toThrow(/differs from the directory|Invalid zip entry header/);
  });

  it('refuses a member that inflates past its declared size', async () => {
    await expect(zip([{ name: 'bomb', data: Buffer.alloc(200_000), declaredSize: 10 }])).rejects.toThrow(/larger than declared/);
    expect((await stat(path.join(dir, 'out/bomb'))).size).toBeLessThan(200_000);
  });

  it('refuses a member with a wrong checksum or a short body', async () => {
    await expect(zip([{ name: 'a', data: 'hello', crc: 1 }])).rejects.toThrow(/checksum/);
    rmSync(path.join(dir, 'out'), { recursive: true });
    await expect(zip([{ name: 'a', data: 'hello', declaredSize: 9 }])).rejects.toThrow(/smaller than declared/);
  });

  it('refuses more files or bytes than declared, before writing', async () => {
    const items = [{ name: 'a', data: 'aaaa' }, { name: 'b', data: 'bbbb' }];
    await expect(zip(items, { maxFiles: 1, maxBytes: 100 })).rejects.toThrow(/more files/);
    await expect(zip(items, { maxFiles: 5, maxBytes: 7 })).rejects.toThrow(/more bytes/);
    expect(await tree()).toEqual([]);
  });

  it('leaves out what the caller skips, after checking its name', async () => {
    const r = await unpackZip(archive(makeZip([{ name: 'pkg/a.py', data: 'a' }, { name: 'pkg-1.0.data/scripts/tool', data: '#!/bin/sh\n' }])), path.join(dir, 'out'), { ...LIMITS, skip: (n) => n.includes('.data/') });
    expect(r.files).toBe(1);
    expect(await tree()).toEqual(['out', 'out/pkg', 'out/pkg/a.py']);
    await expect(unpackZip(archive(makeZip([{ name: 'x.data/../../evil', data: 'x' }])), path.join(dir, 'out2'), { ...LIMITS, skip: () => true })).rejects.toThrow();
  });

  it('refuses a target that exists, a linked archive and files that are not zip', async () => {
    const file = archive(makeZip([{ name: 'a', data: 'a' }]));
    await expect(unpackZip(file, dir, LIMITS)).rejects.toThrow();
    symlinkSync(file, path.join(dir, 'link.zip'));
    await expect(unpackZip(path.join(dir, 'link.zip'), path.join(dir, 'out'), LIMITS)).rejects.toThrow();
    await expect(unpackZip(archive(Buffer.from('not a zip at all, just some text'), 'b.bin'), path.join(dir, 'out'), LIMITS)).rejects.toThrow(/Not a zip/);
    const cut = makeZip([{ name: 'a', data: Buffer.alloc(5000, 1), store: true }]);
    await expect(unpackZip(archive(cut.subarray(0, cut.length - 30), 'c.bin'), path.join(dir, 'out'), LIMITS)).rejects.toThrow();
  });

  it('refuses a target reached through a link', async () => {
    const real = path.join(dir, 'real');
    await expect(unpackZip(archive(makeZip([{ name: 'a', data: 'a' }])), real, LIMITS)).resolves.toBeTruthy();
    symlinkSync(real, path.join(dir, 'out'));
    await expect(zip([{ name: 'b', data: 'b' }])).rejects.toThrow();
    expect(await readdir(real)).toEqual(['a']);
  });
});

describe('unpackTarGz', () => {
  it('unpacks files and folders and keeps only the executable bit', async () => {
    const r = await tar([
      { name: 'python/', type: '5' },
      { name: 'python/bin/python3.12', data: 'binary', mode: 0o4755 },
      { name: 'python/lib/os.py', data: 'import sys\n', mode: 0o666 },
      { name: 'python/big', data: Buffer.alloc(70_000, 3) },
    ]);
    expect(r).toEqual({ files: 3, bytes: 6 + 11 + 70_000, skippedLinks: 0 });
    expect((await stat(path.join(dir, 'out/python/bin/python3.12'))).mode & 0o7777).toBe(0o755);
    expect((await stat(path.join(dir, 'out/python/lib/os.py'))).mode & 0o7777).toBe(0o644);
    expect((await readFile(path.join(dir, 'out/python/big'))).equals(Buffer.alloc(70_000, 3))).toBe(true);
  });

  it('never creates a symbolic or hard link, wherever it points', async () => {
    const r = await tar([
      { name: 'python/bin/python3.12', data: 'binary', mode: 0o755 },
      { name: 'python/bin/python', type: '2', link: 'python3.12' },
      { name: 'python/escape', type: '2', link: '../../../etc' },
      { name: 'python/abs', type: '2', link: '/etc/passwd' },
      { name: 'python/hard', type: '1', link: '/etc/passwd' },
    ]);
    expect(r.skippedLinks).toBe(4);
    expect(await tree()).toEqual(['out', 'out/python', 'out/python/bin', 'out/python/bin/python3.12']);
  });

  it('cannot write through a link the archive tried to plant', async () => {
    // The link is not created, so the file after it lands in a real folder, or clashes; never outside.
    await tar([
      { name: 'python/escape', type: '2', link: '..' },
      { name: 'python/escape/evil.py', data: 'x' },
    ]);
    expect((await lstat(path.join(dir, 'out/python/escape'))).isDirectory()).toBe(true);
    expect(await tree()).not.toContain('evil.py');
  });

  it.each([
    ['a parent path', [{ name: '../evil.py', data: 'x' }]],
    ['a nested parent path', [{ name: 'python/../../evil.py', data: 'x' }]],
    ['an absolute path', [{ name: '/tmp/tessera-evil.py', data: 'x' }]],
    ['a parent path in a pax header', [{ name: 'PaxHeader', type: 'x', data: paxRecord('path', '../evil.py') }, { name: 'innocent', data: 'x' }]],
    ['an absolute path in a GNU long name', [{ name: '././@LongLink', type: 'L', data: '/tmp/tessera-evil.py\0' }, { name: 'innocent', data: 'x' }]],
    ['a character device', [{ name: 'dev', type: '3' }]],
    ['a FIFO', [{ name: 'fifo', type: '6' }]],
    ['a name used twice', [{ name: 'a', data: '1' }, { name: 'a', data: '2' }]],
    ['names that differ only in case', [{ name: 'Readme', data: '1' }, { name: 'README', data: '2' }]],
  ] as [string, TarItem[]][])('refuses %s and writes nothing outside', async (_what, items) => {
    await expect(tar([{ name: 'ok.py', data: 'ok' }, ...items])).rejects.toThrow();
    for (const f of await tree()) expect(f === 'out' || f.startsWith(`out${path.sep}`)).toBe(true);
    expect(await tree()).not.toContain('evil.py');
  });

  it('takes a long name from a pax header', async () => {
    const long = `python/${'d'.repeat(120)}/file.py`;
    await tar([{ name: 'PaxHeader', type: 'x', data: paxRecord('path', long) }, { name: 'short', data: 'body' }]);
    expect(await readFile(path.join(dir, 'out', long), 'utf8')).toBe('body');
  });

  it('refuses more files or bytes than declared', async () => {
    const items = [{ name: 'a', data: 'aaaa' }, { name: 'b', data: 'bbbb' }];
    await expect(tar(items, { maxFiles: 1, maxBytes: 100 })).rejects.toThrow(/more files/);
    rmSync(path.join(dir, 'out'), { recursive: true });
    await expect(tar(items, { maxFiles: 5, maxBytes: 7 })).rejects.toThrow(/more bytes/);
  });

  it('refuses a damaged or cut archive', async () => {
    const good = makeTarGz([{ name: 'a', data: Buffer.alloc(4000, 1) }]);
    await expect(unpackTarGz(archive(good.subarray(0, good.length - 20), 'cut.bin'), path.join(dir, 'out'), LIMITS)).rejects.toThrow();
    await expect(unpackTarGz(archive(Buffer.from('plain text, not gzip'), 'text.bin'), path.join(dir, 'out2'), LIMITS)).rejects.toThrow();
    const raw = Buffer.alloc(1536);
    raw.write('bad-checksum', 0);
    const { gzipSync } = await import('node:zlib');
    await expect(unpackTarGz(archive(gzipSync(raw), 'sum.bin'), path.join(dir, 'out3'), LIMITS)).rejects.toThrow(/Invalid tar header/);
  });

  it('stops when asked', async () => {
    const ctrl = new AbortController();
    ctrl.abort();
    await expect(unpackTarGz(archive(makeTarGz([{ name: 'a', data: 'a' }])), path.join(dir, 'out'), { ...LIMITS, signal: ctrl.signal })).rejects.toThrow();
  });
});

describe('limits and checks added after the security review', () => {
  const sha = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');

  it('counts folders, so an archive of folders alone is refused', async () => {
    const dirs = Array.from({ length: 200 }, (_, i) => ({ name: `d${i}/`, type: '5' }));
    await expect(tar(dirs, { maxFiles: 1, maxBytes: 10 })).rejects.toThrow(/more folders/);
    expect((await readdir(path.join(dir, 'out'))).length).toBeLessThanOrEqual(65);
  });

  it('counts the folders of a zip the same way', async () => {
    const dirs = Array.from({ length: 200 }, (_, i) => ({ name: `d${i}/` }));
    await expect(zip(dirs, { maxFiles: 1, maxBytes: 10 })).rejects.toThrow(/more folders/);
  });

  it('caps the data of skipped entries and link bodies', async () => {
    const big = Buffer.alloc(300_000);
    const opts = { maxFiles: 5, maxBytes: 100_000, maxSkippedBytes: 100_000, skip: (name: string) => name.startsWith('skip/') };
    await expect(unpackTarGz(archive(makeTarGz([{ name: 'skip/a', data: Buffer.alloc(1_200_000) }])), path.join(dir, 'out0'), { ...LIMITS, maxBytes: 100_000, skip: opts.skip })).rejects.toThrow(/skipped data/);
    await expect(unpackTarGz(archive(makeTarGz([{ name: 'skip/a', data: big }])), path.join(dir, 'out'), opts)).rejects.toThrow(/skipped data/);
    await expect(unpackTarGz(archive(makeTarGz([{ name: 'l', type: '2', link: 'x', data: big }])), path.join(dir, 'out2'), opts)).rejects.toThrow(/skipped data/);
    const ok = await unpackTarGz(archive(makeTarGz([{ name: 'skip/a', data: big }, { name: 'b', data: 'b' }])), path.join(dir, 'out3'), { ...opts, maxSkippedBytes: 400_000 });
    expect(ok.files).toBe(1);
  });

  it('hashes the archive it opened and refuses another one before writing', async () => {
    const zipBytes = makeZip([{ name: 'a.txt', data: 'a' }]);
    const tarBytes = makeTarGz([{ name: 'a.txt', data: 'a' }]);
    await expect(unpackZip(archive(zipBytes), path.join(dir, 'out'), { ...LIMITS, sha256: sha(tarBytes) })).rejects.toThrow(/checksum/);
    await expect(unpackTarGz(archive(tarBytes), path.join(dir, 'out'), { ...LIMITS, sha256: sha(zipBytes) })).rejects.toThrow(/checksum/);
    expect(await tree()).toEqual([]);
    expect((await unpackZip(archive(zipBytes), path.join(dir, 'z'), { ...LIMITS, sha256: sha(zipBytes) })).files).toBe(1);
    expect((await unpackTarGz(archive(tarBytes), path.join(dir, 't'), { ...LIMITS, sha256: sha(tarBytes).toUpperCase() })).files).toBe(1);
  });

  it('reads a name prefix only from a POSIX header, never from GNU time fields', async () => {
    await tar([{ name: 'file.txt', data: 'x', magic: 'ustar  \0', tail: '15123456701\0' }]);
    expect(await tree()).toEqual(['out', 'out/file.txt']);
    await unpackTarGz(archive(makeTarGz([{ name: 'file.txt', data: 'x', tail: 'pre' }])), path.join(dir, 'p'), LIMITS);
    expect((await readdir(path.join(dir, 'p'), { recursive: true })).sort()).toEqual(['pre', 'pre/file.txt']);
  });

  it('refuses a zip name that other readers would decode differently', async () => {
    await expect(zip([{ name: 'caf\u00e9.txt', data: 'x', flags: 0 }])).rejects.toThrow(/not ASCII/);
    await zip([{ name: 'caf\u00e9.txt', data: 'x' }]);
    expect(await tree()).toEqual(['out', 'out/caf\u00e9.txt']);
  });
});
