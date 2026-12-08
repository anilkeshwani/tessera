import { afterEach, describe, expect, it } from 'vitest';
import { PassThrough } from 'node:stream';
import { encodeFrame, FrameDecoder, type Frame } from '../../electron/remote/framing';
import { FrameType } from '../../electron/remote/protocol';
import { Peer, type IncomingRequest, type PeerOptions, type Reply } from '../../electron/remote/rpc';

const peers: Peer[] = [];
afterEach(() => {
  for (const p of peers.splice(0)) p.close();
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(cond: () => boolean, ms = 2000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error('condition not met in time');
    await sleep(5);
  }
}

/** A client Peer whose server is the test: it reads the client's frames and writes frames by hand. */
async function rawClient(opts: Partial<PeerOptions> = {}) {
  const c2s = new PassThrough();
  const s2c = new PassThrough();
  const seen: Frame[] = [];
  const dec = new FrameDecoder();
  c2s.on('data', (b: Buffer) => seen.push(...dec.push(b)));
  let closed: Error | null = null;
  const cli = new Peer({ side: 'client', input: s2c, output: c2s, pingIntervalMs: 0, deadAfterMs: 0, onClose: (e) => (closed = e), ...opts });
  peers.push(cli);
  const hello = cli.hello({ hi: 1 });
  await until(() => seen.length > 0);
  s2c.write(encodeFrame(FrameType.Ping, 0, { hello: { ok: 1 } }));
  await hello;
  const send = (type: FrameType, id: number, header?: unknown, payload?: Uint8Array) => s2c.write(encodeFrame(type, id, header, payload));
  const requestId = async (method: string) => {
    await until(() => seen.some((f) => f.type === FrameType.Request && (f.header as { m: string }).m === method));
    return seen.find((f) => f.type === FrameType.Request && (f.header as { m: string }).m === method)!.id;
  };
  return { cli, send, requestId, seen, closed: () => closed };
}

type Handler = (req: IncomingRequest) => Promise<Reply>;
async function pair(handler: Handler, client: Partial<PeerOptions> = {}, server: Partial<PeerOptions> = {}) {
  const c2s = new PassThrough();
  const s2c = new PassThrough();
  const srv = new Peer({ side: 'server', input: c2s, output: s2c, onRequest: handler, onHello: () => ({}), idleTimeoutMs: 0, ...server });
  const cli = new Peer({ side: 'client', input: s2c, output: c2s, pingIntervalMs: 0, deadAfterMs: 0, ...client });
  peers.push(cli, srv);
  await cli.hello({});
  return { cli, srv };
}

describe('responses and errors the client did not ask for', () => {
  it('closes on a duplicate streamed response, fails the first collect and releases the budget', async () => {
    const r = await rawClient();
    const p = r.cli.request('big');
    p.catch(() => {});
    const id = await r.requestId('big');
    r.send(FrameType.Response, id, { s: -1 });
    r.send(FrameType.Chunk, id, undefined, Buffer.alloc(1000, 1));
    await until(() => r.cli.stats().collecting === 1000);
    r.send(FrameType.Response, id, { s: -1 });
    await expect(p).rejects.toMatchObject({ code: 'EDISCONNECTED' });
    expect(r.cli.closed).toBe(true);
    expect(r.cli.stats().collecting).toBe(0);
    expect(r.closed()).toMatchObject({ code: 'EPROTO' });
  });

  it('closes on a response or an error for an id nobody awaits', async () => {
    for (const type of [FrameType.Response, FrameType.Error]) {
      const r = await rawClient();
      r.send(type, 99, type === FrameType.Error ? { code: 'EIO', message: 'x' } : { v: 1 });
      await until(() => r.cli.closed);
      expect(r.closed()).toMatchObject({ code: 'EPROTO' });
    }
  });

  it('closes on a second response after the first one settled the call', async () => {
    const r = await rawClient();
    const p = r.cli.request('once');
    const id = await r.requestId('once');
    r.send(FrameType.Response, id, { v: 1 });
    await p;
    r.send(FrameType.Response, id, { v: 2 });
    await until(() => r.cli.closed);
  });

  it('accepts the one late answer to a call it gave up on', async () => {
    const r = await rawClient();
    const p = r.cli.request('slow', null, { timeoutMs: 20 });
    await expect(p).rejects.toMatchObject({ code: 'ETIMEDOUT' });
    const id = await r.requestId('slow');
    await until(() => r.seen.some((f) => f.type === FrameType.Cancel && f.id === id));
    r.send(FrameType.Response, id, { v: 1 });
    await sleep(30);
    expect(r.cli.closed).toBe(false);
    r.send(FrameType.Response, id, { v: 1 });
    await until(() => r.cli.closed);
  });
});

describe('stream chunks after the end', () => {
  it('closes when a chunk follows the end chunk before the consumer read it', async () => {
    const r = await rawClient();
    const p = r.cli.request('s', null, { stream: true });
    const id = await r.requestId('s');
    r.send(FrameType.Response, id, { s: -1 });
    const res = await p;
    r.send(FrameType.Chunk, id, undefined, Buffer.from('a'));
    r.send(FrameType.Chunk, id);
    r.send(FrameType.Chunk, id, undefined, Buffer.from('late'));
    await until(() => r.cli.closed);
    expect(r.closed()).toMatchObject({ code: 'EPROTO' });
    const got: string[] = [];
    await (async () => {
      for await (const c of res.stream!) got.push(c.toString());
    })().catch(() => {});
    expect(got).not.toContain('late');
  });

  it('closes when a chunk follows the end chunk after the stream was fully read', async () => {
    const r = await rawClient();
    const p = r.cli.request('s', null, { stream: true });
    const id = await r.requestId('s');
    r.send(FrameType.Response, id, { s: -1 });
    const res = await p;
    r.send(FrameType.Chunk, id, undefined, Buffer.from('a'));
    r.send(FrameType.Chunk, id);
    const got: string[] = [];
    for await (const c of res.stream!) got.push(c.toString());
    expect(got).toEqual(['a']);
    r.send(FrameType.Chunk, id, undefined, Buffer.from('late'));
    await until(() => r.cli.closed);
  });
});

describe('events', () => {
  it('refuses an oversized payload with a thrown error and stays usable', async () => {
    const { srv } = await pair(async () => ({}));
    const huge = { events: Array.from({ length: 40_000 }, (_, i) => ({ type: 'modify', path: `n/${i}-${'x'.repeat(40)}.md`, stat: { type: 'file', size: i, mtime: i * 1000 + 7, ctime: i * 3 } })) };
    expect(() => srv.event(huge, Buffer.alloc(1024 * 1024 + 1, 1))).toThrow(/EFBIG/);
    expect(srv.closed).toBe(false);
    expect(() => srv.event({ git: 'changed' })).not.toThrow();
  });
});

describe('timeouts', () => {
  it('times out a call that sets none, with ETIMEDOUT, and tells the server to cancel', async () => {
    let aborted = false;
    const { cli } = await pair(
      (r) =>
        new Promise(() => {
          r.signal.addEventListener('abort', () => (aborted = true));
        }),
      { requestTimeoutMs: 40 },
    );
    await expect(cli.request('hang')).rejects.toMatchObject({ code: 'ETIMEDOUT' });
    await until(() => aborted);
  });

  it('lets a call choose its own timeout, and a stream call has none by default', async () => {
    const { cli } = await pair(async (r) => (r.method === 'wait' ? (await sleep(80), { value: 1 }) : { stream: (async function* () { await sleep(80); yield Buffer.from('x'); })() }), { requestTimeoutMs: 20 });
    expect((await cli.request('wait', null, { timeoutMs: 500 })).value).toBe(1);
    const s = await cli.request('stream', null, { stream: true });
    const got: Buffer[] = [];
    for await (const c of s.stream!) got.push(c);
    expect(Buffer.concat(got).toString()).toBe('x');
  });

  it('cancels a stream nobody reads, throws in its iterator and frees the sender', async () => {
    const chunk = Buffer.alloc(64 * 1024, 7);
    const { cli, srv } = await pair(
      async () => ({
        stream: (async function* () {
          for (;;) yield chunk;
        })(),
      }),
      { streamIdleMs: 60 },
      { chunkSize: 64 * 1024 },
    );
    const res = await cli.request('forever', null, { stream: true });
    await until(() => srv.stats().inflight > 0);
    await sleep(150);
    await expect(res.stream![Symbol.asyncIterator]().next()).rejects.toMatchObject({ code: 'ETIMEDOUT' });
    await until(() => srv.stats().inflight === 0 && srv.stats().outStreams === 0);
    expect(cli.stats().inBuffered).toBe(0);
    expect(cli.closed).toBe(false);
  });

  it('does not cancel a stream that is being read', async () => {
    const { cli } = await pair(
      async () => ({
        stream: (async function* () {
          for (let i = 0; i < 5; i++) {
            await sleep(30);
            yield Buffer.from(String(i));
          }
        })(),
      }),
      { streamIdleMs: 100 },
    );
    const res = await cli.request('slowly', null, { stream: true });
    const got: string[] = [];
    for await (const c of res.stream!) got.push(c.toString());
    expect(got.join('')).toBe('01234');
  });
});

describe('ping', () => {
  it('resolves with the round trip, times out without a pong and rejects on close', async () => {
    const r = await rawClient();
    const p = r.cli.ping();
    await until(() => r.seen.some((f) => f.type === FrameType.Ping && (f.header as { t?: number }).t !== undefined));
    const t = r.seen.find((f) => f.type === FrameType.Ping && (f.header as { t?: number }).t !== undefined)!.header as { t: number };
    r.send(FrameType.Pong, 0, { t: t.t });
    expect(await p).toBeGreaterThanOrEqual(0);
    await expect(r.cli.ping(20)).rejects.toMatchObject({ code: 'ETIMEDOUT' });
    const last = r.cli.ping();
    r.cli.close();
    await expect(last).rejects.toMatchObject({ code: 'EDISCONNECTED' });
  });
});
