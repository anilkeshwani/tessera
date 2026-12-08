import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { spawn, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import type { FsEvent } from '../../src/core/fs/VaultFS';
import { MARK } from '../../electron/remote/bootstrap';
import { RemoteConnection, type SpawnedProcess, type SpawnFn } from '../../electron/remote/connection';
import { encodeFrame, FrameDecoder } from '../../electron/remote/framing';
import { FrameType } from '../../electron/remote/protocol';
import { buildServerBundle, makeHome, nodePath, sleep, tempDir, until, type Home } from './remote_testkit';

const sha = (s: string | Buffer) => crypto.createHash('sha256').update(s).digest('hex');

/** Sits between the client and a real bootstrap plus server, and can drop, stall or kill. */
class Proxy extends EventEmitter implements SpawnedProcess {
  stdin = new PassThrough();
  stdout = new PassThrough();
  stderr = new PassThrough();
  up = 0;
  down = 0;
  stalled = false;
  dropAfterDown: number | null = null;
  killAfterUp: number | null = null;
  private done = false;

  constructor(readonly real: ChildProcess) {
    super();
    this.stdin.on('data', (b: Buffer) => {
      if (this.done) return;
      this.up += b.length;
      real.stdin!.write(b);
      if (this.killAfterUp !== null && this.up >= this.killAfterUp) {
        this.killAfterUp = null;
        real.kill('SIGKILL');
      }
    });
    this.stdin.on('finish', () => real.stdin!.end());
    real.stdin!.on('error', () => {});
    real.stdout!.on('data', (b: Buffer) => {
      if (this.done || this.stalled) return;
      this.down += b.length;
      if (this.dropAfterDown !== null && this.down >= this.dropAfterDown) {
        this.stdout.write(b.subarray(0, b.length - (this.down - this.dropAfterDown)));
        return this.drop();
      }
      this.stdout.write(b);
    });
    real.stderr!.on('data', (b) => this.stderr.write(b));
    real.on('exit', (code, signal) => this.finish(code, signal));
  }

  /** The network goes away: the server dies and the client sees end of file. */
  drop(): void {
    this.real.kill('SIGKILL');
    this.finish(255, null);
  }

  private finish(code: number | null, signal: NodeJS.Signals | null): void {
    if (this.done) return;
    this.done = true;
    this.stdout.end();
    this.stderr.end();
    this.emit('exit', code, signal);
  }

  kill(signal?: NodeJS.Signals | number): boolean {
    return this.real.kill(signal as NodeJS.Signals);
  }
}

let home: Home;
let vault: string;
const conns: RemoteConnection[] = [];
let proxies: Proxy[] = [];
const last = () => proxies[proxies.length - 1];

beforeAll(async () => {
  await buildServerBundle();
});
afterEach(() => {
  for (const c of conns.splice(0)) c.close();
  for (const p of proxies) p.real.kill('SIGKILL');
  proxies = [];
});

const proxySpawn: SpawnFn = (_cmd, args) => {
  const real = spawn('sh', ['-c', args[args.length - 1]], { env: home.env, stdio: ['pipe', 'pipe', 'pipe'] });
  const p = new Proxy(real);
  proxies.push(p);
  return p;
};

async function start(extra: Partial<ConstructorParameters<typeof RemoteConnection>[0]> = {}): Promise<RemoteConnection> {
  home = makeHome();
  vault = tempDir('tessera-fault-');
  const c = new RemoteConnection({
    host: 'loopback',
    root: vault,
    bundlePath: await buildServerBundle(),
    appVersion: 'test',
    nodePath,
    spawn: proxySpawn,
    pingIntervalMs: 50,
    deadAfterMs: 2000,
    backoffMs: [20, 40, 80],
    connectTimeoutMs: 15_000,
    session: { reconcileMs: 100 },
    ...extra,
  });
  conns.push(c);
  await c.open();
  return c;
}

describe('fault injection', () => {
  it('rejects pending requests on a dropped link, reconnects and resumes the watch', async () => {
    const c = await start();
    const events: FsEvent[] = [];
    let reconnected = 0;
    c.onReconnected(() => reconnected++);
    let statuses = 0;
    c.onWatchStatus(() => statuses++);
    c.onFsEvents((evs) => events.push(...evs));
    await until(() => statuses > 0, 5000, 'watch started');
    fs.writeFileSync(path.join(vault, 'big.md'), 'x'.repeat(600_000) + crypto.randomBytes(200_000).toString('hex'));
    await until(() => events.some((e) => e.path === 'big.md'), 5000, 'first event');
    const before = last();
    before.dropAfterDown = before.down + 300;
    const seenBefore = statuses;
    await expect(c.readText('big.md')).rejects.toMatchObject({ code: 'EDISCONNECTED' });
    await until(() => reconnected === 1 && c.state === 'connected', 5000, 'reconnect');
    // The restarted watch reports its status once its snapshot is seeded; changes before that are the resync's job.
    await until(() => statuses > seenBefore, 5000, 'watch restarted');
    expect(last()).not.toBe(before);
    fs.writeFileSync(path.join(vault, 'after.md'), 'after reconnect');
    await until(() => events.some((e) => e.path === 'after.md' && e.type === 'create'), 5000, 'event after reconnect');
    expect((await c.readText('after.md')).text).toBe('after reconnect');
  });

  it('rejects calls at once while offline, and reconnectNow skips the backoff', async () => {
    const c = await start({ backoffMs: [60_000] });
    const states: string[] = [];
    c.onState((s) => states.push(s));
    last().drop();
    await until(() => c.state === 'offline', 2000, 'offline');
    const t = Date.now();
    await expect(c.stat('a.md')).rejects.toMatchObject({ code: 'EDISCONNECTED' });
    expect(Date.now() - t).toBeLessThan(50);
    c.reconnectNow();
    await until(() => c.state === 'connected', 5000, 'reconnected');
    expect(states).toEqual(['offline', 'connected']);
    expect(await c.stat('a.md')).toBeNull();
  });

  it('fires the silence timeout on a stalled server and reconnects', async () => {
    const c = await start({ deadAfterMs: 300 });
    const stalled = last();
    stalled.stalled = true;
    const p = c.stat('x.md');
    await expect(p).rejects.toMatchObject({ code: 'EDISCONNECTED' });
    await until(() => c.state === 'connected' && last() !== stalled, 5000, 'reconnect after stall');
    expect(await c.stat('x.md')).toBeNull();
  });

  it('leaves the old or the new file when the server dies during a write', async () => {
    const c = await start();
    const target = path.join(vault, 'doc.bin');
    const oldData = crypto.randomBytes(1024 * 1024);
    const newData = crypto.randomBytes(3 * 1024 * 1024);
    // Measure the bytes one upload takes, so the last kill point lands when the server has it all.
    fs.writeFileSync(target, oldData);
    const before = last().up;
    await c.write('doc.bin', newData);
    const uploadBytes = last().up - before;
    for (const killAt of [4096, uploadBytes >> 1, uploadBytes - 100, uploadBytes]) {
      fs.writeFileSync(target, oldData);
      await until(() => c.state === 'connected', 5000, 'connected');
      const p = last();
      p.killAfterUp = p.up + killAt;
      const res = await c.write('doc.bin', newData).then(() => 'ok', (e) => e.code);
      expect(['ok', 'EDISCONNECTED']).toContain(res);
      const now = fs.readFileSync(target);
      expect(now.equals(oldData) || now.equals(newData), `kill after ${killAt} bytes`).toBe(true);
      if (res === 'ok') expect(now.equals(newData)).toBe(true);
    }
  });

  it('lets the caller detect a write that landed but lost its reply', async () => {
    const c = await start();
    const loaded = await c.write('note.md', 'before');
    const p = last();
    p.stalled = true;
    const pending = c.write('note.md', 'after', { ifMatch: { ...loaded.stat, hash: loaded.hash } });
    await until(() => fs.readFileSync(path.join(vault, 'note.md'), 'utf8') === 'after', 5000, 'write landed');
    p.drop();
    await expect(pending).rejects.toMatchObject({ code: 'EDISCONNECTED' });
    await until(() => c.state === 'connected', 5000, 'reconnected');
    const ino = fs.statSync(path.join(vault, 'note.md')).ino;
    // The caller retries with the same ifMatch: the bytes are already there, so it succeeds without a write.
    const retried = await c.write('note.md', 'after', { ifMatch: { ...loaded.stat, hash: loaded.hash } });
    expect(retried.hash).toBe(sha('after'));
    expect(fs.statSync(path.join(vault, 'note.md')).ino).toBe(ino);
    // Another writer holding the old version is refused.
    await expect(c.write('note.md', 'other edit', { ifMatch: { ...loaded.stat, hash: loaded.hash } })).rejects.toMatchObject({ code: 'ECONFLICT' });
  });
});

/** An in-process fake server: prints the start marker, answers the hello with `hello`, then runs `after`. */
function fakeServer(hello: object, after?: (write: (b: Buffer) => void) => void): SpawnFn & { calls: string[][] } {
  const calls: string[][] = [];
  const fn = ((_cmd: string, args: string[]) => {
    calls.push(args);
    const child = Object.assign(new EventEmitter(), {
      stdin: new PassThrough(),
      stdout: new PassThrough(),
      stderr: new PassThrough(),
      kill: () => {
        child.stdout.end();
        child.emit('exit', null, 'SIGTERM');
        return true;
      },
    });
    const dec = new FrameDecoder();
    child.stdin.on('data', (b: Buffer) => {
      for (const f of dec.push(b)) {
        if (f.type === FrameType.Request) child.stdout.write(encodeFrame(FrameType.Response, f.id, {}));
        if (f.type !== FrameType.Ping || !(f.header as { hello?: unknown })?.hello) continue;
        child.stdout.write(encodeFrame(FrameType.Ping, 0, { hello }));
        after?.((x) => child.stdout.write(x));
      }
    });
    queueMicrotask(() => child.stdout.write(`motd\n\n${MARK}EXEC\n`));
    return child as unknown as SpawnedProcess;
  }) as unknown as SpawnFn & { calls: string[][] };
  fn.calls = calls;
  return fn;
}

describe('version skew and hostile servers', () => {
  it('reinstalls once when the server speaks another protocol major, then fails clearly', async () => {
    home = makeHome();
    const spawnFn = fakeServer({ protocol: 2, minProtocol: 2, appVersion: 'future', bundleHash: 'x', features: [], mode: 'vault', root: '/v', node: 'v99' });
    const c = new RemoteConnection({ host: 'h', root: '/v', bundlePath: await buildServerBundle(), appVersion: 'test', spawn: spawnFn, connectTimeoutMs: 5000 });
    conns.push(c);
    const err = await c.open().catch((e) => e);
    expect(err).toMatchObject({ kind: 'protocol' });
    expect(err.message).toMatch(/protocol 2 but this app speaks 1/);
    expect(spawnFn.calls).toHaveLength(2);
    expect(spawnFn.calls[0][spawnFn.calls[0].length - 1]).not.toContain('rm -f "$F"');
    expect(spawnFn.calls[1][spawnFn.calls[1].length - 1]).toContain('rm -f "$F"');
    expect(c.state).toBe('failed');
  });

  it('drops the connection when the server sends a request frame', async () => {
    home = makeHome();
    const hello = { protocol: 1, minProtocol: 1, appVersion: 'x', bundleHash: 'x', features: [], mode: 'browse', root: null, node: 'v20' };
    const spawnFn = fakeServer(hello, (write) => setTimeout(() => write(encodeFrame(FrameType.Request, 2, { m: 'shell.openExternal', a: ['file:///'] })), 20));
    const c = new RemoteConnection({ host: 'h', root: null, bundlePath: await buildServerBundle(), appVersion: 'test', spawn: spawnFn, backoffMs: [60_000], connectTimeoutMs: 5000 });
    conns.push(c);
    await c.open();
    expect(c.state).toBe('connected');
    await until(() => c.state === 'offline', 2000, 'connection dropped');
  });

  it('ignores unknown event kinds', async () => {
    home = makeHome();
    const logs: string[] = [];
    const hello = { protocol: 1, minProtocol: 1, appVersion: 'x', bundleHash: 'x', features: [], mode: 'browse', root: null, node: 'v20' };
    const spawnFn = fakeServer(hello, (write) => {
      write(encodeFrame(FrameType.Event, 0, { v: { openUrl: 'https://example.invalid' } }));
      write(encodeFrame(FrameType.Event, 0, { v: { git: 'changed' } }));
    });
    const c = new RemoteConnection({ host: 'h', root: null, bundlePath: await buildServerBundle(), appVersion: 'test', spawn: spawnFn, connectTimeoutMs: 5000, log: (m) => logs.push(m) });
    conns.push(c);
    let git = 0;
    c.onGitChange(() => git++);
    await c.open();
    await until(() => git === 1, 2000, 'git event');
    await sleep(20);
    expect(c.state).toBe('connected');
    expect(logs.some((l) => l.includes('unknown event: openUrl'))).toBe(true);
  });
});
