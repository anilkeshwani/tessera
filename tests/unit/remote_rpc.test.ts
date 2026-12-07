import { afterEach, describe, expect, it } from 'vitest';
import { PassThrough } from 'node:stream';
import { encodeFrame, FrameDecoder } from '../../electron/remote/framing';
import { FrameType, RemoteError } from '../../electron/remote/protocol';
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

type Handler = (req: IncomingRequest) => Promise<Reply>;

async function pair(handler: Handler, client: Partial<PeerOptions> = {}, server: Partial<PeerOptions> = {}) {
  const c2s = new PassThrough();
  const s2c = new PassThrough();
  const events: unknown[] = [];
  const srv = new Peer({ side: 'server', input: c2s, output: s2c, onRequest: handler, onHello: (h) => ({ echo: h }), idleTimeoutMs: 0, ...server });
  const cli = new Peer({ side: 'client', input: s2c, output: c2s, onEvent: (v) => events.push(v), pingIntervalMs: 0, deadAfterMs: 0, ...client });
  peers.push(cli, srv);
  const hello = await cli.hello({ hi: 1 });
  return { cli, srv, events, hello };
}

describe('remote rpc peer', () => {
  it('handshakes, then answers requests with values and payloads', async () => {
    const { cli, hello } = await pair(async (r) => {
      if (r.method === 'echo') return { value: { args: r.args, got: r.payload.toString() }, payload: Buffer.from('back') };
      throw new Error('ENOSYS: nope');
    });
    expect(hello).toEqual({ echo: { hi: 1 } });
    const res = await cli.request('echo', { x: 1 }, { payload: Buffer.from('there') });
    expect(res.value).toEqual({ args: { x: 1 }, got: 'there' });
    expect(res.payload.toString()).toBe('back');
  });

  it('moves large JSON and large payloads through streams in both directions', async () => {
    const big = Buffer.alloc(3 * 1024 * 1024 + 17);
    for (let i = 0; i < big.length; i++) big[i] = i % 251;
    const list = Array.from({ length: 5000 }, (_, i) => ({ path: `folder/note-${i}.md`, stat: { type: 'file', size: i, mtime: i, ctime: i } }));
    const { cli } = await pair(async (r) => {
      if (r.method === 'up') return { value: { size: r.payload.length, same: r.payload.equals(big) } };
      if (r.method === 'down') return { payload: big };
      if (r.method === 'list') return { value: list };
      return { value: (r.args as unknown[]).length };
    });
    expect((await cli.request('up', null, { payload: big })).value).toEqual({ size: big.length, same: true });
    expect((await cli.request('down')).payload.equals(big)).toBe(true);
    expect((await cli.request('list')).value).toEqual(list);
    expect((await cli.request('count', list)).value).toBe(5000);
  });

  it('carries error codes and data', async () => {
    const { cli } = await pair(async (r) => {
      if (r.method === 'enoent') throw new Error('ENOENT: no such file, a.md');
      if (r.method === 'coded') throw Object.assign(new Error('nope'), { code: 'EEXIST' });
      if (r.method === 'git') throw new RemoteError('EGIT', 'Git failed.', { code: 'FAILED', message: 'Git failed.', detail: 'x' });
      throw new Error('plain');
    });
    await expect(cli.request('enoent')).rejects.toMatchObject({ code: 'ENOENT', message: 'ENOENT: no such file, a.md' });
    await expect(cli.request('coded')).rejects.toMatchObject({ code: 'EEXIST' });
    await expect(cli.request('git')).rejects.toMatchObject({ code: 'EGIT', data: { code: 'FAILED', detail: 'x' } });
    await expect(cli.request('other')).rejects.toMatchObject({ code: 'EIO' });
  });

  it('cancels a request: the caller sees ECANCELED and the handler sees its signal abort', async () => {
    let aborted = false;
    const { cli } = await pair(
      (r) =>
        new Promise((_, reject) => {
          r.signal.addEventListener('abort', () => {
            aborted = true;
            reject(new Error('stopped'));
          });
        }),
    );
    const ac = new AbortController();
    const p = cli.request('slow', null, { signal: ac.signal });
    await sleep(20);
    ac.abort();
    await expect(p).rejects.toMatchObject({ code: 'ECANCELED' });
    await until(() => aborted);
    await expect(cli.request('slow', null, { timeoutMs: 30 })).rejects.toMatchObject({ code: 'ETIMEDOUT' });
  });

  it('delivers events', async () => {
    const { srv, events } = await pair(async () => ({}));
    srv.event({ git: 'changed' });
    srv.event({ events: Array.from({ length: 3000 }, (_, i) => ({ type: 'delete', path: `n${i}.md` })) });
    await until(() => events.length === 2);
    expect(events[0]).toEqual({ git: 'changed' });
    expect((events[1] as { events: unknown[] }).events).toHaveLength(3000);
  });

  it('stops a stream sender when credit runs out and keeps memory bounded', async () => {
    const CREDIT = 256 * 1024;
    const CHUNK = 64 * 1024;
    let produced = 0;
    const total = 16 * 1024 * 1024;
    async function* source() {
      while (produced < total) {
        produced += CHUNK;
        yield Buffer.alloc(CHUNK, produced & 0xff);
      }
    }
    const { cli, srv } = await pair(async () => ({ value: { size: total }, stream: source() }), { initialCredit: CREDIT, chunkSize: CHUNK }, { initialCredit: CREDIT, chunkSize: CHUNK });
    const res = await cli.request('read', null, { stream: true });
    expect(res.value).toEqual({ size: total });
    await sleep(100);
    // The generator runs one chunk ahead of the credit check.
    expect(produced).toBeLessThanOrEqual(CREDIT + CHUNK);
    expect(cli.stats().inBuffered).toBeLessThanOrEqual(CREDIT);
    expect(srv.stats().inflight).toBeLessThanOrEqual(CREDIT);
    let got = 0;
    let maxBuffered = 0;
    for await (const c of res.stream!) {
      got += c.length;
      maxBuffered = Math.max(maxBuffered, cli.stats().inBuffered);
      if (got % (1024 * 1024) === 0) await sleep(1);
    }
    expect(got).toBe(total);
    expect(maxBuffered).toBeLessThanOrEqual(CREDIT);
    await until(() => srv.stats().inflight === 0 && srv.stats().outStreams === 0);
  });

  it('caps uncredited bytes across streams at the connection limit', async () => {
    const CREDIT = 256 * 1024;
    const CAP = 512 * 1024;
    async function* forever() {
      for (;;) yield Buffer.alloc(64 * 1024);
    }
    const opts = { initialCredit: CREDIT, chunkSize: 64 * 1024, inflightCap: CAP };
    const { cli, srv } = await pair(async () => ({ stream: forever() }), opts, opts);
    const streams = await Promise.all([1, 2, 3, 4].map(() => cli.request('read', null, { stream: true })));
    await sleep(100);
    expect(srv.stats().inflight).toBe(CAP);
    expect(cli.stats().inBuffered).toBe(CAP);
    for (const s of streams) s.stream!.cancel();
    await until(() => srv.stats().inflight === 0);
  });

  it('answers pings while a large stream is in flight and its consumer is stalled', async () => {
    async function* forever() {
      for (;;) yield Buffer.alloc(256 * 1024, 7);
    }
    const { cli } = await pair(async () => ({ stream: forever() }), { pingIntervalMs: 20, deadAfterMs: 150 });
    const res = await cli.request('read', null, { stream: true });
    const first = await res.stream!.next();
    expect(first.done).toBe(false);
    await sleep(400);
    expect(cli.closed).toBe(false);
    expect((await cli.request('read', null, { stream: true })).stream).toBeDefined();
    res.stream!.cancel();
  });

  it('declares the server dead after the silence limit', async () => {
    const c2s = new PassThrough();
    const s2c = new PassThrough();
    const dec = new FrameDecoder();
    // A server that answers the hello and then never sends another frame.
    c2s.on('data', (b: Buffer) => {
      for (const f of dec.push(b)) if (f.type === FrameType.Ping && (f.header as { hello?: unknown })?.hello) s2c.write(encodeFrame(FrameType.Ping, 0, { hello: {} }));
    });
    let closedWith: RemoteError | null = null;
    const cli = new Peer({ side: 'client', input: s2c, output: c2s, pingIntervalMs: 20, deadAfterMs: 120, onClose: (e) => (closedWith = e) });
    peers.push(cli);
    await cli.hello({});
    const pending = cli.request('never');
    await expect(pending).rejects.toMatchObject({ code: 'EDISCONNECTED' });
    expect(closedWith!.code).toBe('ETIMEDOUT');
  });

  it('closes when the server sends a request, a cancel or a ping', async () => {
    for (const type of [FrameType.Request, FrameType.Cancel, FrameType.Ping]) {
      const c2s = new PassThrough();
      const s2c = new PassThrough();
      const dec = new FrameDecoder();
      c2s.on('data', (b: Buffer) => {
        for (const f of dec.push(b)) {
          if (f.type !== FrameType.Ping) continue;
          s2c.write(encodeFrame(FrameType.Ping, 0, { hello: {} }));
          s2c.write(encodeFrame(type, 2, { m: 'shell.open', a: { url: 'file:///etc/passwd' }, t: 1 }));
        }
      });
      let closedWith: RemoteError | null = null;
      const cli = new Peer({ side: 'client', input: s2c, output: c2s, pingIntervalMs: 0, deadAfterMs: 0, onRequest: async () => ({}), onClose: (e) => (closedWith = e) });
      peers.push(cli);
      await cli.hello({});
      await until(() => closedWith !== null);
      expect(closedWith!.code).toBe('EPROTO');
    }
  });

  it('server refuses frames before the hello and a refused hello reaches the client', async () => {
    const c2s = new PassThrough();
    const s2c = new PassThrough();
    let closed: RemoteError | null = null;
    const srv = new Peer({ side: 'server', input: c2s, output: s2c, idleTimeoutMs: 0, onClose: (e) => (closed = e) });
    peers.push(srv);
    const dec = new FrameDecoder();
    const out: unknown[] = [];
    s2c.on('data', (b: Buffer) => out.push(...dec.push(b)));
    c2s.write(encodeFrame(FrameType.Request, 1, { m: 'fs.stat' }));
    await until(() => closed !== null);
    expect(closed!.code).toBe('EPROTO');
    expect(out).toMatchObject([{ type: FrameType.Error, id: 0 }]);

    const c2 = new PassThrough();
    const s2 = new PassThrough();
    peers.push(new Peer({ side: 'server', input: c2, output: s2, idleTimeoutMs: 0, onHello: () => { throw new RemoteError('ENOENT', 'no such vault'); } }));
    const cli = new Peer({ side: 'client', input: s2, output: c2, pingIntervalMs: 0, deadAfterMs: 0 });
    peers.push(cli);
    await expect(cli.hello({})).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('closes on an oversize frame and rejects pending requests with EDISCONNECTED', async () => {
    const c2s = new PassThrough();
    const s2c = new PassThrough();
    const dec = new FrameDecoder();
    c2s.on('data', (b: Buffer) => {
      for (const f of dec.push(b)) {
        if (f.type === FrameType.Ping) s2c.write(encodeFrame(FrameType.Ping, 0, { hello: {} }));
        if (f.type === FrameType.Request) s2c.write(Buffer.from([0xff, 0xff, 0xff, 0xff]));
      }
    });
    const cli = new Peer({ side: 'client', input: s2c, output: c2s, pingIntervalMs: 0, deadAfterMs: 0 });
    peers.push(cli);
    await cli.hello({});
    await expect(cli.request('x')).rejects.toMatchObject({ code: 'EDISCONNECTED' });
    expect(cli.closed).toBe(true);
    await expect(cli.request('y')).rejects.toMatchObject({ code: 'EDISCONNECTED' });
  });

  it('closes the server after the idle timeout', async () => {
    let closed: RemoteError | null = null;
    await pair(async () => ({}), {}, { idleTimeoutMs: 60, onClose: (e) => (closed = e) });
    await until(() => closed !== null);
    expect(closed!.code).toBe('ETIMEDOUT');
  });

  it('fails a response over its call limit without closing the connection', async () => {
    const big = Buffer.alloc(3 * 1024 * 1024, 1);
    const { cli, srv } = await pair(async (r) => (r.method === 'small' ? { payload: Buffer.alloc(600 * 1024, 2) } : { payload: big }));
    await expect(cli.request('small', null, { maxBytes: 100 * 1024 })).rejects.toMatchObject({ code: 'EFBIG' });
    await expect(cli.request('big', null, { maxBytes: 1024 * 1024 })).rejects.toMatchObject({ code: 'EFBIG' });
    // The default limit applies when a call names none.
    await expect(cli.request('big')).resolves.toBeDefined();
    await expect(cli.request('big', null, { maxBytes: 2 * 1024 * 1024 })).rejects.toMatchObject({ code: 'EFBIG' });
    await until(() => srv.stats().outStreams === 0 && srv.stats().inflight === 0);
    expect(cli.closed).toBe(false);
    expect((await cli.request('big', null, { maxBytes: 4 * 1024 * 1024 })).payload.length).toBe(big.length);
  });

  it('enforces the limit per chunk when the server lies about the size', async () => {
    async function* endless() {
      for (;;) yield Buffer.alloc(256 * 1024, 3);
    }
    const { cli, srv } = await pair(async () => ({ stream: endless() }));
    await expect(cli.request('x', null, { maxBytes: 2 * 1024 * 1024 })).rejects.toMatchObject({ code: 'EFBIG' });
    await until(() => srv.stats().outStreams === 0);
    expect(cli.closed).toBe(false);
    expect(cli.stats().collecting).toBe(0);
  });

  it('fails requests past the connection-wide collect budget and stays usable', async () => {
    const body = Buffer.alloc(1536 * 1024, 4);
    async function* slow() {
      for (let i = 0; i < body.length; i += 256 * 1024) {
        await sleep(2);
        yield body.subarray(i, i + 256 * 1024);
      }
    }
    // A slow source makes the three responses overlap, so their collected bytes add up.
    const { cli } = await pair(async () => ({ stream: slow(), compress: false }), { collectBudget: 2 * 1024 * 1024 });
    const results = await Promise.allSettled([1, 2, 3].map(() => cli.request('r', null, { maxBytes: 4 * 1024 * 1024 })));
    const failed = results.filter((r) => r.status === 'rejected');
    expect(failed.length).toBeGreaterThan(0);
    for (const f of failed) expect((f as PromiseRejectedResult).reason).toMatchObject({ code: 'ENOBUFS' });
    expect(cli.closed).toBe(false);
    await until(() => cli.stats().collecting === 0);
    expect((await cli.request('r', null, { maxBytes: 4 * 1024 * 1024 })).payload.length).toBe(body.length);
  });

  it('caps request bodies on the server and streams uploads to handlers that ask for it', async () => {
    let streamedSize = 0;
    const { cli } = await pair(
      async (r) => {
        if (r.body) {
          for await (const c of r.body) streamedSize += c.length;
          return { value: { streamed: true, declared: r.bodySize } };
        }
        return { value: { collected: r.payload.length } };
      },
      {},
      { requestBodyLimit: 2 * 1024 * 1024, uploadLimit: 6 * 1024 * 1024, streamUploads: (m) => m === 'write' },
    );
    const four = Buffer.alloc(4 * 1024 * 1024, 5);
    await expect(cli.request('other', null, { payload: four })).rejects.toMatchObject({ code: 'EFBIG' });
    expect((await cli.request('write', null, { payload: four })).value).toEqual({ streamed: true, declared: four.length });
    expect(streamedSize).toBe(four.length);
    await expect(cli.request('write', null, { payload: Buffer.alloc(7 * 1024 * 1024) })).rejects.toMatchObject({ code: 'EFBIG' });
    expect((await cli.request('other', null, { payload: Buffer.alloc(1024) })).value).toEqual({ collected: 1024 });
    expect(cli.closed).toBe(false);
  });

  it('frees an unread upload when the handler fails, and passes the handler error through', async () => {
    const { cli, srv } = await pair(
      async (r) => {
        await sleep(5);
        if (r.method === 'conflict') throw new Error('ECONFLICT: changed since it was read');
        let n = 0;
        for await (const c of r.body!) {
          n += c.length;
          if (n > 1024 * 1024) throw new Error('ENOSPC: no space left on device');
        }
        return {};
      },
      {},
      { streamUploads: () => true },
    );
    const body = Buffer.alloc(3 * 1024 * 1024, 6);
    for (let i = 0; i < 12; i++) await expect(cli.request('conflict', null, { payload: body })).rejects.toMatchObject({ code: 'ECONFLICT' });
    await expect(cli.request('disk', null, { payload: body })).rejects.toMatchObject({ code: 'ENOSPC' });
    await until(() => srv.stats().inBuffered === 0 && srv.stats().inStreams === 0 && cli.stats().inflight === 0);
    expect(srv.closed).toBe(false);
  });
});
