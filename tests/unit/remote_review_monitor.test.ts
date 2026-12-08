import { afterEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import type { FsEvent } from '../../src/core/fs/VaultFS';
import { encodeFrame, FrameDecoder } from '../../electron/remote/framing';
import { FrameType, type WatchStatusInfo } from '../../electron/remote/protocol';
import { Peer } from '../../electron/remote/rpc';
import { VaultMonitor, type MonitorOptions } from '../../server/monitor';
import { sleep, tempDir, until } from './remote_testkit';

const roots: string[] = [];
const monitors: VaultMonitor[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const m of monitors.splice(0)) m.stop();
  while (roots.length) fs.rmSync(roots.pop()!, { recursive: true, force: true });
});

function vault(): string {
  const r = tempDir('tessera-review-mon-');
  roots.push(r);
  return r;
}

function watch(root: string, extra: Partial<MonitorOptions> = {}) {
  const events: FsEvent[] = [];
  const batches: FsEvent[][] = [];
  const statuses: WatchStatusInfo[] = [];
  const logs: string[] = [];
  const m = new VaultMonitor({
    root,
    emit: (e) => {
      batches.push(e);
      events.push(...e);
    },
    onStatus: (s) => statuses.push(s),
    reconcileMs: 150,
    watcher: true,
    debounceMs: 20,
    strategy: 'folders',
    log: (l) => logs.push(l),
    ...extra,
  });
  monitors.push(m);
  return { m, events, batches, statuses, logs, has: (type: string, p: string) => events.some((e) => e.type === type && e.path === p) };
}

describe('the folders strategy (Linux)', () => {
  it('reports create, modify and delete in nested folders and picks up a new folder with contents', async () => {
    const root = vault();
    fs.mkdirSync(path.join(root, 'a/b'), { recursive: true });
    const w = watch(root, { reconcileMs: 400 });
    expect((await w.m.start()).state).toBe('ok');
    await sleep(500);
    fs.writeFileSync(path.join(root, 'a/b/n.md'), 'one');
    await until(() => w.has('create', 'a/b/n.md'), 3000, 'create');
    await sleep(30);
    fs.writeFileSync(path.join(root, 'a/b/n.md'), 'one two three');
    await until(() => w.has('modify', 'a/b/n.md'), 3000, 'modify');
    fs.rmSync(path.join(root, 'a/b/n.md'));
    await until(() => w.has('delete', 'a/b/n.md'), 3000, 'delete');
    // A folder made with a file already inside it, then a file added to it later.
    fs.mkdirSync(path.join(root, 'x/y'), { recursive: true });
    fs.writeFileSync(path.join(root, 'x/y/first.md'), 'f');
    await until(() => w.has('create', 'x/y/first.md'), 3000, 'file in new folder');
    await until(() => w.m.watchCount >= 5, 3000, 'new folders watched');
    fs.writeFileSync(path.join(root, 'x/y/second.md'), 's');
    await until(() => w.has('create', 'x/y/second.md'), 3000, 'file added later');
    expect(w.events.filter((e) => e.path === 'x/y/second.md')).toHaveLength(1);
    // Hidden folders are not watched.
    fs.mkdirSync(path.join(root, '.git/objects'), { recursive: true });
    fs.writeFileSync(path.join(root, '.git/objects/o'), 'o');
    await sleep(200);
    expect(w.events.some((e) => e.path.startsWith('.git'))).toBe(false);
  });

  it('delivers events from the folder watchers themselves, not only from the reconcile scan', async () => {
    const root = vault();
    fs.mkdirSync(path.join(root, 'a/b'), { recursive: true });
    const w = watch(root, { reconcileMs: 600_000 });
    await w.m.start();
    expect(w.m.watchCount).toBe(3);
    // macOS starts its event streams asynchronously and misses changes made in that window; inotify has no such gap.
    await sleep(500);
    fs.writeFileSync(path.join(root, 'a/b/n.md'), 'one');
    await until(() => w.has('create', 'a/b/n.md'), 10_000, 'create from a watcher');
  });

  it('drops the contents of a removed folder', async () => {
    const root = vault();
    fs.mkdirSync(path.join(root, 'd'));
    fs.writeFileSync(path.join(root, 'd/k.md'), 'k');
    const w = watch(root, { reconcileMs: 400 });
    await w.m.start();
    fs.rmSync(path.join(root, 'd'), { recursive: true });
    await until(() => w.has('delete', 'd/k.md') && w.has('delete', 'd'), 3000, 'deletes');
  });

  it('is degraded at the cap while the reconcile scan still reports changes in unwatched folders', async () => {
    const root = vault();
    for (const f of ['f1', 'f2', 'f3', 'f4', 'f5']) fs.mkdirSync(path.join(root, f));
    const w = watch(root, { maxWatches: 2 });
    const status = await w.m.start();
    expect(status.state).toBe('degraded');
    expect(status.reason).toMatch(/limit of 2/);
    expect(w.m.watchCount).toBeLessThanOrEqual(2);
    fs.writeFileSync(path.join(root, 'f5/late.md'), 'x');
    await until(() => w.has('create', 'f5/late.md'), 3000, 'reconcile event');
    expect(w.m.status.state).toBe('degraded');
  });

  it('is degraded when a watch call fails with ENOSPC, and reconcile still reports changes', async () => {
    const root = vault();
    fs.mkdirSync(path.join(root, 'sub'));
    const watchFn = vi.fn(() => {
      throw Object.assign(new Error('ENOSPC: System limit for number of file watchers reached'), { code: 'ENOSPC' });
    });
    const w = watch(root, { watchFn });
    const status = await w.m.start();
    expect(status).toMatchObject({ state: 'degraded' });
    expect(status.reason).toMatch(/ENOSPC/);
    fs.writeFileSync(path.join(root, 'sub/n.md'), 'x');
    await until(() => w.has('create', 'sub/n.md'), 3000, 'reconcile event');
  });

  it('is degraded when a watcher reports ENOSPC after it started', async () => {
    const root = vault();
    const { EventEmitter } = await import('node:events');
    const fake = Object.assign(new EventEmitter(), { close: () => {} });
    const w = watch(root, { watchFn: (() => fake) as never });
    expect((await w.m.start()).state).toBe('ok');
    fake.emit('error', Object.assign(new Error('ENOSPC'), { code: 'ENOSPC' }));
    expect(w.m.status.state).toBe('degraded');
  });
});

describe('scans', () => {
  it('never runs two at once and queues at most one behind the running one', async () => {
    const root = vault();
    const real = fs.promises.stat.bind(fs.promises);
    let active = 0;
    let maxActive = 0;
    let started = 0;
    vi.spyOn(fs.promises, 'stat').mockImplementation((async (p: fs.PathLike, o?: never) => {
      if (String(p) !== root) return real(p, o);
      started++;
      active++;
      maxActive = Math.max(maxActive, active);
      await sleep(60);
      active--;
      return real(p, o);
    }) as never);
    const w = watch(root, { watcher: false, reconcileMs: 10 });
    await w.m.start();
    const t0 = started;
    await sleep(400);
    expect(maxActive).toBe(1);
    // Each scan looks at the vault folder twice: before it lists and before it sends.
    expect(started - t0).toBeLessThanOrEqual(10);
    const before = started;
    await Promise.all(Array.from({ length: 30 }, () => w.m.rescan()));
    expect(started - before).toBeLessThanOrEqual(5);
    expect(maxActive).toBe(1);
  });
});

describe('event batches', () => {
  it('bounds batches by encoded bytes, and a Peer sends every one without throwing', async () => {
    const root = vault();
    const long = 'n'.repeat(120);
    for (let i = 0; i < 9000; i++) fs.writeFileSync(path.join(root, `${long}-${i}.md`), '');
    const c2s = new PassThrough();
    const s2c = new PassThrough();
    const srv = new Peer({ side: 'server', input: c2s, output: s2c, onHello: () => ({}), idleTimeoutMs: 0 });
    const got: FsEvent[] = [];
    const dec = new FrameDecoder();
    let frames = 0;
    s2c.on('data', (b: Buffer) => {
      for (const f of dec.push(b)) {
        if (f.type !== FrameType.Event) continue;
        frames++;
        const h = f.header as { v?: { events: FsEvent[] }; j?: number };
        got.push(...(h.j ? (JSON.parse(f.payload.toString()) as { events: FsEvent[] }) : h.v!).events);
      }
    });
    c2s.write(encodeFrame(FrameType.Ping, 0, { hello: {} }));
    await sleep(30);
    const w = watch(root, { watcher: false, reconcileMs: 60_000, emit: (e) => void srv.event({ events: e }) });
    // The monitor starts from an empty snapshot here, so every file is a change.
    (w.m as unknown as { snapshot: Map<string, unknown> }).snapshot.clear();
    await w.m.rescan();
    await until(() => got.length === 9000, 5000, 'all events');
    expect(frames).toBeGreaterThan(1);
    expect(srv.closed).toBe(false);
  });

  it('splits batches at the byte limit', async () => {
    const root = vault();
    for (let i = 0; i < 200; i++) fs.writeFileSync(path.join(root, `note-${i}.md`), '');
    const w = watch(root, { watcher: false, reconcileMs: 60_000, maxBatchBytes: 4000 });
    await w.m.start();
    (w.m as unknown as { snapshot: Map<string, unknown> }).snapshot.clear();
    await w.m.rescan();
    expect(w.events).toHaveLength(200);
    expect(w.batches.length).toBeGreaterThan(5);
    for (const b of w.batches) expect(Buffer.byteLength(JSON.stringify(b))).toBeLessThanOrEqual(4100);
  });

  it('drops one event that is too large alone, logs it and asks the client to resync', async () => {
    const root = vault();
    const resync = vi.fn();
    const w = watch(root, { watcher: false, reconcileMs: 60_000, maxBatchBytes: 300, resync });
    await w.m.start();
    fs.writeFileSync(path.join(root, `${'p'.repeat(250)}.md`), '');
    fs.writeFileSync(path.join(root, 'ok.md'), '');
    await w.m.rescan();
    expect(w.events.map((e) => e.path)).toEqual(['ok.md']);
    expect(resync).toHaveBeenCalledTimes(1);
    expect(w.logs.some((l) => /dropped an event/.test(l))).toBe(true);
    await w.m.rescan();
    expect(resync).toHaveBeenCalledTimes(1);
  });
});

describe('a failed send', () => {
  for (const how of ['returns false', 'throws']) {
    it(`keeps the snapshot when emit ${how}, so the next scan reports the same changes`, async () => {
      const root = vault();
      const got: FsEvent[][] = [];
      let fail = true;
      const w = watch(root, {
        watcher: false,
        reconcileMs: 60_000,
        emit: (e) => {
          if (fail) {
            if (how === 'throws') throw new Error('EFBIG: too large');
            return false;
          }
          got.push(e);
        },
      });
      await w.m.start();
      fs.writeFileSync(path.join(root, 'a.md'), 'a');
      fs.writeFileSync(path.join(root, 'b.md'), 'b');
      await w.m.rescan();
      expect(got).toHaveLength(0);
      fail = false;
      await w.m.rescan();
      expect(got.flat().map((e) => e.path).sort()).toEqual(['a.md', 'b.md']);
      await w.m.rescan();
      expect(got.flat()).toHaveLength(2);
    });
  }
});

describe('the vault folder leaves in the middle of a round', () => {
  function tree(): string {
    const root = path.join(vault(), 'vault');
    fs.mkdirSync(path.join(root, 'd'), { recursive: true });
    for (const n of ['a.md', 'b.md', 'd/c.md']) fs.writeFileSync(path.join(root, n), n);
    return root;
  }

  it('sends no deletes when the folder is moved while a scan lists it, and nothing when it returns unchanged', async () => {
    const root = tree();
    const w = watch(root, { watcher: false, reconcileMs: 60_000, rootCheckMs: 60_000 });
    await w.m.start();
    const real = fs.promises.opendir.bind(fs.promises);
    let moved = false;
    vi.spyOn(fs.promises, 'opendir').mockImplementation((async (p: fs.PathLike, o?: never) => {
      if (!moved && String(p) === root) {
        moved = true;
        fs.renameSync(root, `${root}-away`);
      }
      return real(p, o);
    }) as never);
    await w.m.rescan();
    expect(moved).toBe(true);
    expect(w.events).toEqual([]);
    expect(w.statuses[w.statuses.length - 1]).toMatchObject({ state: 'failed', missing: true });
    fs.renameSync(`${root}-away`, root);
    await w.m.rescan();
    await until(() => w.statuses[w.statuses.length - 1].missing !== true, 3000, 'status after the return');
    await w.m.rescan();
    expect(w.events).toEqual([]);
  });

  it('drops watch events that arrive after the folder is gone (recursive watch)', async () => {
    const root = tree();
    const w = watch(root, { strategy: 'recursive', reconcileMs: 60_000, rootCheckMs: 60_000 });
    await w.m.start();
    fs.rmSync(root, { recursive: true });
    (w.m as unknown as { fromWatcher(evs: FsEvent[]): void }).fromWatcher([{ type: 'delete', path: 'd/c.md' }, { type: 'delete', path: 'd' }, { type: 'delete', path: 'a.md' }]);
    await until(() => w.statuses.some((s) => s.missing), 3000, 'missing status');
    await sleep(100);
    expect(w.events).toEqual([]);
  });

  it('does not call the folder missing for an error that says nothing about it', async () => {
    const root = tree();
    const w = watch(root, { watcher: false, reconcileMs: 60_000, rootCheckMs: 60_000 });
    await w.m.start();
    const real = fs.promises.stat.bind(fs.promises);
    vi.spyOn(fs.promises, 'stat').mockImplementation((async (p: fs.PathLike, o?: never) => {
      if (String(p) === root) throw Object.assign(new Error('EIO: i/o error'), { code: 'EIO' });
      return real(p, o);
    }) as never);
    expect(await w.m.checkRoot()).toBe('same');
    await w.m.rescan();
    expect(w.statuses.some((s) => s.missing)).toBe(false);
    expect(w.events).toEqual([]);
    expect(w.logs.join('\n')).toContain('could not check the vault folder');
  });
});
