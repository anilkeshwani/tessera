import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { DirEntry, FsEvent } from '../../src/core/fs/VaultFS';
import { RemoteConnection, type RemoteConnectionOptions, type SpawnFn } from '../../electron/remote/connection';
import { describeRemoteError, normalizeVaultPath, RemoteVaults, type RemoteConn } from '../../electron/remote/manager';
import { TextCache } from '../../electron/remote/textCache';
import { buildServerBundle, localSpawn, makeHome, nodePath, tempDir, until, type Home } from './remote_testkit';

const ID = 'vault-0001';
const A = 1;
const B = 2;

interface Sent {
  win: number;
  channel: string;
  args: unknown[];
}

interface Rig {
  m: RemoteVaults;
  home: Home;
  vault: string;
  cache: string;
  sent: Sent[];
  calls: { method: string; args: unknown[] }[];
  down(): void;
  up(): void;
  spawns: () => number;
  restart(): RemoteVaults;
}

const rigs: Rig[] = [];
afterEach(() => {
  for (const r of rigs.splice(0)) {
    r.m.closeAll();
    r.up();
  }
});

beforeAll(async () => {
  await buildServerBundle();
});

/** A manager over the loopback server; `down()` drops the link and refuses new ones until `up()`. */
async function rig(extra: Partial<ConstructorParameters<typeof RemoteVaults>[0]> = {}, shared?: Pick<Rig, 'home' | 'vault' | 'cache'>): Promise<Rig> {
  const home = shared?.home ?? makeHome();
  const vault = shared?.vault ?? tempDir('tessera-rvault-');
  const cache = shared?.cache ?? tempDir('tessera-rcache-');
  const children: ChildProcess[] = [];
  const real = localSpawn({ env: home.env, children });
  let isDown = false;
  let spawned = 0;
  const spawnFn: SpawnFn = (cmd, args) => {
    spawned++;
    if (isDown) return spawn('sh', ['-c', 'echo "ssh: connect to host loopback port 22: Connection refused" >&2; exit 255'], { stdio: ['pipe', 'pipe', 'pipe'] });
    return real(cmd, args);
  };
  const sent: Sent[] = [];
  const calls: { method: string; args: unknown[] }[] = [];
  const bundlePath = await buildServerBundle();
  const make = () =>
    new RemoteVaults({
      cacheDir: cache,
      bundlePath,
      appVersion: 'test',
      vault: (id) => (id === ID ? { id, host: 'loopback', path: vault, nodePath } : null),
      send: (win, channel, ...args) => sent.push({ win, channel, args }),
      spawn: spawnFn,
      connect: (o: RemoteConnectionOptions) => countCalls(new RemoteConnection(o), calls),
      connectionOptions: { pingIntervalMs: 200, deadAfterMs: 5000, backoffMs: [20, 40, 80], connectTimeoutMs: 15_000 },
      persistDelayMs: 10,
      firstRetryMs: 20,
      openWaitMs: 300,
      ...extra,
    });
  const r: Rig = {
    m: make(),
    home,
    vault,
    cache,
    sent,
    calls,
    down: () => {
      isDown = true;
      for (const c of children.splice(0)) c.kill('SIGKILL');
    },
    up: () => {
      isDown = false;
    },
    spawns: () => spawned,
    restart: () => {
      r.m.closeAll();
      r.m = make();
      return r.m;
    },
  };
  rigs.push(r);
  return r;
}

function countCalls(c: RemoteConnection, calls: { method: string; args: unknown[] }[]): RemoteConn {
  for (const name of ['listAll', 'readText', 'readTextMany', 'write', 'readStream'] as const) {
    const orig = (c[name] as (...a: unknown[]) => unknown).bind(c);
    (c as unknown as Record<string, unknown>)[name] = (...args: unknown[]) => {
      calls.push({ method: name, args });
      return orig(...args);
    };
  }
  return c;
}

const count = (r: Rig, method: string) => r.calls.filter((c) => c.method === method).length;
const write = (r: Rig, rel: string, text: string) => {
  fs.mkdirSync(path.dirname(path.join(r.vault, rel)), { recursive: true });
  fs.writeFileSync(path.join(r.vault, rel), text);
};
const events = (r: Rig, win = A): FsEvent[] => r.sent.filter((s) => s.win === win && s.channel === 'tessera:fs-events').flatMap((s) => s.args[1] as FsEvent[]);

async function goOffline(r: Rig): Promise<void> {
  r.down();
  await until(() => r.m.status(ID).state !== 'connected', 5000, 'offline');
}

async function goOnline(r: Rig): Promise<void> {
  r.up();
  r.m.reconnectAll();
  await until(() => r.m.status(ID).state === 'connected', 5000, 'online');
}

describe('RemoteVaults cache', () => {
  it('serves unchanged notes from the cache and refetches after a change event', async () => {
    const r = await rig();
    write(r, 'a.md', 'alpha');
    write(r, 'b.md', 'bravo');
    write(r, 'c.md', 'charlie');
    const listing = await r.m.listAll(A, ID);
    expect(listing.map((e) => e.path).sort()).toEqual(['a.md', 'b.md', 'c.md']);
    r.m.watchStart(A, ID);
    expect(await r.m.readText(A, ID, 'a.md')).toBe('alpha');
    expect(count(r, 'readText')).toBe(1);
    await r.m.flush(ID);
    expect(await r.m.readText(A, ID, 'a.md')).toBe('alpha');
    expect(count(r, 'readText')).toBe(1);

    // Only the paths missing from the cache go to the server.
    expect(await r.m.readTextMany(A, ID, ['a.md', 'b.md', 'c.md', 'missing.md'])).toEqual(['alpha', 'bravo', 'charlie', null]);
    const many = r.calls.filter((c) => c.method === 'readTextMany');
    expect(many.map((c) => c.args[0])).toEqual([['b.md', 'c.md', 'missing.md']]);

    write(r, 'a.md', 'alpha, changed');
    await until(() => events(r).some((e) => e.path === 'a.md' && e.type === 'modify'), 5000, 'modify event');
    expect(await r.m.readText(A, ID, 'a.md')).toBe('alpha, changed');
    expect(count(r, 'readText')).toBe(2);

    // A warm reopen transfers the listing and nothing else.
    await r.m.flush(ID);
    const m2 = r.restart();
    r.calls.length = 0;
    await m2.listAll(A, ID);
    expect(await m2.readTextMany(A, ID, ['a.md', 'b.md', 'c.md'])).toEqual(['alpha, changed', 'bravo', 'charlie']);
    expect(r.calls.map((c) => c.method)).toEqual(['listAll']);
  }, 30_000);

  it('splits large batch reads into batches of at most 250 paths', async () => {
    const r = await rig();
    const names = Array.from({ length: 600 }, (_, i) => `n/${i}.md`);
    for (const n of names) write(r, n, n);
    await r.m.listAll(A, ID);
    const texts = await r.m.readTextMany(A, ID, names);
    expect(texts).toEqual(names);
    const sizes = r.calls.filter((c) => c.method === 'readTextMany').map((c) => (c.args[0] as string[]).length);
    expect(sizes).toEqual([250, 250, 100]);
  }, 30_000);

  it('answers from the cache and the persisted listing while offline', async () => {
    const r = await rig();
    write(r, 'a.md', 'alpha');
    write(r, 'b.md', 'bravo');
    write(r, 'folder/c.md', 'charlie');
    const listing = await r.m.listAll(A, ID);
    expect(await r.m.readText(A, ID, 'a.md')).toBe('alpha');
    await r.m.flush(ID);
    await goOffline(r);

    expect(await r.m.readText(A, ID, 'a.md')).toBe('alpha');
    await expect(r.m.readText(A, ID, 'b.md')).rejects.toThrow(/^EDISCONNECTED/);
    expect(await r.m.readTextMany(A, ID, ['a.md', 'b.md'])).toEqual(['alpha', null]);
    await expect(r.m.writeText(A, ID, 'a.md', 'new')).rejects.toThrow(/^EDISCONNECTED/);
    await expect(r.m.writeBinary(A, ID, 'x.bin', new Uint8Array([1]))).rejects.toThrow(/^EDISCONNECTED/);
    await expect(r.m.mkdir(A, ID, 'new-folder')).rejects.toThrow(/^EDISCONNECTED/);
    await expect(r.m.rename(A, ID, 'a.md', 'z.md')).rejects.toThrow(/^EDISCONNECTED/);
    await expect(r.m.remove(A, ID, 'a.md')).rejects.toThrow(/^EDISCONNECTED/);
    await expect(r.m.readBinary(A, ID, 'a.md')).rejects.toThrow(/^EDISCONNECTED/);

    // A fresh manager, as after a restart, opens the vault from its cache while the host is down.
    const m2 = r.restart();
    const byPath = (l: DirEntry[]) => [...l].sort((x, y) => x.path.localeCompare(y.path));
    expect(byPath(await m2.listAll(A, ID))).toEqual(byPath(listing));
    expect(await m2.stat(A, ID, 'folder/c.md')).toEqual(listing.find((e) => e.path === 'folder/c.md')!.stat);
    expect(await m2.stat(A, ID, 'nope.md')).toBeNull();
    expect(await m2.readText(A, ID, 'a.md')).toBe('alpha');
    expect(m2.status(ID).state).not.toBe('connected');
    expect(m2.status(ID).error?.kind).toBe('refused');
  }, 30_000);
});

describe('RemoteVaults conflict records', () => {
  it('refuses a write over text the window never saw, and accepts it after a new read', async () => {
    const r = await rig();
    write(r, 'n.md', 'v1');
    await r.m.listAll(A, ID);
    expect(await r.m.readText(A, ID, 'n.md')).toBe('v1');
    write(r, 'n.md', 'version two from vim');
    await expect(r.m.writeText(A, ID, 'n.md', 'mine')).rejects.toThrow(/^ECONFLICT/);
    expect(fs.readFileSync(path.join(r.vault, 'n.md'), 'utf8')).toBe('version two from vim');
    expect(await r.m.readText(A, ID, 'n.md')).toBe('version two from vim');
    await r.m.writeText(A, ID, 'n.md', 'merged');
    expect(fs.readFileSync(path.join(r.vault, 'n.md'), 'utf8')).toBe('merged');
    // The window's own write becomes its record, so the next save passes.
    await r.m.writeText(A, ID, 'n.md', 'merged again');
    expect(fs.readFileSync(path.join(r.vault, 'n.md'), 'utf8')).toBe('merged again');
  }, 30_000);

  it("keeps records per window: another window's read does not clear the way", async () => {
    const r = await rig();
    write(r, 'n.md', 'v1');
    await r.m.listAll(A, ID);
    await r.m.listAll(B, ID);
    expect(await r.m.readText(A, ID, 'n.md')).toBe('v1');
    write(r, 'n.md', 'newer text on the server');
    expect(await r.m.readText(B, ID, 'n.md')).toBe('newer text on the server');
    await expect(r.m.writeText(A, ID, 'n.md', 'stale edit')).rejects.toThrow(/^ECONFLICT/);
    expect(fs.readFileSync(path.join(r.vault, 'n.md'), 'utf8')).toBe('newer text on the server');
    // B saw the current text, so its write goes through; A's record stays stale.
    await r.m.writeText(B, ID, 'n.md', 'from B');
    await expect(r.m.writeText(A, ID, 'n.md', 'stale edit')).rejects.toThrow(/^ECONFLICT/);
    // A path the window never read is written without a check, as a new file is.
    await r.m.writeText(A, ID, 'new.md', 'fresh');
    expect(fs.readFileSync(path.join(r.vault, 'new.md'), 'utf8')).toBe('fresh');
  }, 30_000);

  it('lets a window recreate a note that was deleted on the server once it has seen it missing', async () => {
    const r = await rig();
    write(r, 'n.md', 'v1');
    await r.m.listAll(A, ID);
    await r.m.readText(A, ID, 'n.md');
    fs.rmSync(path.join(r.vault, 'n.md'));
    await expect(r.m.writeText(A, ID, 'n.md', 'still editing')).rejects.toThrow(/^ECONFLICT/);
    await expect(r.m.readText(A, ID, 'n.md')).rejects.toThrow(/ENOENT/);
    await r.m.writeText(A, ID, 'n.md', 'still editing');
    expect(fs.readFileSync(path.join(r.vault, 'n.md'), 'utf8')).toBe('still editing');
  }, 30_000);
});

describe('RemoteVaults writes with an explicit expectation', () => {
  const sha = (s: string) => crypto.createHash('sha256').update(s, 'utf8').digest('hex');

  it('refuses a write over text a later read in the same window moved the record to', async () => {
    const r = await rig();
    write(r, 'n.md', 'A from the editor read');
    await r.m.listAll(A, ID);
    const editorBase = await r.m.readText(A, ID, 'n.md');
    write(r, 'n.md', 'B from another client, longer');
    // An indexer in the same window reads B, which moves the implicit record forward.
    expect(await r.m.readTextMany(A, ID, ['n.md'])).toEqual(['B from another client, longer']);
    await expect(r.m.writeText(A, ID, 'n.md', 'editor text', { expect: { hash: sha(editorBase) } })).rejects.toThrow(/^ECONFLICT/);
    expect(fs.readFileSync(path.join(r.vault, 'n.md'), 'utf8')).toBe('B from another client, longer');
    // With what it now believes, the writer gets through; equal bytes are a no-op success.
    await r.m.writeText(A, ID, 'n.md', 'merged', { expect: { hash: sha('B from another client, longer') } });
    await r.m.writeText(A, ID, 'n.md', 'merged', { expect: { hash: sha('stale') } });
    expect(fs.readFileSync(path.join(r.vault, 'n.md'), 'utf8')).toBe('merged');
  }, 30_000);

  it('creates only when absent is still true and rejects malformed expectations', async () => {
    const r = await rig();
    write(r, 'taken.md', 'someone else made this');
    await r.m.listAll(A, ID);
    await expect(r.m.writeText(A, ID, 'taken.md', 'mine', { expect: { absent: true } })).rejects.toThrow(/^ECONFLICT/);
    expect(fs.readFileSync(path.join(r.vault, 'taken.md'), 'utf8')).toBe('someone else made this');
    await r.m.writeText(A, ID, 'new/fresh.md', 'fresh', { expect: { absent: true } });
    expect(fs.readFileSync(path.join(r.vault, 'new/fresh.md'), 'utf8')).toBe('fresh');
    for (const bad of [{ expect: { hash: 'nothex' } }, { expect: { absent: false } }, { expect: { hash: sha('x'), absent: true } }, { expect: 'x' }, 'x']) {
      await expect(r.m.writeText(A, ID, 'taken.md', 'mine', bad)).rejects.toThrow(/^EINVAL/);
    }
    expect(fs.readFileSync(path.join(r.vault, 'taken.md'), 'utf8')).toBe('someone else made this');
  }, 30_000);
});

describe('RemoteVaults config write-behind', () => {
  it('queues config writes offline, survives a restart and flushes after reconnecting', async () => {
    const r = await rig();
    write(r, 'a.md', 'alpha');
    await r.m.listAll(A, ID);
    await goOffline(r);
    const st = await r.m.writeText(A, ID, '.tessera/workspace.json', '{"v":1}');
    expect(st).toMatchObject({ type: 'file', size: 7 });
    await r.m.writeText(A, ID, '.tessera/workspace.json', '{"v":2}');
    await r.m.writeText(A, ID, '.tessera/settings.json', '{"s":1}');
    expect(r.m.status(ID).pending).toBe(2);
    expect(await r.m.readText(A, ID, '.tessera/workspace.json')).toBe('{"v":2}');
    expect(await r.m.stat(A, ID, '.tessera/workspace.json')).toMatchObject({ size: 7 });
    await expect(r.m.writeText(A, ID, 'notes.md', 'x')).rejects.toThrow(/^EDISCONNECTED/);
    expect(fs.existsSync(path.join(r.vault, '.tessera/workspace.json'))).toBe(false);

    const m2 = r.restart();
    expect(m2.status(ID).pending).toBe(2);
    expect(await m2.readText(A, ID, '.tessera/workspace.json')).toBe('{"v":2}');
    r.up();
    await until(() => fs.existsSync(path.join(r.vault, '.tessera/settings.json')) && m2.status(ID).pending === 0, 8000, 'flush');
    expect(fs.readFileSync(path.join(r.vault, '.tessera/workspace.json'), 'utf8')).toBe('{"v":2}');
    expect(fs.readFileSync(path.join(r.vault, '.tessera/settings.json'), 'utf8')).toBe('{"s":1}');
    expect(fs.readdirSync(path.join(r.cache, ID, 'pending-config'))).toEqual([]);
    // Connected again, config writes go straight through.
    await m2.writeText(A, ID, '.tessera/workspace.json', '{"v":3}');
    expect(fs.readFileSync(path.join(r.vault, '.tessera/workspace.json'), 'utf8')).toBe('{"v":3}');
  }, 30_000);

  it('flushes in the same session after the link returns', async () => {
    const r = await rig();
    await r.m.listAll(A, ID);
    await goOffline(r);
    await r.m.writeText(A, ID, '.tessera/workspace.json', 'queued');
    expect(r.m.status(ID).pending).toBe(1);
    await goOnline(r);
    await until(() => r.m.status(ID).pending === 0, 5000, 'flush');
    expect(fs.readFileSync(path.join(r.vault, '.tessera/workspace.json'), 'utf8')).toBe('queued');
  }, 30_000);
});

describe('RemoteVaults reconnect', () => {
  it('sends create, modify and delete for changes made while disconnected', async () => {
    const r = await rig();
    write(r, 'keep.md', 'same');
    write(r, 'mod.md', 'before');
    write(r, 'gone.md', 'bye');
    await r.m.listAll(A, ID);
    r.m.watchStart(A, ID);
    await r.m.listAll(B, ID);
    await goOffline(r);
    write(r, 'mod.md', 'after, and longer');
    write(r, 'new.md', 'hello');
    fs.rmSync(path.join(r.vault, 'gone.md'));
    await goOnline(r);
    await until(() => events(r).length >= 3, 5000, 'resync events');
    const got = events(r).map((e) => `${e.type} ${e.path}`).sort();
    expect(got).toEqual(['create new.md', 'delete gone.md', 'modify mod.md']);
    // Only windows that started a watch get events.
    expect(events(r, B)).toEqual([]);
  }, 30_000);

  it('re-announces notes that were unreadable offline', async () => {
    const r = await rig();
    write(r, 'a.md', 'alpha');
    await r.m.listAll(A, ID);
    r.m.watchStart(A, ID);
    await goOffline(r);
    expect(await r.m.readTextMany(A, ID, ['a.md'])).toEqual([null]);
    await goOnline(r);
    await until(() => events(r).some((e) => e.path === 'a.md' && e.type === 'modify'), 5000, 'modify a.md');
  }, 30_000);
});

describe('RemoteVaults windows, status, git and browse', () => {
  it('closes the connection when the last window lets go', async () => {
    const r = await rig();
    await r.m.listAll(A, ID);
    await r.m.listAll(B, ID);
    r.m.release(A);
    expect(r.m.isOpen(ID)).toBe(true);
    r.m.release(B, ID);
    expect(r.m.isOpen(ID)).toBe(true);
    r.m.release(B);
    expect(r.m.isOpen(ID)).toBe(false);
    expect(r.m.status(ID).state).toBe('offline');
  }, 30_000);

  it('reports status changes with server details', async () => {
    const r = await rig();
    const seen: string[] = [];
    r.m.onStatus((id, s) => seen.push(`${id}:${s.state}`));
    await r.m.listAll(A, ID);
    await until(() => r.m.status(ID).server !== undefined, 5000, 'server info');
    const s = r.m.status(ID);
    expect(s).toMatchObject({ state: 'connected', pending: 0, server: { node: process.version, version: 'test' } });
    expect(typeof s.roundTripMs).toBe('number');
    expect(seen).toContain(`${ID}:connected`);
  }, 30_000);

  it('rejects Git calls in the local error format', async () => {
    const r = await rig();
    await r.m.listAll(A, ID);
    const info = (await r.m.git(A, ID, 'repoInfo', [])) as { root: string | null };
    expect(info.root).toBeNull();
    const parse = (e: unknown) => JSON.parse((e as Error).message) as { code: string; message: string };
    const noPath = await r.m.git(A, ID, 'worktreeAdd', [{}]).catch((e) => e);
    expect(parse(noPath).code).toBe('INVALID');
    await goOffline(r);
    const offline = await r.m.git(A, ID, 'status', []).catch((e) => e);
    expect(parse(offline)).toMatchObject({ code: 'FAILED', message: expect.stringMatching(/offline/) });
  }, 30_000);

  it('browses folders on one reused connection and reports start errors', async () => {
    const r = await rig();
    fs.mkdirSync(path.join(r.home.home, 'notes'));
    const top = await r.m.browse('loopback', '', nodePath);
    expect(top.dirs).toContain('notes');
    const spawnsAfterFirst = r.spawns();
    await r.m.browse('loopback', path.join(r.home.home, 'notes'), nodePath);
    expect(r.spawns()).toBe(spawnsAfterFirst);
    r.m.closeAll();
    r.down();
    const err = await r.m.browse('loopback', '', nodePath).catch((e) => e);
    expect(JSON.parse(describeRemoteError(err))).toMatchObject({ kind: 'refused', stderr: expect.stringContaining('Connection refused') });
    await expect(r.m.browse('loopback', 'relative')).rejects.toThrow(/^EINVAL/);
  }, 30_000);

  it('removes the cache folder with the vault', async () => {
    const r = await rig();
    write(r, 'a.md', 'alpha');
    await r.m.listAll(A, ID);
    await r.m.readText(A, ID, 'a.md');
    await r.m.flush(ID);
    expect(fs.existsSync(path.join(r.cache, ID, 'index.json'))).toBe(true);
    r.m.removeVault(ID);
    expect(fs.existsSync(path.join(r.cache, ID))).toBe(false);
    expect(r.m.isOpen(ID)).toBe(false);
  }, 30_000);
});

/** A connection that answers from a scripted listing, for hostile-server tests. */
function fakeConn(listing: unknown[], texts: Record<string, string>) {
  const fsSubs = new Set<(e: FsEvent[]) => void>();
  const conn = {
    state: 'connected',
    lastError: null,
    serverHello: null,
    stderrLines: () => [],
    open: async () => {},
    reconnectNow: () => {},
    close: () => {},
    onState: () => () => {},
    onReconnected: () => () => {},
    onWatchStatus: () => () => {},
    onGitChange: () => () => {},
    onFsEvents: (cb: (e: FsEvent[]) => void) => {
      fsSubs.add(cb);
      return () => fsSubs.delete(cb);
    },
    serverInfo: async () => ({ node: 'v20', git: null, appVersion: 'x', watch: { state: 'ok' } }),
    listAll: async () => listing,
    stat: async (p: string) => (p in texts ? { type: 'file', size: texts[p].length, mtime: 1, ctime: 1 } : null),
    readText: async (p: string) => ({ text: texts[p] ?? '', stat: { type: 'file', size: (texts[p] ?? '').length, mtime: 1, ctime: 1 } }),
    readTextMany: async (ps: string[]) => ps.map((p) => ({ text: Object.hasOwn(texts, p) ? texts[p] : 'evil', stat: { type: 'file', size: 4, mtime: 1, ctime: 1 } })),
    emit: (e: unknown[]) => fsSubs.forEach((cb) => cb(e as FsEvent[])),
  };
  return conn;
}

function walk(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => (d.isDirectory() ? walk(path.join(dir, d.name)) : [path.join(dir, d.name)]));
}

describe('RemoteVaults with a hostile server', () => {
  const HOSTILE = ['../escape.md', '/abs.md', 'a/../../x.md', '..', 'nul\0.md', 'a\\..\\..\\b.md', 'C:/win.md', '', 'a//b.md', './dot.md'];

  it('keeps unsafe paths out of listings, events and the cache folder', async () => {
    const root = tempDir('tessera-hostile-');
    const cache = path.join(root, 'cache');
    const stat = { type: 'file', size: 4, mtime: 1, ctime: 1 };
    const conn = fakeConn([...HOSTILE.map((p) => ({ path: p, stat })), { path: 'ok.md', stat }, { path: '__proto__', stat }, { path: 'bad-stat.md', stat: { type: 'link' } }], { 'ok.md': 'fine' });
    const sent: Sent[] = [];
    const m = new RemoteVaults({
      cacheDir: cache,
      bundlePath: 'unused',
      appVersion: 'test',
      vault: (id) => ({ id, host: 'evil', path: '/srv' }),
      send: (win, channel, ...args) => sent.push({ win, channel, args }),
      connect: () => conn as unknown as RemoteConn,
      persistDelayMs: 5,
    });
    const listing = await m.listAll(A, ID);
    expect(listing.map((e) => e.path).sort()).toEqual(['__proto__', 'ok.md']);
    expect(await m.readText(A, ID, 'ok.md')).toBe('fine');
    expect(await m.readTextMany(A, ID, ['__proto__', 'ok.md'])).toEqual(['evil', 'fine']);
    for (const p of ['../escape.md', '/../../etc/passwd', 'a/../../x.md', 'nul\0.md']) await expect(m.readText(A, ID, p)).rejects.toThrow(/^(EACCES|EINVAL)/);
    m.watchStart(A, ID);
    conn.emit([...HOSTILE.map((p) => ({ type: 'create', path: p, stat })), { type: 'delete', path: '../../x' }, { type: 'modify', path: 'ok.md', stat }]);
    const evs = sent.filter((s) => s.channel === 'tessera:fs-events').flatMap((s) => s.args[1] as FsEvent[]);
    expect(evs.map((e) => e.path)).toEqual(['ok.md']);
    await m.writeText(A, ID, '../.tessera/x.json', 'x').catch(() => {});
    await m.flush(ID);
    m.closeAll();
    // Everything written lives under the vault's cache folder, with hash names only.
    const files = walk(root);
    expect(files.length).toBeGreaterThan(0);
    for (const f of files) {
      expect(f.startsWith(path.join(cache, ID) + path.sep)).toBe(true);
      expect(path.basename(f)).toMatch(/^(index\.json|listing\.json|[0-9a-f]{64})$/);
    }
    const reloaded = new TextCache({ dir: path.join(cache, ID) });
    expect(reloaded.persistedListing()?.map((e) => e.path).sort()).toEqual(['__proto__', 'ok.md']);
    expect(reloaded.has('__proto__')).toBe(true);
  });

  it('refuses vault ids that are not plain names', async () => {
    const m = new RemoteVaults({ cacheDir: tempDir('tessera-ids-'), bundlePath: 'x', appVersion: 'x', vault: (id) => ({ id, host: 'h', path: '/p' }), send: () => {}, connect: () => fakeConn([], {}) as unknown as RemoteConn });
    await expect(m.listAll(A, '../outside')).rejects.toThrow(/^EINVAL/);
    expect(() => m.removeVault('a/b')).toThrow(/^EINVAL/);
  });

  it('normalizes renderer paths like resolveInside', () => {
    expect(normalizeVaultPath('a//b/./c.md')).toBe('a/b/c.md');
    expect(normalizeVaultPath('a\\b.md')).toBe('a/b.md');
    expect(normalizeVaultPath('a/../b.md')).toBe('b.md');
    expect(normalizeVaultPath('/a.md')).toBe('a.md');
    expect(() => normalizeVaultPath('../a.md')).toThrow(/^EACCES/);
    expect(() => normalizeVaultPath('a\0')).toThrow(/^EINVAL/);
    expect(() => normalizeVaultPath(3)).toThrow(TypeError);
  });
});

describe('text cache eviction', () => {
  it('evicts the least recently used notes past the size cap', async () => {
    const dir = tempDir('tessera-evict-');
    let t = 0;
    const cache = new TextCache({ dir, capBytes: 100, now: () => ++t, persistDelayMs: 5 });
    const st = (n: number) => ({ type: 'file' as const, size: n, mtime: 1, ctime: 1 });
    cache.put('a.md', 'a'.repeat(40), st(40));
    await cache.flush();
    cache.put('b.md', 'b'.repeat(40), st(40));
    await cache.flush();
    expect(await cache.get('a.md')).not.toBeNull();
    cache.put('c.md', 'c'.repeat(40), st(40));
    await cache.flush();
    expect(cache.has('a.md')).toBe(true);
    expect(cache.has('b.md')).toBe(false);
    expect(cache.has('c.md')).toBe(true);
    expect(cache.size).toBe(80);
    cache.put('huge.md', 'h'.repeat(200), st(200));
    await cache.flush();
    expect(cache.has('huge.md')).toBe(false);
    const reloaded = new TextCache({ dir, capBytes: 100 });
    expect(reloaded.size).toBe(80);
    expect((await reloaded.get('c.md'))?.text).toBe('c'.repeat(40));
    // A blob damaged on disk is a miss, never wrong text.
    const blob = walk(dir).find((f) => /[0-9a-f]{64}$/.test(f) && fs.readFileSync(f, 'utf8').startsWith('a'))!;
    fs.writeFileSync(blob, 'x'.repeat(40));
    expect(await reloaded.get('a.md')).toBeNull();
    expect(reloaded.has('a.md')).toBe(false);
  });
});

describe('RemoteVaults when the vault folder is missing on the server', () => {
  const quick = { connectionOptions: { pingIntervalMs: 200, deadAfterMs: 5000, backoffMs: [20, 40, 80], connectTimeoutMs: 15_000, session: { rootCheckMs: 100 } } };
  const missingKind = (e: unknown) => JSON.parse((e as Error).message) as { kind: string; message: string; offlineCopy: boolean };
  const away = (r: Rig) => `${r.vault}-away`;
  const statuses = (r: Rig) => r.m.status(ID);

  it('says so in real time, keeps the copy readable, queues writes and recovers when the folder returns', async () => {
    const r = await rig(quick);
    write(r, 'a.md', 'alpha');
    write(r, 'dir/b.md', 'bravo');
    const listing = await r.m.listAll(A, ID);
    r.m.watchStart(A, ID);
    expect(await r.m.readText(A, ID, 'a.md')).toBe('alpha');
    expect(await r.m.readText(A, ID, 'dir/b.md')).toBe('bravo');

    fs.renameSync(r.vault, away(r));
    await until(() => statuses(r).error?.kind === 'vault-missing', 5000, 'missing status');
    expect(statuses(r).state).toBe('failed');
    expect(statuses(r).error?.message).toContain(r.vault);
    expect(events(r)).toEqual([]);

    // The window that already has the vault keeps its copy; nothing is dropped and nothing is recreated.
    expect((await r.m.listAll(A, ID)).map((e) => e.path).sort()).toEqual(listing.map((e) => e.path).sort());
    expect(await r.m.readText(A, ID, 'a.md')).toBe('alpha');
    await expect(r.m.writeText(A, ID, 'a.md', 'edited')).rejects.toThrow(/EDISCONNECTED/);
    await expect(r.m.mkdir(A, ID, 'new')).rejects.toThrow(/EDISCONNECTED/);
    await r.m.writeText(A, ID, '.tessera/app.json', '{"x":1}');
    expect(statuses(r).pending).toBe(1);
    expect(fs.existsSync(r.vault)).toBe(false);

    // Another window that opens the vault now is refused until the user chooses the offline copy.
    const refused = await r.m.listAll(B, ID).then(() => null, (e) => e);
    expect(missingKind(refused)).toMatchObject({ kind: 'vault-missing', offlineCopy: true });
    r.m.allowOfflineCopy(ID);
    expect((await r.m.listAll(B, ID)).length).toBe(listing.length);

    // Changes made while the folder was away arrive once it is back, and the queued write is sent.
    fs.writeFileSync(path.join(away(r), 'a.md'), 'alpha, changed elsewhere');
    fs.rmSync(path.join(away(r), 'dir'), { recursive: true });
    fs.renameSync(away(r), r.vault);
    r.m.reconnectNow(ID);
    await until(() => statuses(r).state === 'connected' && !statuses(r).error, 5000, 'connected again');
    await until(() => events(r).some((e) => e.type === 'modify' && e.path === 'a.md') && events(r).some((e) => e.type === 'delete' && e.path === 'dir/b.md'), 5000, 'catch-up events');
    await until(() => statuses(r).pending === 0, 5000, 'queued write sent');
    expect(fs.readFileSync(path.join(r.vault, '.tessera/app.json'), 'utf8')).toBe('{"x":1}');
    expect(await r.m.readText(A, ID, 'a.md')).toBe('alpha, changed elsewhere');
  }, 30_000);

  it('never drops a cached note for a read that fails because the folder is gone', async () => {
    const r = await rig({ connectionOptions: { ...quick.connectionOptions, session: { rootCheckMs: 60_000 } } });
    write(r, 'a.md', 'alpha');
    await r.m.listAll(A, ID);
    expect(await r.m.readText(A, ID, 'a.md')).toBe('alpha');
    // A change event makes the next read go to the server, which finds no vault folder.
    r.m.watchStart(A, ID);
    write(r, 'a.md', 'alpha 2');
    await until(() => events(r).some((e) => e.path === 'a.md'), 5000, 'modify event');
    fs.renameSync(r.vault, away(r));
    expect(await r.m.readText(A, ID, 'a.md')).toBe('alpha');
    expect(statuses(r).error?.kind).toBe('vault-missing');
  }, 30_000);

  it('refuses to open a vault whose folder is gone at the start, with and without an offline copy', async () => {
    const r = await rig(quick);
    write(r, 'a.md', 'alpha');
    await r.m.listAll(A, ID);
    expect(await r.m.readText(A, ID, 'a.md')).toBe('alpha');
    await r.m.flush(ID);
    fs.renameSync(r.vault, away(r));

    const m2 = r.restart();
    const refused = await m2.listAll(A, ID).then(() => null, (e) => e);
    expect(missingKind(refused)).toMatchObject({ kind: 'vault-missing', offlineCopy: true });
    expect(missingKind(refused).message).toContain('does not exist on loopback');
    expect(m2.status(ID)).toMatchObject({ state: 'failed', error: { kind: 'vault-missing' } });
    const before = r.spawns();
    await new Promise((res) => setTimeout(res, 300));
    expect(r.spawns(), 'no retry loop against a folder that is not there').toBe(before);

    m2.allowOfflineCopy(ID);
    expect((await m2.listAll(A, ID)).map((e) => e.path)).toEqual(['a.md']);
    expect(await m2.readText(A, ID, 'a.md')).toBe('alpha');

    // Reconnect finds the folder once it is back.
    fs.renameSync(away(r), r.vault);
    m2.reconnectNow(ID);
    await until(() => m2.status(ID).state === 'connected' && !m2.status(ID).error, 5000, 'connected');

    // Removing the vault forgets the choice and the copy.
    fs.renameSync(r.vault, away(r));
    m2.removeVault(ID);
    const fresh = await rig(quick, { home: r.home, vault: r.vault, cache: r.cache });
    const none = await fresh.m.listAll(A, ID).then(() => null, (e) => e);
    expect(missingKind(none)).toMatchObject({ kind: 'vault-missing', offlineCopy: false });
  }, 30_000);
});
