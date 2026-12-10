import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readdir, readFile, realpath, rename, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ENGINE_RUNTIMES, RUNTIME_PARTS } from '../../electron/readAloud/runtimeCatalog';
import { RuntimePacks, type EngineRuntime, type RuntimePart } from '../../electron/readAloud/runtimePacks';
import { makeTarGz, makeZip, type TarItem, type ZipItem } from './helpers/read_aloud_archives';

const PY = 'cpython-3-12';
const WA = 'wheel-a-1-0';
const WB = 'wheel-b-1-0';
const PART_ID = /^[a-z0-9][a-z0-9-]{0,63}$/;

interface Built {
  id: string;
  file: string;
  bytes: Buffer;
  /** Files that end up on disk, by path under `content/`. */
  kept: Record<string, string>;
  part: Omit<RuntimePart, 'url'>;
}

const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
const size = (kept: Record<string, string>) => Object.values(kept).reduce((n, s) => n + Buffer.byteLength(s), 0);

function pythonArchive(extra: TarItem[] = []): Built {
  const kept = { 'python/bin/python3.12': 'interpreter', 'python/lib/python3.12/os.py': 'import sys\n' };
  const bytes = makeTarGz([
    { name: 'python/bin/python3.12', data: kept['python/bin/python3.12'], mode: 0o755 },
    { name: 'python/bin/python3', type: '2', link: 'python3.12' },
    { name: 'python/bin/pip3', data: 'pip script', mode: 0o755 },
    { name: 'python/lib/python3.12/os.py', data: kept['python/lib/python3.12/os.py'] },
    { name: 'python/lib/python3.12/site-packages/pip/__init__.py', data: 'pip' },
    ...extra,
  ]);
  return built(PY, `${PY}.tar.gz`, bytes, kept, 'python');
}

function wheelArchive(id: string, kept: Record<string, string>, extra: ZipItem[] = [], pad = 0): Built {
  const items: ZipItem[] = Object.entries(kept).map(([name, data]) => ({ name, data }));
  if (pad) items.push({ name: `${id}/blob.bin`, data: randomBytes(pad), store: true });
  const bytes = makeZip([...items, ...extra]);
  return built(id, `${id}.whl`, bytes, pad ? { ...kept, [`${id}/blob.bin`]: 'x'.repeat(pad) } : kept, 'wheel');
}

function built(id: string, file: string, bytes: Buffer, kept: Record<string, string>, kind: RuntimePart['kind']): Built {
  return { id, file, bytes, kept, part: { name: id, version: '1', kind, bytes: bytes.length, sha256: sha(bytes), files: Object.keys(kept).length, unpackedBytes: size(kept), license: 'MIT' } };
}

const wheelA = () => wheelArchive(WA, { 'a/__init__.py': 'A = 1\n', 'a-1.0.dist-info/METADATA': 'Name: a\n' }, [{ name: 'a-1.0.data/scripts/tool', data: '#!/bin/sh\n', mode: 0o100755 }]);
const wheelB = () => wheelArchive(WB, { 'b/__init__.py': 'B = 2\n' });

const exists = (p: string) => stat(p).then(() => true, () => false);
const names = async (dir: string) => (await readdir(dir).catch(() => [])).sort();

async function allFiles(dir: string): Promise<string[]> {
  return (await readdir(dir, { recursive: true }).catch(() => [])).map(String);
}

describe('read aloud runtime packs', () => {
  let tmp: string;
  let root: string;
  let base: string;
  let seen: { url: string; range?: string }[];
  let served: Map<string, Buffer>;
  let stall: { url: string; head: number } | undefined;
  let release: (() => void) | undefined;
  let server: ReturnType<typeof createServer>;

  function serve(req: IncomingMessage, res: ServerResponse) {
    const url = req.url ?? '';
    const range = req.headers.range;
    seen.push({ url, range });
    const body = served.get(url);
    if (!body) {
      res.writeHead(404).end();
      return;
    }
    const start = range ? Number(/^bytes=(\d+)-$/.exec(range)?.[1]) : 0;
    const bytes = body.subarray(start);
    const headers: Record<string, string | number> = { 'Content-Length': bytes.length };
    if (range) headers['Content-Range'] = `bytes ${start}-${body.length - 1}/${body.length}`;
    res.writeHead(range ? 206 : 200, headers);
    if (stall && stall.url === url && !range) {
      res.write(bytes.subarray(0, stall.head));
      // The rest waits until the test lets it go, so an abort always lands mid-download.
      release = () => res.end(bytes.subarray(stall!.head));
      return;
    }
    res.end(bytes);
  }

  beforeEach(async () => {
    tmp = await realpath(await mkdtemp(path.join(os.tmpdir(), 'tessera-test-packs-')));
    root = path.join(tmp, 'runtime');
    seen = [];
    served = new Map();
    stall = undefined;
    release = undefined;
    server = createServer(serve);
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Missing fixture server address');
    base = `http://127.0.0.1:${address.port}`;
  });

  afterEach(async () => {
    release?.();
    const closed = new Promise<void>((resolve) => server.close(() => resolve()));
    server.closeAllConnections();
    await closed;
    await rm(tmp, { recursive: true, force: true });
  });

  /** Serves the archives and returns a catalog of them with engines `a` (python + wheel a) and `b` (also wheel b). */
  function catalog(archives: Built[]) {
    const parts: Record<string, RuntimePart> = {};
    for (const a of archives) {
      served.set(`/${a.file}`, a.bytes);
      parts[a.id] = { ...a.part, url: `${base}/${a.file}` };
    }
    const engine = (wheels: string[]): EngineRuntime => ({ arch: ['arm64'], minMacOS: 14, python: PY, wheels, helperEngine: 'fake', notices: ['n'] });
    return { parts, engines: { a: engine([WA]), b: engine([WA, WB]) } };
  }

  function packs(archives: Built[], tweak?: (c: ReturnType<typeof catalog>) => void) {
    const c = catalog(archives);
    tweak?.(c);
    return new RuntimePacks({ root, ...c, allowHttpLoopback: true });
  }

  const standard = () => [pythonArchive(), wheelA(), wheelB()];
  const hits = (file: string) => seen.filter((s) => s.url === `/${file}`);
  const none = () => {};
  const partDir = (id: string) => path.join(root, 'parts', id);

  it('reports every part as missing before anything is installed and makes no request', async () => {
    const all = standard();
    const status = await packs(all).status('b');
    expect(status.parts.map((p) => [p.id, p.installed])).toEqual([[PY, false], [WA, false], [WB, false]]);
    expect(status.complete).toBe(false);
    expect(status.missingBytes).toBe(all.reduce((n, a) => n + a.bytes.length, 0));
    expect(status.pendingBytes).toBe(0);
    expect(seen).toEqual([]);
  });

  it('downloads each archive once, unpacks it, marks it, removes the archive and reports monotonic progress', async () => {
    const all = standard();
    const p = packs(all);
    const calls: [number, number][] = [];
    await p.install('a', (received, total) => calls.push([received, total]));

    const needed = [all[0], all[1]];
    const total = needed.reduce((n, a) => n + a.bytes.length, 0);
    for (const a of needed) expect(hits(a.file)).toHaveLength(1);
    expect(seen).toHaveLength(2);
    expect(calls.length).toBeGreaterThan(0);
    expect(calls.every(([, t]) => t === total)).toBe(true);
    for (let i = 1; i < calls.length; i++) expect(calls[i][0]).toBeGreaterThanOrEqual(calls[i - 1][0]);
    expect(calls.at(-1)).toEqual([total, total]);

    for (const a of needed) {
      const marker = JSON.parse(await readFile(path.join(partDir(a.id), 'part.json'), 'utf8'));
      expect(marker.sha256).toBe(a.part.sha256);
      for (const [file, text] of Object.entries(a.kept)) expect(await readFile(path.join(partDir(a.id), 'content', file), 'utf8')).toBe(text);
      expect(await exists(path.join(root, 'archives', a.id))).toBe(false);
    }
    expect((await stat(path.join(partDir(PY), 'content/python/bin/python3.12'))).mode & 0o777).toBe(0o755);

    const status = await p.status('a');
    expect(status.complete).toBe(true);
    expect(status.missingBytes).toBe(0);
    expect(status.parts.every((x) => x.installed)).toBe(true);
  });

  it('leaves pip, site-packages and symbolic links of the Python archive out', async () => {
    await packs(standard()).install('a', none);
    const files = await allFiles(path.join(partDir(PY), 'content'));
    expect(files).toContain('python/lib/python3.12/os.py');
    expect(files).not.toContain('python/bin/pip3');
    expect(files).not.toContain('python/bin/python3');
    expect(files.some((f) => f.includes('site-packages') || f.includes('pip'))).toBe(false);
  });

  it('leaves out a wheel .data scripts entry', async () => {
    await packs(standard()).install('a', none);
    const files = await allFiles(path.join(partDir(WA), 'content'));
    expect(files).toContain('a/__init__.py');
    expect(files.some((f) => f.includes('.data'))).toBe(false);
  });

  it('refuses a wheel with a .data purelib entry and leaves no part folder', async () => {
    const bad = wheelArchive(WA, { 'a/__init__.py': 'A = 1\n' }, [{ name: 'a-1.0.data/purelib/x.py', data: 'x = 1\n' }]);
    // The declared counts cover the purelib file too, so only the layout rule can refuse it.
    bad.part.files += 1;
    bad.part.unpackedBytes += 6;
    const p = packs([pythonArchive(), bad, wheelB()]);
    await expect(p.install('a', none)).rejects.toThrow(/Unsupported wheel layout/);
    expect(await exists(partDir(WA))).toBe(false);
    expect((await p.status('a')).complete).toBe(false);
  });

  it('shares the interpreter and wheels between engines so a second engine fetches only what it lacks', async () => {
    const all = standard();
    const p = packs(all);
    await p.install('a', none);
    seen.length = 0;
    const before = await p.status('b');
    expect(before.missingBytes).toBe(all[2].bytes.length);
    expect(before.parts.map((x) => x.installed)).toEqual([true, true, false]);
    await p.install('b', none);
    expect(seen.map((s) => s.url)).toEqual([`/${WB}.whl`]);
    expect((await p.status('b')).complete).toBe(true);
  });

  it('fetches shared archives once when two engines install at the same time', async () => {
    const all = standard();
    const p = packs(all);
    await Promise.all([p.install('a', none), p.install('b', none)]);
    for (const a of all) expect(hits(a.file)).toHaveLength(1);
    expect((await p.status('a')).complete).toBe(true);
    expect((await p.status('b')).complete).toBe(true);
  });

  it('rejects a checksum mismatch, keeps the parts installed before it and unpacks nothing of the bad archive', async () => {
    const all = standard();
    const p = packs(all);
    served.set(`/${WB}.whl`, Buffer.alloc(all[2].bytes.length, 9));
    await expect(p.install('b', none)).rejects.toThrow(/checksum mismatch/);
    const status = await p.status('b');
    expect(status.parts.map((x) => x.installed)).toEqual([true, true, false]);
    expect(await names(path.join(root, 'parts'))).toEqual([WA, PY].sort());
    expect(await exists(partDir(WB))).toBe(false);
  });

  it.each([
    ['wheel', WA, () => [pythonArchive(), wheelArchive(WA, { 'a/__init__.py': 'A = 1\n' }, [{ name: '../evil.py', data: 'evil' }]), wheelB()]],
    ['Python archive', PY, () => [pythonArchive([{ name: '../evil.py', data: 'evil' }]), wheelA(), wheelB()]],
  ] as const)('refuses a %s whose entry climbs out of its folder', async (_label, badId, make) => {
    const all = make();
    // The archive matches its pinned SHA-256 and the counts allow the extra file, so only the unpacker can refuse it.
    const bad = all.find((a) => a.id === badId)!;
    bad.part.files += 1;
    bad.part.unpackedBytes += 4;
    const p = packs(all);
    await expect(p.install('a', none)).rejects.toThrow(/Unsafe archive entry name/);
    expect(await exists(partDir(bad.id))).toBe(false);
    expect((await allFiles(tmp)).filter((f) => path.basename(f) === 'evil.py')).toEqual([]);
  });

  it.each([
    ['files', { files: -1 }, /more files than declared/],
    ['bytes', { unpackedBytes: -1 }, /more bytes than declared/],
  ] as const)('refuses a wheel that holds more %s than the catalog declares', async (_label, delta, message) => {
    const all = standard();
    const p = packs(all, (c) => {
      const part = c.parts[WA];
      c.parts[WA] = { ...part, files: part.files + (('files' in delta) ? delta.files : 0), unpackedBytes: part.unpackedBytes + (('unpackedBytes' in delta) ? delta.unpackedBytes : 0) };
    });
    await expect(p.install('a', none)).rejects.toThrow(message);
    expect(await exists(partDir(WA))).toBe(false);
  });

  describe('paths', () => {
    it('throws before the pack is downloaded', async () => {
      await expect(packs(standard()).paths('a')).rejects.toThrow(/not downloaded/);
    });

    it('returns the interpreter, the wheel folders in order and every read root once installed', async () => {
      const p = packs(standard());
      await p.install('b', none);
      const result = await p.paths('b');
      expect(result.python).toBe(await realpath(path.join(partDir(PY), 'content/python/bin/python3.12')));
      expect(result.sitePaths).toEqual([await realpath(path.join(partDir(WA), 'content')), await realpath(path.join(partDir(WB), 'content'))]);
      expect(result.sitePaths.every((s) => s.endsWith(`${path.sep}content`))).toBe(true);
      expect([...result.readRoots].sort()).toEqual([await realpath(path.join(partDir(PY), 'content')), ...result.sitePaths].sort());
    });
  });

  describe('tampering', () => {
    it('does not treat a link in place of a part folder as installed', async () => {
      const p = packs(standard());
      await p.install('a', none);
      const elsewhere = path.join(tmp, 'elsewhere');
      await rename(partDir(WA), elsewhere);
      await symlink(elsewhere, partDir(WA));
      expect((await p.status('a')).parts.map((x) => x.installed)).toEqual([true, false]);
      await expect(p.paths('a')).rejects.toThrow(/not downloaded/);
    });

    it('does not treat a marker with another SHA-256 as installed', async () => {
      const p = packs(standard());
      await p.install('a', none);
      await writeFile(path.join(partDir(WA), 'part.json'), JSON.stringify({ id: WA, sha256: '0'.repeat(64) }));
      expect((await p.status('a')).parts.map((x) => x.installed)).toEqual([true, false]);
    });

    it('does not treat a marker with corrupt JSON as installed', async () => {
      const p = packs(standard());
      await p.install('a', none);
      await writeFile(path.join(partDir(WA), 'part.json'), '{"sha256": ');
      expect((await p.status('a')).parts.map((x) => x.installed)).toEqual([true, false]);
      await expect(p.paths('a')).rejects.toThrow(/not downloaded/);
    });
  });

  describe('sweep', () => {
    it('keeps what the listed engines need and deletes the rest', async () => {
      const p = packs(standard());
      await p.install('a', none);
      await p.install('b', none);
      await p.sweep(['a']);
      expect(await names(path.join(root, 'parts'))).toEqual([PY, WA].sort());
      await p.sweep([]);
      expect(await names(path.join(root, 'parts'))).toEqual([]);
    });

    it('deletes stale temp folders and archive folders of unknown parts', async () => {
      const p = packs(standard());
      await p.install('a', none);
      const stale = path.join(root, 'parts', `.tmp-${WB}-${randomUUID()}`);
      const leftover = path.join(root, 'archives', 'unknown-part');
      await mkdir(stale, { recursive: true });
      await mkdir(leftover, { recursive: true });
      await writeFile(path.join(leftover, 'half.whl'), 'partial');
      await p.sweep(['a']);
      expect(await exists(stale)).toBe(false);
      expect(await exists(leftover)).toBe(false);
      expect(await names(path.join(root, 'parts'))).toEqual([PY, WA].sort());
    });

    it('ignores an engine id that has no runtime pack', async () => {
      const p = packs(standard());
      await p.install('a', none);
      await p.sweep(['a', 'no-such-engine']);
      expect((await p.status('a')).complete).toBe(true);
    });
  });

  it('fetches only the new archive after the catalog pins another wheel version and sweeps the old one', async () => {
    const first = packs(standard());
    await first.install('a', none);
    seen.length = 0;

    const upgraded = wheelArchive('wheel-a-2-0', { 'a/__init__.py': 'A = 2\n' });
    const second = packs([pythonArchive(), upgraded], (c) => {
      c.engines.a = { ...c.engines.a, wheels: ['wheel-a-2-0'] };
    });
    const status = await second.status('a');
    expect(status.complete).toBe(false);
    expect(status.parts.map((x) => x.installed)).toEqual([true, false]);
    expect(status.missingBytes).toBe(upgraded.bytes.length);

    await second.install('a', none);
    expect(seen.map((s) => s.url)).toEqual(['/wheel-a-2-0.whl']);
    expect(await names(path.join(root, 'parts'))).toEqual([PY, WA, 'wheel-a-2-0'].sort());
    await second.sweep(['a']);
    expect(await names(path.join(root, 'parts'))).toEqual([PY, 'wheel-a-2-0'].sort());
    expect((await second.status('a')).complete).toBe(true);
  });

  describe('abort', () => {
    it('rejects with an AbortError and installs nothing when the signal is already aborted', async () => {
      const p = packs(standard());
      const controller = new AbortController();
      controller.abort();
      await expect(p.install('a', none, controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
      expect(await names(path.join(root, 'parts'))).toEqual([]);
      expect((await p.status('a')).complete).toBe(false);
    });

    it('resumes with a Range request after an abort in the middle of a download', async () => {
      const big = wheelArchive(WA, { 'a/__init__.py': 'A = 1\n' }, [], 200_000);
      stall = { url: `/${WA}.whl`, head: 65_536 };
      const p = packs([pythonArchive(), big, wheelB()]);
      const controller = new AbortController();
      const first = p.install('a', none, controller.signal);
      const settled = first.then(() => 'done', (err: Error) => err.name);
      await expect.poll(() => hits(`${WA}.whl`).length, { timeout: 20_000 }).toBeGreaterThan(0);
      await new Promise((r) => setTimeout(r, 300));
      controller.abort();
      release?.();
      expect(await settled).toBe('AbortError');
      expect(await exists(partDir(WA))).toBe(false);

      await p.install('a', none);
      expect(hits(`${WA}.whl`).some((s) => s.range !== undefined)).toBe(true);
      expect((await p.status('a')).complete).toBe(true);
    }, 30_000);
  });

  describe('partIds', () => {
    const base = { arch: ['arm64'], minMacOS: 14, helperEngine: 'fake', notices: ['n'] };
    const part = (kind: RuntimePart['kind']): RuntimePart => ({ name: 'x', version: '1', kind, url: 'https://example.invalid/x', bytes: 1, sha256: '0'.repeat(64), files: 1, unpackedBytes: 1, license: 'MIT' });
    const make = (engines: Record<string, EngineRuntime>, parts: Record<string, RuntimePart>) => new RuntimePacks({ root, parts, engines });

    it('throws for an unknown engine', () => {
      expect(() => make({}, {}).partIds('nope')).toThrow(/No runtime pack/);
    });

    it('throws for an engine that names an unknown part', () => {
      const p = make({ e: { ...base, python: PY, wheels: ['wheel-missing'] } }, { [PY]: part('python') });
      expect(() => p.partIds('e')).toThrow(/Unknown runtime part/);
    });

    it('throws for an engine whose interpreter part is a wheel', () => {
      const p = make({ e: { ...base, python: WA, wheels: [] } }, { [WA]: part('wheel') });
      expect(() => p.partIds('e')).toThrow(/Invalid runtime pack/);
    });

    it('lists the interpreter first and each part once', () => {
      const p = make({ e: { ...base, python: PY, wheels: [WA, WB, WA] } }, { [PY]: part('python'), [WA]: part('wheel'), [WB]: part('wheel') });
      expect(p.partIds('e')).toEqual([PY, WA, WB]);
    });
  });

  describe('the shipped catalog', () => {
    const parts = Object.entries(RUNTIME_PARTS);
    const engines = Object.entries(ENGINE_RUNTIMES);
    const isCount = (n: number) => Number.isSafeInteger(n) && n > 0;

    it('gives every part a valid id, checksum, sizes and license', () => {
      expect(parts.length).toBeGreaterThan(0);
      for (const [id, part] of parts) {
        expect(id, id).toMatch(PART_ID);
        expect(part.sha256, id).toMatch(/^[0-9a-f]{64}$/);
        for (const n of [part.bytes, part.files, part.unpackedBytes]) expect(isCount(n), id).toBe(true);
        expect(part.unpackedBytes, id).toBeGreaterThanOrEqual(part.bytes / 2);
        expect(part.license.trim(), id).not.toBe('');
      }
    });

    it('fetches every part over https from PyPI file hosting or GitHub', () => {
      for (const [id, part] of parts) {
        const url = new URL(part.url);
        expect(url.protocol, id).toBe('https:');
        expect(['files.pythonhosted.org', 'github.com'], id).toContain(url.hostname);
      }
    });

    it('pins wheels built for CPython 3.12 on Apple silicon or for any platform', () => {
      for (const [id, part] of parts.filter(([, p]) => p.kind === 'wheel')) {
        const file = decodeURIComponent(new URL(part.url).pathname.split('/').pop()!);
        expect(file, id).toMatch(/\.whl$/);
        const [pyTag, abiTag, platform] = file.slice(0, -4).split('-').slice(-3);
        expect(platform === 'any' || /^macosx_\d+_\d+_(arm64|universal2)$/.test(platform), `${id} platform ${platform}`).toBe(true);
        const fits = pyTag.split('.').some((tag) => {
          if (tag === 'py3' || tag === 'cp312') return true;
          const m = /^cp3(\d+)$/.exec(tag);
          return !!m && abiTag === 'abi3' && Number(m[1]) <= 12;
        });
        expect(fits, `${id} python tag ${pyTag}`).toBe(true);
      }
    });

    it('has exactly one interpreter part, a tar.gz, and wheel parts for the rest', () => {
      const pythons = parts.filter(([, p]) => p.kind === 'python');
      expect(pythons).toHaveLength(1);
      expect(new URL(pythons[0][1].url).pathname).toMatch(/\.tar\.gz$/);
      expect(new Set(engines.map(([, e]) => e.python))).toEqual(new Set([pythons[0][0]]));
    });

    it('gives every engine resolvable parts, Apple silicon only, macOS 14 or later and notices', () => {
      const packs = new RuntimePacks({ root: path.join(os.tmpdir(), 'tessera-test-packs-unused'), parts: RUNTIME_PARTS, engines: ENGINE_RUNTIMES });
      expect(engines.length).toBeGreaterThan(0);
      for (const [id, engine] of engines) {
        const ids = packs.partIds(id);
        expect(ids, id).toHaveLength(1 + engine.wheels.length);
        expect(engine.arch, id).toEqual(['arm64']);
        expect(engine.minMacOS, id).toBeGreaterThanOrEqual(14);
        expect(engine.notices.length, id).toBeGreaterThan(0);
        for (const notice of engine.notices) expect(notice.trim(), id).not.toBe('');
      }
    });

    it('uses every part in at least one engine', () => {
      const used = new Set(engines.flatMap(([, e]) => [e.python, ...e.wheels]));
      for (const [id] of parts) expect(used.has(id), id).toBe(true);
    });

    it('allows a GPL-3.0 part only in kitten engines that state the GNU General Public License', () => {
      const gpl = new Set(parts.filter(([, p]) => p.license.includes('GPL-3.0')).map(([id]) => id));
      expect(gpl.size).toBeGreaterThan(0);
      for (const [id, engine] of engines) {
        if (![engine.python, ...engine.wheels].some((x) => gpl.has(x))) continue;
        expect(id.startsWith('kitten'), id).toBe(true);
        expect(engine.notices.join('\n'), id).toContain('GNU General Public License');
      }
    });
  });
});
