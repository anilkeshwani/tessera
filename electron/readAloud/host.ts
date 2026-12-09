import type { SynthEvent, VoiceInfo, WordTiming } from '../../src/features/readAloud/engines/types';
import { floatsToBytes, isHeader, PROTOCOL_VERSION, type Frame } from './protocol';

export interface SynthHandle {
  events: AsyncIterable<SynthEvent>;
  cancel(): void;
}

export interface HostOptions {
  startTimeoutMs?: number;
  /** A model load or recognition check that takes longer is treated as a hung helper and killed. */
  loadTimeoutMs?: number;
  checkTimeoutMs?: number;
  log?: (line: string) => void;
  /** Receives the `loaded` and `done` headers, which may carry timing and memory figures. */
  info?: (header: Record<string, unknown>) => void;
}

interface Ready {
  sampleRate: number;
  voices: VoiceInfo[];
}

interface Transport {
  send(header: Frame['header'], payload?: Uint8Array): void;
  kill(): void;
}

export interface TransportEvents {
  message(header: unknown, samples?: Float32Array): void;
  exit(error: Error): void;
  broken(error: Error): void;
}

/** Cold loads of the largest lab models take well under a minute; three minutes means a hung helper. */
const LOAD_TIMEOUT_MS = 180_000;
/** Whisper transcribes one chunk in a few seconds. */
const CHECK_TIMEOUT_MS = 60_000;

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((ok, fail) => {
    resolve = ok;
    reject = fail;
  });
  return { promise, resolve, reject };
}

interface Session {
  ready: ReturnType<typeof deferred<Ready>>;
  exited: ReturnType<typeof deferred<void>>;
  timer?: ReturnType<typeof setTimeout>;
  transport?: Transport;
  started: boolean;
  loadTail: Promise<void>;
  load?: ReturnType<typeof deferred<void>>;
  requests: Map<string, Synthesis>;
  checks: Map<string, ReturnType<typeof deferred<{ text: string; seconds: number }>>>;
}

class Synthesis {
  private queue: SynthEvent[] = [];
  private wake?: () => void;
  private ended = false;
  private error?: Error;

  push(event: SynthEvent): void {
    if (this.ended) return;
    this.queue.push(event);
    this.wake?.();
  }

  cancel(): boolean {
    const pending = !this.ended;
    this.finish(undefined, true);
    return pending;
  }

  finish(error?: Error, discard = false): void {
    if (this.ended && !discard) return;
    this.ended = true;
    this.error = error;
    if (discard || error) this.queue = [];
    this.wake?.();
  }

  async *events(cancel: () => void): AsyncIterable<SynthEvent> {
    try {
      while (true) {
        if (this.error) throw this.error;
        const event = this.queue.shift();
        if (event) yield event;
        else if (this.ended) return;
        else await new Promise<void>((resolve) => { this.wake = resolve; });
      }
    } finally {
      this.wake = undefined;
      cancel();
    }
  }
}

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function voiceInfo(value: unknown): value is VoiceInfo {
  return record(value) && typeof value.id === 'string' && typeof value.name === 'string'
    && typeof value.lang === 'string' && (value.description === undefined || typeof value.description === 'string');
}

function wordTiming(value: unknown): value is WordTiming {
  return record(value) && typeof value.from === 'number' && typeof value.to === 'number'
    && typeof value.start === 'number' && typeof value.end === 'number';
}

/** Rates outside this range are a broken or hostile helper; they would stall or flood resampling. */
function sampleRate(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 3000 && value <= 768_000;
}

const words = (text: string) => text.toLowerCase().match(/[\p{L}\p{N}']+/gu) ?? [];

/**
 * True when `line` quotes three words in a row from `text`, or all of a text of one or two words.
 * A short text of fewer than 4 letters matches too much log output to be worth hiding.
 */
export function quotesText(line: string, text: string): boolean {
  const said = words(text);
  const heard = ` ${words(line).join(' ')} `;
  if (said.length > 0 && said.length < 3) return said.join('').length >= 4 && heard.includes(` ${said.join(' ')} `);
  for (let i = 0; i + 3 <= said.length; i++) {
    if (heard.includes(` ${said.slice(i, i + 3).join(' ')} `)) return true;
  }
  return false;
}

const WITHHELD = 'helper output withheld because it quoted the text being read';
/** How many recent texts a helper line is checked against; output can lag the request a little. */
const RECENT_TEXTS = 12;
const MAX_MESSAGE = 300;

function asError(value: unknown): Error {
  return value instanceof Error ? value : new Error(String(value));
}

export abstract class ReadAloudHost {
  private session?: Session;
  private stopping?: Promise<void>;
  /** Texts recently sent for synthesis, so helper output that quotes them never reaches logs or notices. */
  private recent: string[] = [];

  constructor(private readonly opts: HostOptions, private readonly engineId?: string) {}

  protected abstract connect(events: TransportEvents): Transport;

  get running(): boolean {
    return this.session?.started === true;
  }

  start(): Promise<Ready> {
    if (this.stopping) return this.stopping.then(() => this.start());
    if (this.session) return this.session.ready.promise;
    const session: Session = {
      ready: deferred<Ready>(), exited: deferred<void>(), started: false,
      loadTail: Promise.resolve(), requests: new Map(), checks: new Map(),
    };
    this.session = session;
    session.timer = setTimeout(() => {
      this.fail(session, new Error('Timed out waiting for read aloud helper to become ready'), true);
    }, this.opts.startTimeoutMs ?? 20_000);

    try {
      const transport = this.connect({
        message: (header, samples) => {
          if (this.session !== session) return;
          try {
            this.receive(session, header, samples);
          } catch (err) {
            this.fail(session, asError(err), true);
          }
        },
        exit: (error) => {
          session.exited.resolve();
          this.fail(session, error, false);
        },
        broken: (error) => this.fail(session, error, true),
      });
      session.transport = transport;
      if (this.session !== session) transport.kill();
    } catch (err) {
      this.fail(session, asError(err), true);
    }
    return session.ready.promise;
  }

  async load(modelDir: string, voice?: string): Promise<void> {
    const session = this.session;
    if (!session || this.stopping) throw new Error('Read aloud helper is stopped');
    const loading = session.loadTail.then(async () => {
      await session.ready.promise;
      if (this.session !== session || this.stopping) throw new Error('Read aloud helper is stopped');
      const reply = deferred<void>();
      session.load = reply;
      const timer = setTimeout(() => {
        this.fail(session, new Error('Timed out loading the voice model'), true);
      }, this.opts.loadTimeoutMs ?? LOAD_TIMEOUT_MS);
      this.send(session, { t: 'load', modelDir, voice });
      try {
        await reply.promise;
      } finally {
        clearTimeout(timer);
      }
    });
    session.loadTail = loading.catch(() => {});
    return loading;
  }

  synthesize(id: string, text: string, voice: string, context?: { before?: string; after?: string }, attempt = 0): SynthHandle {
    const session = this.session;
    if (!session?.started || this.stopping) throw new Error('Read aloud helper is stopped');
    if (session.requests.has(id)) throw new Error(`Synthesis is already active for id ${id}`);
    const request = new Synthesis();
    session.requests.set(id, request);
    this.recent.push(...[text, context?.before, context?.after].filter((t): t is string => !!t));
    this.recent.splice(0, Math.max(0, this.recent.length - RECENT_TEXTS));
    const cancel = () => {
      if (request.cancel() && session.requests.get(id) === request) {
        this.send(session, { t: 'cancel', id });
      }
    };
    this.send(session, attempt > 0 ? { t: 'synth', id, text, voice, context, attempt } : { t: 'synth', id, text, voice, context });
    return { events: request.events(cancel), cancel };
  }

  /** Transcribes one chunk on a recognition helper (see `check` in protocol.ts). */
  check(id: string, samples: Float32Array, sampleRate: number): Promise<{ text: string; seconds: number }> {
    const session = this.session;
    if (!session?.started || this.stopping) return Promise.reject(new Error('Read aloud helper is stopped'));
    if (session.checks.has(id) || session.requests.has(id)) return Promise.reject(new Error(`A request is already active for id ${id}`));
    const reply = deferred<{ text: string; seconds: number }>();
    session.checks.set(id, reply);
    const timer = setTimeout(() => {
      this.fail(session, new Error('Timed out waiting for the recognition check'), true);
    }, this.opts.checkTimeoutMs ?? CHECK_TIMEOUT_MS);
    this.send(session, { t: 'check', id, sampleRate }, floatsToBytes(samples));
    return reply.promise.finally(() => clearTimeout(timer));
  }

  stop(): Promise<void> {
    if (this.stopping) return this.stopping;
    const session = this.session;
    if (!session) return Promise.resolve();
    this.stopping = Promise.resolve().then(async () => {
      clearTimeout(session.timer);
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const timeout = new Promise<void>((resolve) => {
          timer = setTimeout(() => {
            this.fail(session, new Error('Read aloud helper stopped'), true);
            resolve();
          }, 2000);
        });
        this.send(session, { t: 'shutdown' });
        await Promise.race([session.exited.promise, timeout]);
      } finally {
        clearTimeout(timer);
        this.stopping = undefined;
      }
    });
    return this.stopping;
  }

  /** Helper text bound for a log or the player: capped, and withheld when it quotes the note. */
  protected redact(line: string): string {
    const capped = line.length > MAX_MESSAGE ? `${line.slice(0, MAX_MESSAGE - 3)}...` : line;
    if (!this.recent.some((t) => quotesText(line, t))) return capped;
    // Keep an exception's type name, which says what failed without saying what was read.
    const type = /^([A-Z]\w*(?:Error|Exception|Warning)):/.exec(line)?.[1];
    return type ? `${type}: ${WITHHELD}` : `(${WITHHELD})`;
  }

  private send(session: Session, header: Frame['header'], payload?: Uint8Array): void {
    try {
      session.transport?.send(header, payload);
    } catch (err) {
      this.fail(session, asError(err), true);
    }
  }

  private fail(session: Session, error: Error, kill: boolean): void {
    if (this.session !== session) return;
    this.session = undefined;
    clearTimeout(session.timer);
    session.ready.reject(error);
    session.load?.reject(error);
    for (const request of session.requests.values()) request.finish(error);
    session.requests.clear();
    for (const check of session.checks.values()) check.reject(error);
    session.checks.clear();
    if (kill) session.transport?.kill();
  }

  private receive(session: Session, value: unknown, samples?: Float32Array): void {
    if (!isHeader(value)) throw new Error('Invalid read aloud message');
    const { t, id } = value;
    if (t === 'log') {
      if (typeof value.message !== 'string') throw new Error('Invalid read aloud log message');
      this.opts.log?.(this.redact(value.message));
      return;
    }
    if (t === 'ready') {
      if (session.started) throw new Error('Read aloud helper sent ready twice');
      if (value.protocol !== PROTOCOL_VERSION) throw new Error('Incompatible read aloud helper protocol version');
      if (typeof value.engine !== 'string' || (this.engineId !== undefined && value.engine !== this.engineId)) {
        throw new Error('Unexpected read aloud helper engine');
      }
      if (!sampleRate(value.sampleRate) || !Array.isArray(value.voices) || !value.voices.every(voiceInfo)) {
        throw new Error('Invalid read aloud ready message');
      }
      clearTimeout(session.timer);
      session.started = true;
      session.ready.resolve({ sampleRate: value.sampleRate, voices: value.voices });
      return;
    }
    if (t === 'error') {
      if (typeof value.message !== 'string' || (id !== undefined && typeof id !== 'string')) {
        throw new Error('Invalid read aloud error message');
      }
      const error = new Error(this.redact(value.message));
      if (typeof id === 'string') {
        session.requests.get(id)?.finish(error);
        session.requests.delete(id);
        session.checks.get(id)?.reject(error);
        session.checks.delete(id);
      } else if (session.load) {
        session.load.reject(error);
        session.load = undefined;
      } else {
        this.fail(session, error, true);
      }
      return;
    }
    if (!session.started) throw new Error('Read aloud helper sent a message before ready');
    if (t === 'loaded') {
      if (!session.load) throw new Error('Unexpected read aloud loaded message');
      this.opts.info?.(value);
      session.load.resolve();
      session.load = undefined;
      return;
    }
    if (typeof id !== 'string') throw new Error('Read aloud message requires a synthesis id');
    if (t === 'checked') {
      if (typeof value.text !== 'string' || typeof value.seconds !== 'number') throw new Error('Invalid read aloud checked message');
      session.checks.get(id)?.resolve({ text: value.text, seconds: value.seconds });
      session.checks.delete(id);
      return;
    }
    const request = session.requests.get(id);
    switch (t) {
      case 'audio':
        if (!(samples instanceof Float32Array) || !sampleRate(value.sampleRate)
            || typeof value.seq !== 'number' || !Number.isSafeInteger(value.seq) || value.seq < 0) {
          throw new Error('Invalid read aloud audio message');
        }
        request?.push({ type: 'audio', samples, sampleRate: value.sampleRate });
        break;
      case 'words':
        if (!Array.isArray(value.words) || !value.words.every(wordTiming)) throw new Error('Invalid read aloud words message');
        request?.push({ type: 'words', words: value.words });
        break;
      case 'done':
        this.opts.info?.(value);
        request?.finish();
        session.requests.delete(id);
        break;
      case 'cancelled':
        // Terminal for a cancelled id; nothing more arrives for it.
        request?.finish();
        session.requests.delete(id);
        break;
      default:
        throw new Error(`Unknown read aloud message type: ${t}`);
    }
  }
}
