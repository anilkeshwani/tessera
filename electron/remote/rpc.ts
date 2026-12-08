// One end of a connection, used by both client and server. Large JSON moves into the payload
// (`j: 1`); large payloads and iterable replies travel as credit-controlled streams (`s`), chunk
// frames with the request id ended by an empty chunk. See docs/REMOTE_VAULTS.md.
import type { Readable, Writable } from 'node:stream';
import { encodeFrame, FrameDecoder, type Frame } from './framing';
import {
  CHUNK_SIZE,
  DEAD_AFTER_MS,
  ErrorCode,
  errorCode,
  FrameType,
  IDLE_TIMEOUT_MS,
  INFLIGHT_CAP,
  INITIAL_CREDIT,
  INLINE_MAX,
  JSON_INLINE_MAX,
  COLLECT_BUDGET,
  DEFAULT_RESPONSE_LIMIT,
  REQUEST_BODY_LIMIT,
  UPLOAD_LIMIT,
  PING_INTERVAL_MS,
  REQUEST_TIMEOUT_MS,
  RemoteError,
  STREAM_IDLE_MS,
} from './protocol';

export interface IncomingRequest {
  id: number;
  method: string;
  args: unknown;
  /** Empty when the body arrives as `body`. */
  payload: Buffer;
  /** A streamed upload, for methods `streamUploads` names; at most `bodySize` bytes. */
  body?: AsyncIterable<Buffer>;
  bodySize?: number;
  /** Aborted when the requester cancels or the connection closes. */
  signal: AbortSignal;
}

export interface Reply {
  value?: unknown;
  payload?: Uint8Array;
  /** Sent as a credit-controlled stream after the response header. */
  stream?: AsyncIterable<Uint8Array>;
  /** Default true. False skips deflate for the payload and stream chunks. */
  compress?: boolean;
}

export interface RequestOptions {
  payload?: Uint8Array;
  signal?: AbortSignal;
  /** Rejects with `ETIMEDOUT` and cancels the call. Default: the peer's `requestTimeoutMs` unless `stream` is set; 0 means none. */
  timeoutMs?: number;
  /** Resolve with the response stream instead of collecting it into `payload`. */
  stream?: boolean;
  /** Idle limit of the response stream this call receives; default is the peer's `streamIdleMs`. */
  streamIdleMs?: number;
  /** Largest response body this call accepts when collected; default `DEFAULT_RESPONSE_LIMIT`. */
  maxBytes?: number;
  compress?: boolean;
}

export interface Response {
  value: unknown;
  payload: Buffer;
  stream?: IncomingStream;
}

export interface PeerOptions {
  side: 'client' | 'server';
  input: Readable;
  output: Writable;
  /** Bytes already read from `input` that belong to the frame stream. */
  initialData?: Buffer;
  onRequest?: (req: IncomingRequest) => Promise<Reply>;
  onEvent?: (value: unknown, payload: Buffer) => void;
  /** Server side: validates the client hello and returns the reply hello, or throws to refuse. */
  onHello?: (hello: unknown) => Promise<unknown> | unknown;
  onClose?: (err: RemoteError) => void;
  /** Client side: 0 disables pings. */
  pingIntervalMs?: number;
  /** Client side: closes after this long without any frame from the server. 0 disables. */
  deadAfterMs?: number;
  /** Server side: closes after this long without any frame. 0 disables. */
  idleTimeoutMs?: number;
  initialCredit?: number;
  inflightCap?: number;
  chunkSize?: number;
  /** Client side: bytes held in collected responses at one time across requests. */
  collectBudget?: number;
  /** Server side: largest request body collected into memory. */
  requestBodyLimit?: number;
  /** Server side: methods whose large bodies reach the handler as a stream instead of a buffer. */
  streamUploads?: (method: string) => boolean;
  /** Server side: largest streamed upload. */
  uploadLimit?: number;
  /** Client side: a received stream that no consumer takes a chunk from for this long is canceled. Default `STREAM_IDLE_MS`; 0 disables. */
  streamIdleMs?: number;
  /** Client side: timeout of a call that sets none and does not stream. Default `REQUEST_TIMEOUT_MS`; 0 disables. */
  requestTimeoutMs?: number;
}

const EMPTY = Buffer.alloc(0);
const ABANDONED_MAX = 4096;

interface OutStream {
  credit: number;
  /** Sent but not yet credited back. */
  outstanding: number;
  canceled: boolean;
  done: boolean;
}

interface Pending {
  resolve(r: Response): void;
  reject(e: Error): void;
  wantStream: boolean;
  maxBytes: number;
  streamIdleMs?: number;
  /** Called once when the request settles or is abandoned. */
  cleanup(): void;
}

/** A response being collected into memory, with the bytes it holds against the collect budget. */
interface Collecting {
  p: Pending;
  held: number;
}

interface Served {
  ac: AbortController;
  done: boolean;
}

const disconnected = (why = 'the connection closed') => new RemoteError(ErrorCode.EDISCONNECTED, why);

/** Receives one stream. Iterating takes chunks and grants the sender credit for each one taken. */
export class IncomingStream implements AsyncIterable<Buffer> {
  private queue: Buffer[] = [];
  private ended = false;
  private error: Error | null = null;
  private wake: (() => void) | null = null;
  private granted: number;
  private received = 0;
  private idleTimer: NodeJS.Timeout | null = null;
  /** Bytes queued and not yet taken by the consumer. */
  buffered = 0;

  constructor(
    private peer: Peer,
    readonly id: number,
    initialCredit: number,
    private idleMs = 0,
  ) {
    this.granted = initialCredit;
    this.touchIdle();
  }

  /** True once the sender's end chunk arrived. */
  get sawEnd(): boolean {
    return this.ended && !this.error;
  }

  /** The consumer has not taken a chunk for `idleMs`: free the sender's share of the in-flight cap. */
  private touchIdle(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = null;
    if (this.idleMs <= 0 || this.finished || this.error) return;
    this.idleTimer = setTimeout(() => this.onIdle(), this.idleMs);
    this.idleTimer.unref?.();
  }

  private onIdle(): void {
    this.idleTimer = null;
    if (this.finished || this.error) return;
    const senderDone = this.ended;
    this.queue = [];
    this.peer.consumed(this.buffered);
    this.buffered = 0;
    this.error = new RemoteError(ErrorCode.ETIMEDOUT, `stream ${this.id} was not read for ${this.idleMs} ms and was canceled`);
    this.ended = true;
    this.signal();
    if (senderDone) this.peer.dropIncoming(this);
    else this.peer.cancelIncoming(this);
  }

  /** Returns false when the sender overran its credit. */
  push(chunk: Buffer): boolean {
    this.received += chunk.length;
    if (this.received > this.granted) return false;
    this.queue.push(chunk);
    this.buffered += chunk.length;
    this.signal();
    return true;
  }

  end(): void {
    this.ended = true;
    if (this.queue.length === 0 && this.idleTimer) clearTimeout(this.idleTimer);
    this.signal();
  }

  fail(e: Error): void {
    if (this.ended) return;
    this.error = e;
    this.ended = true;
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.signal();
  }

  /** `fail` that also drops what is queued, so the consumer sees the error at its next call. */
  abort(e: Error): void {
    if (this.ended) return;
    this.queue = [];
    this.peer.consumed(this.buffered);
    this.buffered = 0;
    this.fail(e);
  }

  get finished(): boolean {
    return this.ended && this.queue.length === 0;
  }

  /** Drops queued data and forgets the stream without telling the sender. */
  discard(): void {
    this.queue = [];
    this.peer.consumed(this.buffered);
    this.buffered = 0;
    this.fail(new RemoteError(ErrorCode.ECANCELED, 'stream discarded'));
    this.peer.dropIncoming(this);
  }

  /** Stops the sender and drops queued data. */
  cancel(): void {
    if (this.finished && !this.error) {
      this.peer.dropIncoming(this);
      return;
    }
    this.queue = [];
    this.peer.consumed(this.buffered);
    this.buffered = 0;
    this.fail(new RemoteError(ErrorCode.ECANCELED, 'stream canceled'));
    this.peer.cancelIncoming(this);
  }

  private signal(): void {
    const w = this.wake;
    this.wake = null;
    w?.();
  }

  async next(): Promise<IteratorResult<Buffer>> {
    for (;;) {
      const c = this.queue.shift();
      if (c) {
        this.buffered -= c.length;
        this.peer.consumed(c.length);
        // Granted after the end chunk too: the sender counts these bytes against its in-flight cap until then.
        this.granted += c.length;
        this.peer.grant(this.id, c.length);
        if (this.ended && this.queue.length === 0 && !this.error) {
          this.peer.dropIncoming(this);
          if (this.idleTimer) clearTimeout(this.idleTimer);
        } else this.touchIdle();
        return { value: c, done: false };
      }
      if (this.error) throw this.error;
      if (this.ended) {
        this.peer.dropIncoming(this);
        return { value: undefined, done: true };
      }
      await new Promise<void>((r) => (this.wake = r));
    }
  }

  [Symbol.asyncIterator](): AsyncIterator<Buffer> {
    return {
      next: () => this.next(),
      return: async () => {
        if (!this.finished || this.error) this.cancel();
        return { value: undefined, done: true };
      },
    };
  }

  /**
   * Reads the whole stream into one buffer. Past `limit` bytes, or when `reserve` refuses more
   * memory, the stream is canceled and the call fails; the connection stays up.
   */
  async collect(limit: number, reserve: (n: number) => boolean = () => true, release: (n: number) => void = () => {}): Promise<Buffer> {
    const parts: Buffer[] = [];
    let size = 0;
    try {
      for await (const c of this) {
        if (size + c.length > limit) {
          this.cancel();
          throw new RemoteError('EFBIG', `body exceeds the ${limit} byte limit of this call`);
        }
        if (!reserve(c.length)) {
          this.cancel();
          throw new RemoteError('ENOBUFS', 'too many large responses are being received at once');
        }
        size += c.length;
        parts.push(c);
      }
      return Buffer.concat(parts, size);
    } finally {
      release(size);
    }
  }

  /** Iterates at most `limit` bytes, canceling the sender past it. */
  async *limited(limit: number): AsyncGenerator<Buffer> {
    let size = 0;
    for await (const c of this) {
      size += c.length;
      if (size > limit) {
        this.cancel();
        throw new RemoteError('EFBIG', `body exceeds the ${limit} byte limit`);
      }
      yield c;
    }
  }
}

function* slices(buf: Uint8Array, size: number): Generator<Uint8Array> {
  for (let off = 0; off < buf.length; off += size) yield buf.subarray(off, off + size);
}

async function* fromBuffer(buf: Uint8Array): AsyncGenerator<Uint8Array> {
  yield buf;
}

function packJson(key: 'a' | 'v', value: unknown, payload: Uint8Array | undefined): { header: Record<string, unknown>; payload: Uint8Array | undefined } {
  if (value === undefined) return { header: {}, payload };
  const json = JSON.stringify(value);
  if (json.length > JSON_INLINE_MAX && !payload?.length) return { header: { j: 1 }, payload: Buffer.from(json, 'utf8') };
  return { header: { [key]: value }, payload };
}

function parseJson(buf: Buffer): unknown {
  try {
    return JSON.parse(buf.toString('utf8'));
  } catch {
    throw new RemoteError(ErrorCode.EPROTO, 'body is not valid JSON');
  }
}

export class Peer {
  private decoder = new FrameDecoder();
  private nextId: number;
  /** Requests waiting for their response header. */
  private pending = new Map<number, Pending>();
  /** Streamed responses being collected into memory; kept apart from `pending` so a second response for the id is caught. */
  private collectingById = new Map<number, Collecting>();
  /**
   * Ids this side gave up on (timeout, abort, canceled stream): the server's answer may still be in
   * flight, so one late response or error per id is expected. Bounded; the oldest are forgotten.
   */
  private abandoned = new Map<number, 'await' | 'stream'>();
  /** Ids whose stream ended; a later chunk for one is a protocol error. Bounded like `abandoned`. */
  private endedIds = new Set<number>();
  private served = new Map<number, Served>();
  private outStreams = new Map<number, OutStream>();
  private inStreams = new Map<number, IncomingStream>();
  private waiters = new Set<() => void>();
  private inflight = 0;
  private inBuffered = 0;
  private outputBlocked = false;
  private ready = false;
  private helloWait: { resolve(v: unknown): void; reject(e: Error): void } | null = null;
  private pingTimer: NodeJS.Timeout | null = null;
  private silenceTimer: NodeJS.Timeout | null = null;
  private idleTimer: NodeJS.Timeout | null = null;
  private pingSeq = 0;
  private pingWaiters = new Map<number, { resolve(ms: number): void; reject(e: Error): void; start: number; timer: NodeJS.Timeout }>();
  private closeError: RemoteError | null = null;
  private readonly credit: number;
  private readonly cap: number;
  private readonly chunk: number;
  private readonly budget: number;
  private collected = 0;
  private readonly reserve = (n: number): boolean => {
    if (this.collected + n > this.budget) return false;
    this.collected += n;
    return true;
  };
  private readonly release = (n: number): void => {
    this.collected = Math.max(0, this.collected - n);
  };
  private readonly onData = (b: Buffer) => this.receive(b);
  private readonly onEnd = () => this.close(disconnected());
  private readonly onInputError = (e: Error) => this.close(disconnected(`input failed: ${e.message}`));
  private readonly onOutputError = (e: Error) => this.close(disconnected(`output failed: ${e.message}`));
  private readonly onDrain = () => {
    this.outputBlocked = false;
    this.wakeAll();
  };

  constructor(private o: PeerOptions) {
    this.nextId = o.side === 'client' ? 1 : 2;
    this.credit = o.initialCredit ?? INITIAL_CREDIT;
    this.cap = o.inflightCap ?? INFLIGHT_CAP;
    this.chunk = Math.min(o.chunkSize ?? CHUNK_SIZE, this.credit);
    this.budget = o.collectBudget ?? COLLECT_BUDGET;
    o.input.on('data', this.onData);
    o.input.on('end', this.onEnd);
    o.input.on('close', this.onEnd);
    o.input.on('error', this.onInputError);
    o.output.on('error', this.onOutputError);
    o.output.on('drain', this.onDrain);
    if (o.side === 'server') this.touchIdle();
    if (o.initialData?.length) queueMicrotask(() => this.receive(o.initialData!));
  }

  get closed(): boolean {
    return this.closeError !== null;
  }

  /** Counters for tests and diagnostics. */
  stats(): { inflight: number; inBuffered: number; outStreams: number; inStreams: number; pending: number; writableLength: number; collecting: number } {
    return {
      collecting: this.collected,
      inflight: this.inflight,
      inBuffered: this.inBuffered,
      outStreams: this.outStreams.size,
      inStreams: this.inStreams.size,
      pending: this.pending.size + this.collectingById.size,
      writableLength: this.o.output.writableLength ?? 0,
    };
  }

  // ---- client API ----------------------------------------------------------------------------

  /** Client side: sends the hello and resolves with the server's. Nothing else may be sent first. */
  hello(h: unknown, timeoutMs = this.o.deadAfterMs || DEAD_AFTER_MS): Promise<unknown> {
    if (this.closeError) return Promise.reject(this.closeError);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const e = new RemoteError(ErrorCode.ETIMEDOUT, 'the server did not answer the hello');
        reject(e);
        this.close(e);
      }, timeoutMs);
      timer.unref?.();
      this.helloWait = {
        resolve: (v) => {
          clearTimeout(timer);
          this.ready = true;
          this.startPings();
          resolve(v);
        },
        reject: (e) => {
          clearTimeout(timer);
          reject(e);
        },
      };
      this.send(FrameType.Ping, 0, { hello: h });
    });
  }

  request(method: string, args?: unknown, opts: RequestOptions = {}): Promise<Response> {
    if (this.closeError) return Promise.reject(disconnected(this.closeError.message));
    if (!this.ready) return Promise.reject(new RemoteError(ErrorCode.EPROTO, 'handshake not complete'));
    if (opts.signal?.aborted) return Promise.reject(new RemoteError(ErrorCode.ECANCELED, `${method} canceled`));
    const id = this.allocId();
    return new Promise<Response>((resolve, reject) => {
      let timer: NodeJS.Timeout | null = null;
      const onAbort = () => abandon(new RemoteError(ErrorCode.ECANCELED, `${method} canceled`));
      const cleanup = () => {
        if (timer) clearTimeout(timer);
        opts.signal?.removeEventListener('abort', onAbort);
      };
      const abandon = (e: RemoteError) => {
        const p = this.pending.get(id);
        const c = this.collectingById.get(id);
        if (p) {
          this.pending.delete(id);
          p.cleanup();
        }
        if (c) {
          this.collectingById.delete(id);
          this.release(c.held);
          c.held = 0;
          c.p.cleanup();
        }
        this.cancelOut(id);
        this.markAbandoned(id, c ? 'stream' : 'await');
        const s = this.inStreams.get(id);
        if (s) s.cancel();
        else if (!this.closed) this.send(FrameType.Cancel, id);
        reject(e);
      };
      this.pending.set(id, { resolve, reject, wantStream: opts.stream === true, maxBytes: opts.maxBytes ?? DEFAULT_RESPONSE_LIMIT, streamIdleMs: opts.streamIdleMs, cleanup });
      opts.signal?.addEventListener('abort', onAbort, { once: true });
      const timeoutMs = opts.timeoutMs ?? (opts.stream ? 0 : (this.o.requestTimeoutMs ?? REQUEST_TIMEOUT_MS));
      if (timeoutMs > 0) {
        timer = setTimeout(() => abandon(new RemoteError(ErrorCode.ETIMEDOUT, `${method} timed out after ${timeoutMs} ms`)), timeoutMs);
        timer.unref?.();
      }
      try {
        const { header, payload } = packJson('a', args, opts.payload);
        header.m = method;
        if (payload && payload.length > INLINE_MAX) {
          header.s = payload.length;
          const st = this.openOut(id);
          this.send(FrameType.Request, id, header);
          void this.pump(id, st, fromBuffer(payload), opts.compress !== false);
        } else this.send(FrameType.Request, id, header, payload, opts.compress);
      } catch (e) {
        this.pending.delete(id);
        cleanup();
        reject(e instanceof RemoteError ? e : new RemoteError(errorCode(e), (e as Error).message));
      }
    });
  }

  /** Server side: an event to the client. */
  event(value: unknown, payload?: Uint8Array): void {
    if (this.closeError) return;
    const packed = packJson('v', value, payload);
    // Events cannot stream and a receiver refuses frames past MAX_FRAME, so an oversized one is the caller's to split.
    if ((packed.payload?.length ?? 0) > INLINE_MAX) throw new RemoteError('EFBIG', `event payload of ${packed.payload!.length} bytes exceeds the ${INLINE_MAX} byte limit`);
    this.send(FrameType.Event, 0, packed.header, packed.payload);
  }

  /** Client side: sends a ping now, so a dead link shows within the silence limit. */
  pingNow(): void {
    if (this.closeError || !this.ready || this.o.side !== 'client') return;
    this.send(FrameType.Ping, 0, { t: ++this.pingSeq });
  }

  /** Client side: milliseconds one ping and its pong took. Rejects on close or after `timeoutMs`. */
  ping(timeoutMs = 10_000): Promise<number> {
    if (this.closeError) return Promise.reject(disconnected(this.closeError.message));
    if (!this.ready || this.o.side !== 'client') return Promise.reject(new RemoteError(ErrorCode.EPROTO, 'handshake not complete'));
    return new Promise((resolve, reject) => {
      const seq = ++this.pingSeq;
      const timer = setTimeout(() => {
        this.pingWaiters.delete(seq);
        reject(new RemoteError(ErrorCode.ETIMEDOUT, `no pong within ${timeoutMs} ms`));
      }, timeoutMs);
      timer.unref?.();
      this.pingWaiters.set(seq, { resolve, reject, start: performance.now(), timer });
      this.send(FrameType.Ping, 0, { t: seq });
    });
  }

  close(err: RemoteError = disconnected('closed locally')): void {
    if (this.closeError) return;
    this.closeError = err;
    for (const w of this.pingWaiters.values()) {
      clearTimeout(w.timer);
      w.reject(disconnected(err.message));
    }
    this.pingWaiters.clear();
    for (const t of [this.pingTimer, this.silenceTimer, this.idleTimer]) if (t) clearTimeout(t);
    if (this.pingTimer) clearInterval(this.pingTimer);
    this.o.input.off('data', this.onData);
    this.o.input.off('end', this.onEnd);
    this.o.input.off('close', this.onEnd);
    this.helloWait?.reject(err);
    this.helloWait = null;
    const pending = [...this.pending.values()];
    this.pending.clear();
    for (const p of pending) {
      p.cleanup();
      p.reject(err.code === ErrorCode.EDISCONNECTED ? err : new RemoteError(ErrorCode.EDISCONNECTED, err.message));
    }
    for (const c of this.collectingById.values()) {
      c.p.cleanup();
      c.p.reject(err.code === ErrorCode.EDISCONNECTED ? err : new RemoteError(ErrorCode.EDISCONNECTED, err.message));
      this.release(c.held);
      c.held = 0;
    }
    this.collectingById.clear();
    this.abandoned.clear();
    for (const s of this.inStreams.values()) s.abort(new RemoteError(ErrorCode.EDISCONNECTED, err.message));
    this.inStreams.clear();
    for (const s of this.outStreams.values()) s.canceled = true;
    this.outStreams.clear();
    for (const r of this.served.values()) r.ac.abort();
    this.served.clear();
    this.wakeAll();
    try {
      this.o.output.end();
    } catch {
      // Already destroyed.
    }
    this.o.onClose?.(err);
  }

  // ---- used by IncomingStream ----------------------------------------------------------------

  /** @internal */
  grant(id: number, n: number): void {
    if (!this.closeError) this.send(FrameType.Credit, id, { n });
  }

  /** @internal */
  consumed(n: number): void {
    this.inBuffered = Math.max(0, this.inBuffered - n);
  }

  /** @internal */
  dropIncoming(s: IncomingStream): void {
    if (this.inStreams.get(s.id) === s) this.inStreams.delete(s.id);
  }

  /** @internal */
  cancelIncoming(s: IncomingStream): void {
    this.dropIncoming(s);
    if (this.closeError) return;
    // The sender's last frames for the stream may already be on the wire.
    if (this.o.side === 'client') this.markAbandoned(s.id, 'stream');
    // A client refuses cancel frames from the server, so a server stops an upload with an error.
    if (this.o.side === 'client') this.send(FrameType.Cancel, s.id);
    // While the request is served, its own response or error tells the client to stop sending.
    else if (!this.served.has(s.id)) this.sendError(s.id, new RemoteError(ErrorCode.ECANCELED, 'upload refused'));
  }

  // ---- internals -----------------------------------------------------------------------------

  private markAbandoned(id: number, state: 'await' | 'stream'): void {
    this.abandoned.set(id, state);
    if (this.abandoned.size > ABANDONED_MAX) this.abandoned.delete(this.abandoned.keys().next().value!);
  }

  private markEnded(id: number): void {
    this.endedIds.add(id);
    if (this.endedIds.size > ABANDONED_MAX) this.endedIds.delete(this.endedIds.values().next().value!);
  }

  private allocId(): number {
    const id = this.nextId;
    this.nextId = this.nextId + 2 > 0xffff_fffe ? (this.o.side === 'client' ? 1 : 2) : this.nextId + 2;
    return id;
  }

  private wakeAll(): void {
    const ws = [...this.waiters];
    this.waiters.clear();
    for (const w of ws) w();
  }

  /** Writes one frame. Control frames are never held back; data chunks wait for drain in `pump`. */
  private send(type: FrameType, id: number, header?: unknown, payload?: Uint8Array, compress?: boolean): void {
    if (this.closeError) return;
    const frame = encodeFrame(type, id, header, payload, { compress });
    try {
      if (!this.o.output.write(frame)) this.outputBlocked = true;
    } catch (e) {
      this.close(disconnected(`write failed: ${(e as Error).message}`));
    }
  }

  private sendError(id: number, e: unknown): void {
    const code = errorCode(e);
    const message = String((e as Error)?.message ?? e);
    const data = e instanceof RemoteError ? e.data : undefined;
    try {
      this.send(FrameType.Error, id, data === undefined ? { code, message } : { code, message, data });
    } catch {
      this.send(FrameType.Error, id, { code, message: message.slice(0, 4000) });
    }
  }

  private protocolError(message: string): void {
    const e = new RemoteError(ErrorCode.EPROTO, message);
    this.sendError(0, e);
    this.close(e);
  }

  private startPings(): void {
    if (this.o.side !== 'client') return;
    this.touchSilence();
    const every = this.o.pingIntervalMs ?? PING_INTERVAL_MS;
    if (every <= 0) return;
    this.pingTimer = setInterval(() => this.pingNow(), every);
    this.pingTimer.unref?.();
  }

  /** Any frame proves the server alive, so a server busy streaming is not taken for dead. */
  private touchSilence(): void {
    const ms = this.o.deadAfterMs ?? DEAD_AFTER_MS;
    if (ms <= 0 || this.closeError) return;
    if (this.silenceTimer) clearTimeout(this.silenceTimer);
    this.silenceTimer = setTimeout(() => this.close(new RemoteError(ErrorCode.ETIMEDOUT, `no frame from the server for ${ms} ms`)), ms);
    this.silenceTimer.unref?.();
  }

  private touchIdle(): void {
    const ms = this.o.idleTimeoutMs ?? IDLE_TIMEOUT_MS;
    if (ms <= 0 || this.closeError) return;
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => this.close(new RemoteError(ErrorCode.ETIMEDOUT, `no frame from the client for ${ms} ms`)), ms);
    this.idleTimer.unref?.();
  }

  private async waitFor(st: OutStream, n: number): Promise<void> {
    for (;;) {
      if (this.closeError) throw this.closeError;
      if (st.canceled) throw new RemoteError(ErrorCode.ECANCELED, 'stream canceled');
      if (st.credit >= n && this.inflight + n <= this.cap && !this.outputBlocked) return;
      await new Promise<void>((r) => this.waiters.add(r));
    }
  }

  /** Sends `source` as stream `id` under per-stream credit, the connection cap and output drain. */
  /** Registered before the header that announces it goes out, so an immediate cancel finds it. */
  private openOut(id: number): OutStream {
    const st: OutStream = { credit: this.credit, outstanding: 0, canceled: false, done: false };
    this.outStreams.set(id, st);
    return st;
  }

  private async pump(id: number, st: OutStream, source: AsyncIterable<Uint8Array>, compress: boolean): Promise<void> {
    try {
      for await (const piece of source) {
        for (const c of slices(piece, this.chunk)) {
          if (!c.length) continue;
          await this.waitFor(st, c.length);
          st.credit -= c.length;
          st.outstanding += c.length;
          this.inflight += c.length;
          this.send(FrameType.Chunk, id, undefined, c, compress);
        }
      }
      if (!st.canceled) {
        await this.waitFor(st, 0);
        this.send(FrameType.Chunk, id);
      }
    } catch (e) {
      if (!st.canceled && !this.closeError) {
        this.sendError(id, e);
        this.releaseOut(id, st);
      }
    } finally {
      st.done = true;
      if (st.outstanding === 0 && this.outStreams.get(id) === st) this.outStreams.delete(id);
    }
  }

  private releaseOut(id: number, st: OutStream): void {
    this.inflight = Math.max(0, this.inflight - st.outstanding);
    st.outstanding = 0;
    if (this.outStreams.get(id) === st) this.outStreams.delete(id);
    this.wakeAll();
  }

  private cancelOut(id: number): void {
    const st = this.outStreams.get(id);
    if (!st) return;
    st.canceled = true;
    this.releaseOut(id, st);
  }

  private receive(data: Buffer): void {
    if (this.closeError) return;
    let frames: Frame[];
    try {
      frames = this.decoder.push(data);
    } catch (e) {
      this.protocolError((e as Error).message);
      return;
    }
    for (const f of frames) {
      if (this.closeError) return;
      if (this.o.side === 'server') this.touchIdle();
      else if (this.ready) this.touchSilence();
      try {
        this.dispatch(f);
      } catch (e) {
        this.protocolError(`bad ${f.type} frame: ${(e as Error).message}`);
      }
    }
  }

  private dispatch(f: Frame): void {
    const h = (f.header ?? {}) as Record<string, unknown>;
    if (!this.ready) return this.beforeHello(f, h);
    // The server is untrusted: it may only answer, stream, credit, pong and send events.
    if (this.o.side === 'client' && (f.type === FrameType.Request || f.type === FrameType.Cancel || f.type === FrameType.Ping)) {
      return this.protocolError(`the server may not send frame type ${f.type}`);
    }
    switch (f.type) {
      case FrameType.Ping:
        return this.send(FrameType.Pong, 0, { t: h.t });
      case FrameType.Pong: {
        const w = typeof h.t === 'number' ? this.pingWaiters.get(h.t) : undefined;
        if (w) {
          this.pingWaiters.delete(h.t as number);
          clearTimeout(w.timer);
          w.resolve(performance.now() - w.start);
        }
        return;
      }
      case FrameType.Request:
        return this.onRequestFrame(f, h);
      case FrameType.Response:
        return this.onResponseFrame(f, h);
      case FrameType.Error:
        return this.onErrorFrame(f, h);
      case FrameType.Event:
        return this.onEventFrame(f, h);
      case FrameType.Chunk:
        return this.onChunk(f);
      case FrameType.Cancel:
        return this.onCancel(f.id);
      case FrameType.Credit:
        return this.onCredit(f.id, h);
    }
  }

  private beforeHello(f: Frame, h: Record<string, unknown>): void {
    if (this.o.side === 'client') {
      const w = this.helloWait;
      if (f.type === FrameType.Ping && h.hello && w) {
        this.helloWait = null;
        return w.resolve(h.hello);
      }
      if (f.type === FrameType.Error && w) {
        this.helloWait = null;
        const e = new RemoteError(String(h.code ?? ErrorCode.EPROTO), String(h.message ?? 'hello refused'), h.data);
        w.reject(e);
        return this.close(e);
      }
      return this.protocolError('frame before the hello reply');
    }
    if (f.type !== FrameType.Ping || !h.hello) return this.protocolError('the first frame must be the hello');
    this.ready = true;
    void Promise.resolve()
      .then(() => this.o.onHello?.(h.hello) ?? {})
      .then(
        (reply) => this.send(FrameType.Ping, 0, { hello: reply }),
        (e) => {
          this.sendError(0, e);
          this.close(e instanceof RemoteError ? e : new RemoteError(errorCode(e), String((e as Error)?.message ?? e)));
        },
      );
  }

  private onRequestFrame(f: Frame, h: Record<string, unknown>): void {
    const method = h.m;
    if (typeof method !== 'string' || f.id === 0 || this.served.has(f.id)) return this.protocolError('bad request frame');
    const entry: Served = { ac: new AbortController(), done: false };
    this.served.set(f.id, entry);
    let body: Promise<Buffer>;
    let upload: IncomingStream | undefined;
    const streamed = typeof h.s === 'number' && !h.j && this.o.streamUploads?.(method) === true;
    const limit = streamed ? (this.o.uploadLimit ?? UPLOAD_LIMIT) : (this.o.requestBodyLimit ?? REQUEST_BODY_LIMIT);
    if (typeof h.s === 'number') {
      if (h.s > limit) {
        entry.done = true;
        this.served.delete(f.id);
        this.sendError(f.id, new RemoteError('EFBIG', `request body of ${h.s} bytes exceeds the ${limit} byte limit`));
        return;
      }
      upload = new IncomingStream(this, f.id, this.credit);
      this.inStreams.set(f.id, upload);
      body = streamed ? Promise.resolve(EMPTY) : upload.collect(limit);
    } else body = Promise.resolve(f.payload);
    void (async () => {
      try {
        const buf = await body;
        const args = h.j ? parseJson(buf) : h.a;
        const payload = h.j ? EMPTY : buf;
        if (!this.o.onRequest) throw new RemoteError(ErrorCode.ENOSYS, 'this side takes no requests');
        const req: IncomingRequest = { id: f.id, method, args, payload, signal: entry.ac.signal };
        if (streamed && upload) {
          req.body = upload.limited(h.s as number);
          req.bodySize = h.s as number;
        }
        let reply: Reply;
        try {
          reply = await this.o.onRequest(req);
        } finally {
          // A handler that stopped early leaves upload chunks in flight; they are dropped on arrival.
          if (upload && !upload.finished) upload.discard();
        }
        if (entry.done || this.closeError) {
          void reply.stream?.[Symbol.asyncIterator]().return?.();
          return;
        }
        entry.done = true;
        const compress = reply.compress !== false;
        if (reply.stream) {
          const packed = packJson('v', reply.value, undefined);
          const st = this.openOut(f.id);
          this.send(FrameType.Response, f.id, { ...packed.header, s: -1 });
          await this.pump(f.id, st, reply.stream, compress);
          return;
        }
        const packed = packJson('v', reply.value, reply.payload);
        if (packed.payload && packed.payload.length > INLINE_MAX) {
          const st = this.openOut(f.id);
          this.send(FrameType.Response, f.id, { ...packed.header, s: packed.payload.length });
          await this.pump(f.id, st, fromBuffer(packed.payload), compress);
        } else this.send(FrameType.Response, f.id, packed.header, packed.payload, compress);
      } catch (e) {
        if (!entry.done && !this.closeError) {
          entry.done = true;
          this.sendError(f.id, e);
        }
      } finally {
        if (this.served.get(f.id) === entry) this.served.delete(f.id);
      }
    })();
  }

  private onResponseFrame(f: Frame, h: Record<string, unknown>): void {
    const p = this.pending.get(f.id);
    if (!p) {
      // The server is untrusted: a response is welcome once per request this side still awaits, or once for one it gave up on.
      const gone = this.abandoned.get(f.id);
      if (gone === 'await') {
        if (typeof h.s === 'number') this.abandoned.set(f.id, 'stream');
        else this.abandoned.delete(f.id);
        return;
      }
      return this.protocolError(`response for request ${f.id}, which is not awaiting one`);
    }
    this.pending.delete(f.id);
    if (typeof h.s !== 'number') {
      p.cleanup();
      try {
        if (f.payload.length > p.maxBytes) throw new RemoteError('EFBIG', `response exceeds the ${p.maxBytes} byte limit of this call`);
        p.resolve(h.j ? { value: parseJson(f.payload), payload: EMPTY } : { value: h.v, payload: f.payload });
      } catch (e) {
        p.reject(e as Error);
      }
      return;
    }
    const s = new IncomingStream(this, f.id, this.credit, p.streamIdleMs ?? this.o.streamIdleMs ?? STREAM_IDLE_MS);
    this.inStreams.set(f.id, s);
    if (p.wantStream && !h.j) {
      p.cleanup();
      p.resolve({ value: h.v, payload: EMPTY, stream: s });
      return;
    }
    // The server is untrusted, so its announced size only decides early; the limit is enforced per chunk.
    if (h.s > p.maxBytes) {
      p.cleanup();
      s.cancel();
      p.reject(new RemoteError('EFBIG', `response of ${h.s} bytes exceeds the ${p.maxBytes} byte limit of this call`));
      return;
    }
    // Still abortable while collecting: the request's abort handler cancels the stream.
    const entry: Collecting = { p, held: 0 };
    this.collectingById.set(f.id, entry);
    const reserve = (n: number) => {
      if (!this.reserve(n)) return false;
      entry.held += n;
      return true;
    };
    const release = () => {
      this.release(entry.held);
      entry.held = 0;
    };
    const finish = () => {
      if (this.collectingById.get(f.id) !== entry) return false;
      this.collectingById.delete(f.id);
      p.cleanup();
      return true;
    };
    s.collect(p.maxBytes, reserve, release).then(
      (buf) => {
        if (!finish()) return;
        try {
          p.resolve(h.j ? { value: parseJson(buf), payload: EMPTY } : { value: h.v, payload: buf });
        } catch (e) {
          p.reject(e as Error);
        }
      },
      (e) => {
        if (finish()) p.reject(e);
      },
    );
  }

  private onErrorFrame(f: Frame, h: Record<string, unknown>): void {
    const e = new RemoteError(String(h.code ?? ErrorCode.EIO), String(h.message ?? 'remote error'), h.data);
    if (f.id === 0) return this.close(e);
    const p = this.pending.get(f.id);
    const c = this.collectingById.get(f.id);
    const s = this.inStreams.get(f.id);
    const gone = this.abandoned.has(f.id);
    if (!p && !c && !s && !gone && !this.outStreams.has(f.id) && !this.served.has(f.id)) {
      return this.protocolError(`error for request ${f.id}, which is not awaiting one`);
    }
    this.abandoned.delete(f.id);
    // A failed request also stops any upload still going to it.
    this.cancelOut(f.id);
    if (p) {
      this.pending.delete(f.id);
      p.cleanup();
      p.reject(e);
    }
    if (c) {
      // The collect's own rejection finds the entry gone and stays quiet; settle it here.
      this.collectingById.delete(f.id);
      c.p.cleanup();
      this.release(c.held);
      c.held = 0;
      c.p.reject(e);
    }
    if (s) {
      this.inStreams.delete(f.id);
      s.abort(e);
    }
  }

  private onEventFrame(f: Frame, h: Record<string, unknown>): void {
    const value = h.j ? parseJson(f.payload) : h.v;
    try {
      this.o.onEvent?.(value, h.j ? EMPTY : f.payload);
    } catch {
      // A listener's bug must not drop the connection.
    }
  }

  private onChunk(f: Frame): void {
    const s = this.inStreams.get(f.id);
    if (!s) {
      // Chunks for a stream this side already canceled are still in flight; drop them.
      if (this.endedIds.has(f.id)) return this.protocolError(`stream ${f.id} sent a chunk after its end`);
      if (!f.payload.length) {
        this.abandoned.delete(f.id);
        this.markEnded(f.id);
      }
      return;
    }
    if (s.sawEnd) return this.protocolError(`stream ${f.id} sent a chunk after its end`);
    if (!f.payload.length) {
      this.markEnded(f.id);
      return s.end();
    }
    if (!s.push(f.payload)) return this.protocolError(`stream ${f.id} exceeded its credit`);
    this.inBuffered += f.payload.length;
    if (this.inBuffered > this.cap) this.protocolError(`peer exceeded the ${this.cap} byte in-flight cap`);
  }

  private onCancel(id: number): void {
    this.cancelOut(id);
    const r = this.served.get(id);
    if (r) {
      r.ac.abort();
      if (!r.done) {
        r.done = true;
        this.sendError(id, new RemoteError(ErrorCode.ECANCELED, 'request canceled'));
      }
    }
    const s = this.inStreams.get(id);
    if (s) {
      this.inStreams.delete(id);
      s.abort(new RemoteError(ErrorCode.ECANCELED, 'canceled by the sender'));
    }
  }

  private onCredit(id: number, h: Record<string, unknown>): void {
    const n = h.n;
    if (typeof n !== 'number' || !Number.isInteger(n) || n <= 0) throw new Error('bad credit');
    const st = this.outStreams.get(id);
    if (!st) return;
    st.credit += n;
    const back = Math.min(n, st.outstanding);
    st.outstanding -= back;
    this.inflight -= back;
    if (st.done && st.outstanding === 0) this.outStreams.delete(id);
    this.wakeAll();
  }
}
