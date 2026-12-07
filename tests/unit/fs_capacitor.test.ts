import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * In-memory stand-in for `@capacitor/filesystem` 9 on Android. It follows the native plugin's
 * observable contract as read from node_modules/@capacitor/filesystem and ion-android-filesystem 2.0.0:
 * errors carry `code` OS-PLUG-FILE-0008 when a path is missing, readdir returns one level with full
 * stat per child, mtime and ctime are milliseconds, binary data crosses as base64, offset and length
 * slice the bytes before encoding, and a path without `directory` is used as given.
 */
type Node = { type: 'file'; data: Uint8Array; mtime: number; ctime: number } | { type: 'directory'; mtime: number; ctime: number };

const fake = vi.hoisted(() => {
  const state = {
    nodes: new Map<string, Node>(),
    now: 1_700_000_000_000,
    calls: [] as { method: string; path: string }[],
    denied: new Set<string>(),
    native: true,
  };
  return state;
});

const enc = new TextEncoder();
const dec = new TextDecoder();
const b64 = (u: Uint8Array) => Buffer.from(u).toString('base64');
const unb64 = (s: string) => new Uint8Array(Buffer.from(s, 'base64'));

function err(code: number, message: string) {
  return Object.assign(new Error(message), { code: `OS-PLUG-FILE-${String(code).padStart(4, '0')}` });
}

function full(o: { path: string; directory?: string }): string {
  const p = o.path.replace(/\/+$/, '');
  return o.directory ? `${o.directory}:/${p}`.replace(/\/$/, '') : `abs:${p}`;
}
const parent = (k: string) => k.slice(0, k.lastIndexOf('/'));
const base = (k: string) => k.slice(k.lastIndexOf('/') + 1);

function touch(k: string) {
  fake.now += 1000;
  return fake.now;
}

function ensureDirs(k: string, recursive: boolean) {
  const p = parent(k);
  if (p.endsWith(':') || fake.nodes.get(p)?.type === 'directory') return;
  if (!recursive) throw err(11, 'Missing parent directory');
  ensureDirs(p, true);
  const t = touch(p);
  fake.nodes.set(p, { type: 'directory', mtime: t, ctime: t });
}

function guard(method: string, o: { path: string; directory?: string }) {
  const k = full(o);
  fake.calls.push({ method, path: k });
  if (fake.denied.has(k)) throw err(7, 'Unable to do file operation, user denied permission request.');
  return k;
}

function info(k: string, n: Node) {
  return { name: base(k), type: n.type, size: n.type === 'file' ? n.data.length : 4096, mtime: n.mtime, ctime: n.ctime, uri: `file:///${k}` };
}

vi.mock('@capacitor/filesystem', () => {
  const Filesystem = {
    async readFile(o: { path: string; directory?: string; encoding?: string; offset?: number; length?: number }) {
      const k = guard('readFile', o);
      const n = fake.nodes.get(k);
      if (!n || n.type !== 'file') throw err(8, `'readFile' failed because file at '${k}' does not exist.`);
      let bytes = n.data;
      if (fake.native && (o.offset !== undefined || o.length !== undefined)) bytes = bytes.subarray(o.offset ?? 0, o.length ? (o.offset ?? 0) + o.length : undefined);
      return { data: o.encoding ? dec.decode(bytes) : b64(bytes) };
    },
    async writeFile(o: { path: string; directory?: string; data: string; encoding?: string; recursive?: boolean }) {
      const k = guard('writeFile', o);
      ensureDirs(k, !!o.recursive);
      const t = touch(k);
      const prev = fake.nodes.get(k);
      fake.nodes.set(k, { type: 'file', data: o.encoding ? enc.encode(o.data) : unb64(o.data), mtime: t, ctime: prev?.ctime ?? t });
      return { uri: `file:///${k}` };
    },
    async appendFile(o: { path: string; directory?: string; data: string; encoding?: string }) {
      const k = guard('appendFile', o);
      const n = fake.nodes.get(k);
      if (!n || n.type !== 'file') throw err(8, 'does not exist');
      const add = o.encoding ? enc.encode(o.data) : unb64(o.data);
      const data = new Uint8Array(n.data.length + add.length);
      data.set(n.data);
      data.set(add, n.data.length);
      fake.nodes.set(k, { ...n, data, mtime: touch(k) });
    },
    async deleteFile(o: { path: string; directory?: string }) {
      const k = guard('deleteFile', o);
      if (fake.nodes.get(k)?.type !== 'file') throw err(8, 'does not exist');
      fake.nodes.delete(k);
    },
    async mkdir(o: { path: string; directory?: string; recursive?: boolean }) {
      const k = guard('mkdir', o);
      if (fake.nodes.has(k)) throw err(10, `Directory at '${k}' already exists, cannot be overwritten.`);
      ensureDirs(k, !!o.recursive);
      const t = touch(k);
      fake.nodes.set(k, { type: 'directory', mtime: t, ctime: t });
    },
    async rmdir(o: { path: string; directory?: string; recursive?: boolean }) {
      const k = guard('rmdir', o);
      if (fake.nodes.get(k)?.type !== 'directory') throw err(8, 'does not exist');
      const kids = [...fake.nodes.keys()].filter((p) => p.startsWith(k + '/'));
      if (kids.length && !o.recursive) throw err(12, 'Cannot delete directory with children');
      for (const p of [k, ...kids]) fake.nodes.delete(p);
    },
    async readdir(o: { path: string; directory?: string }) {
      const k = guard('readdir', o);
      if (!k.endsWith(':') && fake.nodes.get(k)?.type !== 'directory') throw err(8, `'readdir' failed because file at '${k}' does not exist.`);
      const files = [...fake.nodes].filter(([p]) => parent(p) === k).map(([p, n]) => info(p, n));
      return { files };
    },
    async stat(o: { path: string; directory?: string }) {
      const k = guard('stat', o);
      const n = fake.nodes.get(k);
      if (!n) throw err(8, `'stat' failed because file at '${k}' does not exist.`);
      return info(k, n);
    },
    async rename(o: { from: string; to: string; directory?: string; toDirectory?: string }) {
      const a = guard('rename', { path: o.from, directory: o.directory });
      const b = full({ path: o.to, directory: o.toDirectory ?? o.directory });
      if (!fake.nodes.has(a)) throw err(8, 'does not exist');
      ensureDirs(b, false);
      for (const [p, n] of [...fake.nodes]) {
        if (p !== a && !p.startsWith(a + '/')) continue;
        fake.nodes.delete(p);
        fake.nodes.set(b + p.slice(a.length), n);
      }
    },
    async getUri(o: { path: string; directory?: string }) {
      return { uri: 'file:///' + full(o).split('/').map(encodeURIComponent).join('/') };
    },
  };
  return { Filesystem, Directory: { Documents: 'DOCUMENTS', Library: 'LIBRARY' }, Encoding: { UTF8: 'utf8' } };
});

vi.mock('@capacitor/core', () => ({
  Capacitor: {
    isNativePlatform: () => fake.native,
    convertFileSrc: (u: string) => (u.startsWith('file://') ? 'https://localhost' + u.replace('file://', '/_capacitor_file_') : u),
  },
}));

vi.mock('@capacitor/app', () => ({ App: { addListener: async () => ({ remove: async () => {} }) } }));

const { CapacitorFS } = await import('@/core/fs/capacitor');
const { Directory } = await import('@capacitor/filesystem');

const docs = () => new CapacitorFS('Vault', { directory: Directory.Documents, path: 'Tessera/Vault' });

beforeEach(() => {
  fake.nodes.clear();
  fake.calls.length = 0;
  fake.denied.clear();
  fake.native = true;
});

describe('CapacitorFS over the filesystem plugin', () => {
  it('writes text with parent folders and reads it back', async () => {
    const fs = docs();
    await fs.ensureRoot();
    const st = await fs.writeText('a/b/Note.md', '# Hi\nünïcode ✓');
    expect(st.type).toBe('file');
    expect(st.size).toBe(enc.encode('# Hi\nünïcode ✓').length);
    expect(st.mtime).toBeGreaterThan(1_600_000_000_000);
    expect(await fs.readText('a/b/Note.md')).toBe('# Hi\nünïcode ✓');
    expect((await fs.stat('a/b'))?.type).toBe('folder');
    expect((await fs.stat('a/b'))?.size).toBe(0);
  });

  it('reports missing paths as null or empty and rejects reads', async () => {
    const fs = docs();
    expect(await fs.stat('nope.md')).toBeNull();
    expect(await fs.list('nowhere')).toEqual([]);
    await expect(fs.readText('nope.md')).rejects.toThrow(/does not exist/);
    expect(await fs.readTextMany(['nope.md'])).toEqual([null]);
  });

  it('lets errors other than a missing path through stat', async () => {
    const fs = docs();
    await fs.writeText('x.md', 'x');
    fake.denied.add('DOCUMENTS:/Tessera/Vault/x.md');
    await expect(fs.stat('x.md')).rejects.toThrow(/denied/);
  });

  it('lists recursively without dot entries and lists one folder with them', async () => {
    const fs = docs();
    await fs.writeText('.obsidian/app.json', '{}');
    await fs.writeText('Top.md', 't');
    await fs.writeText('Sub/Deep/Leaf.md', 'l');
    await fs.writeText('Sub/.hidden/x.md', 'h');
    const all = (await fs.listAll()).map((e) => `${e.stat.type}:${e.path}`).sort();
    expect(all).toEqual(['file:Sub/Deep/Leaf.md', 'file:Top.md', 'folder:Sub', 'folder:Sub/Deep']);
    expect((await fs.list('')).map((e) => e.path).sort()).toEqual(['.obsidian', 'Sub', 'Top.md']);
    // One readdir per folder that is walked: root, Sub and Sub/Deep.
    expect(fake.calls.filter((c) => c.method === 'readdir')).toHaveLength(3 + 1);
  });

  it('round-trips binary data across chunk boundaries', async () => {
    const fs = new CapacitorFS('Vault', { directory: Directory.Documents, path: 'Tessera/Vault' }, { chunkBytes: 10 });
    const data = new Uint8Array(100).map((_, i) => (i * 37) % 256);
    await fs.writeBinary('att/blob.bin', data);
    // 10 is rounded down to 9: one write and ten appends, so no base64 chunk carries padding.
    expect(fake.calls.filter((c) => c.method === 'appendFile')).toHaveLength(11);
    fake.calls.length = 0;
    expect(await fs.readBinary('att/blob.bin')).toEqual(data);
    expect(fake.calls.filter((c) => c.method === 'readFile')).toHaveLength(12);
  });

  it('reads whole files when offset and length are unavailable (web implementation)', async () => {
    fake.native = false;
    const fs = new CapacitorFS('Vault', { directory: Directory.Documents, path: 'Tessera/Vault' }, { chunkBytes: 9 });
    const data = new Uint8Array(50).map((_, i) => i);
    await fs.writeBinary('b.bin', data);
    fake.calls.length = 0;
    expect(await fs.readBinary('b.bin')).toEqual(data);
    expect(fake.calls.filter((c) => c.method === 'readFile')).toHaveLength(1);
  });

  it('round-trips an empty binary file and a 2 MB one', async () => {
    const fs = docs();
    await fs.writeBinary('empty.bin', new Uint8Array(0));
    expect(await fs.readBinary('empty.bin')).toEqual(new Uint8Array(0));
    const big = new Uint8Array(2 * 1024 * 1024).map((_, i) => (i * 7) & 0xff);
    await fs.writeBinary('big.bin', big);
    expect((await fs.stat('big.bin'))?.size).toBe(big.length);
    const back = await fs.readBinary('big.bin');
    // toEqual walks a 2 MB array element by element and takes seconds on CI runners.
    expect(back).toBeInstanceOf(Uint8Array);
    expect(back.length).toBe(big.length);
    expect(Buffer.compare(back, big)).toBe(0);
  });

  it('renames across folders and guards the destination', async () => {
    const fs = docs();
    await fs.writeText('A/one.md', '1');
    await fs.writeText('B/two.md', '2');
    await fs.rename('A/one.md', 'C/D/one.md');
    expect(await fs.readText('C/D/one.md')).toBe('1');
    expect(await fs.stat('A/one.md')).toBeNull();
    await expect(fs.rename('C/D/one.md', 'B/two.md')).rejects.toThrow(/EEXIST/);
    await expect(fs.rename('missing.md', 'x.md')).rejects.toThrow(/ENOENT/);
    await expect(fs.rename('C', 'C/D/E')).rejects.toThrow(/EINVAL/);
    await fs.rename('B', 'C/B');
    expect(await fs.readText('C/B/two.md')).toBe('2');
  });

  it('removes files and folders and refuses the root', async () => {
    const fs = docs();
    await fs.writeText('F/a.md', 'a');
    await fs.writeText('F/G/b.md', 'b');
    await fs.writeText('c.md', 'c');
    await fs.remove('F');
    await fs.remove('c.md');
    await fs.remove('never-existed.md');
    expect(await fs.listAll()).toEqual([]);
    await expect(fs.remove('')).rejects.toThrow(/EINVAL/);
  });

  it('mkdir succeeds when the folder exists', async () => {
    const fs = docs();
    await fs.mkdir('X/Y');
    await fs.mkdir('X/Y');
    expect((await fs.stat('X/Y'))?.type).toBe('folder');
  });

  it('passes absolute roots as bare paths so # and ? stay in the name', async () => {
    const fs = new CapacitorFS('Shared', { absolute: '/storage/emulated/0/Documents/Notes' });
    await fs.writeText('C# tips?.md', 'sharp');
    expect(fake.calls.find((c) => c.method === 'writeFile')?.path).toBe('abs:/storage/emulated/0/Documents/Notes/C# tips?.md');
    expect(await fs.readText('C# tips?.md')).toBe('sharp');
    expect(await fs.resourceUrl('img/a #1.png')).toBe('https://localhost/_capacitor_file_/storage/emulated/0/Documents/Notes/img/a%20%231.png');
  });

  it('builds resource URLs for directory roots through getUri', async () => {
    const fs = docs();
    expect(await fs.resourceUrl('pic 1.png')).toBe('https://localhost/_capacitor_file_/DOCUMENTS%3A/Tessera/Vault/pic%201.png');
  });

  it('reports outside changes and ignores its own writes', async () => {
    const fs = docs();
    await fs.writeText('keep.md', 'k');
    await fs.writeText('gone.md', 'g');
    expect(await fs.checkForChanges()).toEqual([]);
    await fs.writeText('own.md', 'mine');
    // Another app edits, adds and deletes files while Tessera is in the background.
    fake.nodes.set('DOCUMENTS:/Tessera/Vault/keep.md', { type: 'file', data: enc.encode('changed!'), mtime: touch(''), ctime: 0 });
    fake.nodes.set('DOCUMENTS:/Tessera/Vault/new.md', { type: 'file', data: enc.encode('n'), mtime: touch(''), ctime: 0 });
    fake.nodes.delete('DOCUMENTS:/Tessera/Vault/gone.md');
    const events = (await fs.checkForChanges()).map((e) => `${e.type}:${e.path}`).sort();
    expect(events).toEqual(['create:new.md', 'delete:gone.md', 'modify:keep.md']);
  });
});
