import { budgetMs } from '../timingBudget';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { MARK } from '../../electron/remote/bootstrap';
import { RemoteConnection, type RemoteConnectionOptions, type SpawnedProcess } from '../../electron/remote/connection';
import { PROTOCOL } from '../../electron/remote/protocol';
import { Peer } from '../../electron/remote/rpc';
import { sleep, tempDir, until } from './remote_testkit';

/** A stand-in for `ssh`. `serve` makes it answer the bootstrap and the hello like a real server; otherwise it stays silent. */
class FakeSsh extends EventEmitter implements SpawnedProcess {
  stdin = new PassThrough();
  stdout = new PassThrough();
  stderr = new PassThrough();
  signals: string[] = [];
  gone = false;
  peer: Peer | null = null;

  constructor(readonly startedAt: number, serve: boolean) {
    super();
    if (serve) {
      this.stdout.write(`\n${MARK}EXEC\n`);
      this.peer = new Peer({
        side: 'server',
        input: this.stdin,
        output: this.stdout,
        idleTimeoutMs: 0,
        onHello: () => ({ protocol: PROTOCOL, minProtocol: PROTOCOL, appVersion: 'test', bundleHash: 'x', features: [], mode: 'browse', root: null, node: 'v20.0.0' }),
        onRequest: async () => ({ value: null }),
      });
    }
  }

  get killed(): boolean {
    return this.signals.length > 0;
  }

  kill(signal: NodeJS.Signals | number = 'SIGTERM'): boolean {
    this.signals.push(String(signal));
    this.die();
    return true;
  }

  /** The link drops: stdout ends and the process exits. */
  die(): void {
    if (this.gone) return;
    this.gone = true;
    this.peer?.close();
    this.stdout.end();
    this.stderr.end();
    this.emit('exit', 255, null);
  }
}

let bundlePath: string;
const conns: RemoteConnection[] = [];
let fakes: FakeSsh[] = [];
beforeAll(() => {
  bundlePath = path.join(tempDir('tessera-review-conn-'), 'tessera-server.mjs');
  fs.writeFileSync(bundlePath, 'not a real bundle');
});
afterEach(() => {
  for (const c of conns.splice(0)) c.close();
  for (const f of fakes) f.die();
  fakes = [];
});

function make(serveFor: (n: number) => boolean, extra: Partial<RemoteConnectionOptions> = {}): RemoteConnection {
  const c = new RemoteConnection({
    host: 'fake',
    root: null,
    bundlePath,
    appVersion: 'test',
    spawn: () => {
      const f = new FakeSsh(Date.now(), serveFor(fakes.length + 1));
      fakes.push(f);
      return f;
    },
    pingIntervalMs: 0,
    deadAfterMs: 0,
    backoffMs: [20, 40, 80],
    connectTimeoutMs: 5000,
    ...extra,
  });
  conns.push(c);
  return c;
}

describe('one ssh per attempt', () => {
  it('ignores reconnectNow while open() is connecting, and kills the child on close', async () => {
    const c = make(() => false);
    const opening = c.open();
    opening.catch(() => {});
    await until(() => fakes.length === 1);
    c.reconnectNow();
    c.reconnectNow();
    await sleep(50);
    expect(fakes).toHaveLength(1);
    c.close();
    expect(fakes[0].killed).toBe(true);
    await expect(opening).rejects.toBeDefined();
    await sleep(80);
    expect(fakes).toHaveLength(1);
  });

  it('joins a second open() to the attempt in progress', async () => {
    const c = make(() => false);
    const a = c.open();
    const b = c.open();
    a.catch(() => {});
    expect(b).toBe(a);
    await sleep(20);
    expect(fakes).toHaveLength(1);
  });

  it('kills every child when close() comes during a reconnect attempt', async () => {
    const c = make((n) => n === 1, { backoffMs: [10] });
    await c.open();
    fakes[0].die();
    await until(() => fakes.length === 2);
    expect(c.state).toBe('offline');
    c.reconnectNow();
    await sleep(40);
    expect(fakes).toHaveLength(2);
    c.close();
    await sleep(100);
    expect(fakes).toHaveLength(2);
    for (const f of fakes) expect(f.gone).toBe(true);
    expect(fakes[1].killed).toBe(true);
  });

  it('spawns nothing more and kills the dead link when close() comes during the backoff', async () => {
    const c = make((n) => n === 1, { backoffMs: [200] });
    await c.open();
    fakes[0].die();
    await until(() => c.state === 'offline');
    c.close();
    await sleep(300);
    expect(fakes).toHaveLength(1);
    expect(fakes[0].killed).toBe(true);
  });
});

describe('stderr capture', () => {
  it('bounds a line without a newline and the total kept', async () => {
    const c = make(() => false);
    const opening = c.open();
    opening.catch(() => {});
    await until(() => fakes.length === 1);
    fakes[0].stderr.write('a'.repeat(1024 * 1024));
    for (let i = 0; i < 40; i++) fakes[0].stderr.write(`${'b'.repeat(3000)}\n`);
    await sleep(50);
    const lines = c.stderrLines();
    expect(Math.max(...lines.map((l) => Buffer.byteLength(l)))).toBeLessThanOrEqual(4096);
    expect(lines.reduce((n, l) => n + Buffer.byteLength(l), 0)).toBeLessThanOrEqual(32 * 1024 + 4096);
    expect(lines.length).toBeLessThanOrEqual(50);
    expect(lines[lines.length - 2]).toBe('b'.repeat(3000));
    c.close();
  });
});

describe('reconnect backoff', () => {
  /** Milliseconds from each loss to the next spawn. */
  async function gaps(extra: Partial<RemoteConnectionOptions>, stayUpMs: number): Promise<number[]> {
    const c = make(() => true, { backoffMs: [60, 500], ...extra });
    await c.open();
    const out: number[] = [];
    for (let i = 0; i < 2; i++) {
      const before = fakes.length;
      await sleep(stayUpMs);
      const lostAt = Date.now();
      fakes[fakes.length - 1].die();
      await until(() => fakes.length === before + 1, 3000, 'next spawn');
      out.push(fakes[fakes.length - 1].startedAt - lostAt);
      await until(() => c.state === 'connected', 3000, 'reconnected');
    }
    return out;
  }

  it('keeps backing off when the server dies right after the hello', async () => {
    const [first, second] = await gaps({ stableAfterMs: 60_000 }, 0);
    expect(first).toBeLessThan(300);
    expect(second).toBeGreaterThanOrEqual(400);
  });

  it('starts over after the connection stayed up for the stable period', async () => {
    const [first, second] = await gaps({ stableAfterMs: 40 }, 120);
    expect(first).toBeLessThan(300);
    expect(second).toBeLessThan(300);
  });
});

describe('round trip and stream listeners', () => {
  it('measures one ping in milliseconds, and rejects when not connected', async () => {
    const c = make(() => true);
    await expect(c.ping()).rejects.toMatchObject({ code: 'EDISCONNECTED' });
    await c.open();
    const ms = await c.ping();
    expect(ms).toBeGreaterThanOrEqual(0);
    expect(ms).toBeLessThan(budgetMs(2000));
  });

  it('does not fire onReconnected for the first open', async () => {
    const c = make(() => true);
    let n = 0;
    c.onReconnected(() => n++);
    await c.open();
    await sleep(30);
    expect(n).toBe(0);
  });

  it('leaves a failed first open failed, with no retry', async () => {
    const c = make(() => false, { connectTimeoutMs: 50 });
    await expect(c.open()).rejects.toBeDefined();
    await sleep(200);
    expect(c.state).toBe('failed');
    expect(fakes).toHaveLength(1);
  });
});
