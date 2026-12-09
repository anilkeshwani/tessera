import type { PcmEngine, SpeakerEngine, WordTiming } from '../engines/types';
import { makeChunks, type SpeechChunk } from '../text/chunks';
import type { SpokenUnit } from '../text/types';
import type { AudioOut, PlayHandle } from './audioOut';
import { timeStretch } from './stretch';

export type SessionStatus = 'loading' | 'playing' | 'paused';

export interface SessionEvents {
  /** The unit being spoken changed. */
  unit(index: number): void;
  status(status: SessionStatus): void;
  /** Reached the end of the range. */
  ended(): void;
  error(err: Error): void;
}

export interface SessionOptions {
  units: SpokenUnit[];
  /** Exclusive end of the range to read. */
  end: number;
  voice: string;
  rate: number;
  volume: number;
  /** The text an engine receives for a unit (normalized or not). */
  speechOf(unit: SpokenUnit): string;
  events: SessionEvents;
}

/** One reading of a range of units with one engine. The controller replaces the session on engine or note change. */
export interface Session {
  start(unit: number): void;
  pause(): void;
  resume(): void;
  stop(): void;
  seek(unit: number): void;
  setRate(rate: number): void;
  setVolume(volume: number): void;
  /**
   * Swaps in units prepared from edited text. `map` gives the new index of each old unit (or -1)
   * and `next` the unit to read after the current one.
   */
  retarget(units: SpokenUnit[], end: number, map: Int32Array, next: number): void;
  /** Measured speaking speed at 1x, in characters per second, or null before any audio. */
  charsPerSecond(): number | null;
}

/** Seconds of audio kept scheduled ahead of the output clock. */
const AHEAD = 1.2;
/** Chunks synthesized ahead of the one playing. */
const LOOKAHEAD = 2;
const TICK_MS = 50;
const CACHE_LIMIT = 48;

interface Rendered {
  samples: Float32Array;
  sampleRate: number;
  words: WordTiming[];
}

interface Piece {
  chunk: SpeechChunk;
  rendered: Rendered;
  /** Output time at which the piece starts, and its source sample offset. */
  start: number;
  srcOffset: number;
  rate: number;
  speechEnd: number;
  end: number;
  /** Output time each unit of the chunk starts. */
  unitStarts: number[];
  handle: PlayHandle;
}

interface Job {
  promise: Promise<Rendered>;
  ctrl: AbortController;
  done: boolean;
  value?: Rendered;
  error?: Error;
}

/** Source time (seconds) at which each unit of `chunk` starts in its rendered audio. */
export function unitSourceTimes(chunk: SpeechChunk, rendered: Rendered): number[] {
  const duration = rendered.samples.length / rendered.sampleRate;
  if (rendered.words.length) {
    return chunk.starts.map((s) => {
      const w = rendered.words.find((x) => x.to > s);
      return w ? Math.min(w.start, duration) : duration;
    });
  }
  const len = Math.max(1, chunk.text.length);
  return chunk.starts.map((s) => (s / len) * duration);
}

const PAUSE_SECONDS = (ms: number, rate: number) => ms / 1000 / rate;

export class PcmSession implements Session {
  private units: SpokenUnit[];
  private end: number;
  private rate: number;
  private chunks: SpeechChunk[] = [];
  private next = 0;
  private pieces: Piece[] = [];
  private jobs = new Map<string, Job>();
  private queue: string[] = [];
  private working = false;
  private timer: ReturnType<typeof setInterval> | null = null;
  private current = -1;
  private status: SessionStatus | null = null;
  private paused = false;
  private stopped = false;
  private ended = false;
  private measured = { chars: 0, seconds: 0 };

  constructor(private engine: PcmEngine, private out: AudioOut, private opts: SessionOptions) {
    this.units = opts.units;
    this.end = opts.end;
    this.rate = opts.rate;
    out.setVolume(opts.volume);
  }

  private key(text: string): string {
    return `${this.opts.voice}\u0000${text}`;
  }

  private emitStatus(s: SessionStatus): void {
    if (this.status === s) return;
    this.status = s;
    this.opts.events.status(s);
  }

  start(unit: number): void {
    this.stopped = false;
    this.paused = false;
    this.ended = false;
    this.rebuild(unit);
    this.emitStatus('loading');
    void this.out.resume().catch(() => {});
    this.timer ??= setInterval(() => this.tick(), TICK_MS);
    this.tick();
  }

  private rebuild(unit: number): void {
    this.clearPieces();
    this.chunks = makeChunks(this.units.slice(0, this.end), this.engine.info.chunking, this.opts.speechOf, unit);
    this.next = 0;
    this.current = -1;
    this.dropUnneededJobs();
  }

  private clearPieces(): void {
    for (const p of this.pieces) p.handle.stop();
    this.pieces = [];
  }

  /** Aborts synthesis for chunks outside the window that is about to play. */
  private dropUnneededJobs(): void {
    const wanted = new Set(this.chunks.slice(this.next, this.next + LOOKAHEAD + 1).map((c) => this.key(c.text)));
    for (const p of this.pieces) wanted.add(this.key(p.chunk.text));
    for (const [k, job] of this.jobs) {
      if (!job.done && !wanted.has(k)) {
        job.ctrl.abort();
        this.jobs.delete(k);
      }
    }
    this.queue = this.queue.filter((k) => wanted.has(k));
  }

  private request(chunk: SpeechChunk): Job {
    const k = this.key(chunk.text);
    let job = this.jobs.get(k);
    if (job) {
      // Refresh its place in the cache order.
      this.jobs.delete(k);
      this.jobs.set(k, job);
      return job;
    }
    const ctrl = new AbortController();
    let resolve!: (r: Rendered) => void;
    let reject!: (e: Error) => void;
    const promise = new Promise<Rendered>((a, b) => {
      resolve = a;
      reject = b;
    });
    promise.catch(() => {});
    job = { promise, ctrl, done: false };
    const j = job;
    (j as Job & { run: () => Promise<void> }).run = async () => {
      try {
        const r = await this.render(chunk.text, ctrl.signal);
        j.done = true;
        j.value = r;
        resolve(r);
      } catch (err) {
        j.done = true;
        j.error = err instanceof Error ? err : new Error(String(err));
        reject(j.error);
      }
    };
    this.jobs.set(k, job);
    this.queue.push(k);
    this.trimCache();
    void this.work();
    return job;
  }

  private trimCache(): void {
    if (this.jobs.size <= CACHE_LIMIT) return;
    for (const [k, job] of this.jobs) {
      if (this.jobs.size <= CACHE_LIMIT) break;
      if (job.done) this.jobs.delete(k);
    }
  }

  /** Runs one synthesis at a time, in the order the player needs them. */
  private async work(): Promise<void> {
    if (this.working) return;
    this.working = true;
    try {
      while (this.queue.length && !this.stopped) {
        const k = this.queue.shift()!;
        const job = this.jobs.get(k) as (Job & { run?: () => Promise<void> }) | undefined;
        if (!job || job.done || job.ctrl.signal.aborted) continue;
        await job.run!();
        this.tick();
      }
    } finally {
      this.working = false;
    }
  }

  private async render(text: string, signal: AbortSignal): Promise<Rendered> {
    const parts: Float32Array[] = [];
    let sampleRate = this.engine.info.sampleRate ?? 24000;
    const words: WordTiming[] = [];
    for await (const ev of this.engine.synthesize({ text, voice: this.opts.voice, signal })) {
      if (signal.aborted) break;
      if (ev.type === 'audio') {
        parts.push(ev.samples);
        sampleRate = ev.sampleRate;
      } else words.push(...ev.words);
    }
    if (signal.aborted) throw Object.assign(new Error('aborted'), { name: 'AbortError' });
    const total = parts.reduce((n, p) => n + p.length, 0);
    const samples = new Float32Array(total);
    let o = 0;
    for (const p of parts) {
      samples.set(p, o);
      o += p.length;
    }
    if (total) {
      this.measured.chars += text.length;
      this.measured.seconds += total / sampleRate;
    }
    return { samples, sampleRate, words };
  }

  private schedule(chunk: SpeechChunk, rendered: Rendered, at: number, srcOffset = 0): Piece {
    const { sampleRate } = rendered;
    const src = srcOffset > 0 ? rendered.samples.subarray(Math.min(srcOffset, rendered.samples.length)) : rendered.samples;
    const speech = timeStretch(src, sampleRate, this.rate);
    const pause = Math.round(PAUSE_SECONDS(chunk.pauseAfter, this.rate) * sampleRate);
    const buf = new Float32Array(speech.length + pause);
    buf.set(speech);
    const handle = this.out.play(buf, sampleRate, at);
    const offsetSec = srcOffset / sampleRate;
    const unitStarts = unitSourceTimes(chunk, rendered).map((t) => at + (t - offsetSec) / this.rate);
    const speechEnd = at + speech.length / sampleRate;
    return { chunk, rendered, start: at, srcOffset, rate: this.rate, speechEnd, end: speechEnd + pause / sampleRate, unitStarts, handle };
  }

  private tick(): void {
    if (this.stopped || this.paused || this.ended) return;
    const now = this.out.now();
    this.pieces = this.pieces.filter((p) => p.end > now - 0.5);
    let lastEnd = this.pieces.length ? this.pieces[this.pieces.length - 1].end : now;
    const audible = this.pieces.find((p) => p.end > now);
    const playingIdx = audible ? Math.max(0, this.chunks.indexOf(audible.chunk)) : this.next;
    // Synthesis runs at most LOOKAHEAD chunks ahead of the one being heard.
    const limit = playingIdx + LOOKAHEAD + 1;
    while (this.next < Math.min(limit, this.chunks.length) && lastEnd - now < AHEAD) {
      const chunk = this.chunks[this.next];
      const job = this.request(chunk);
      if (!job.done) break;
      if (job.error) {
        if (job.error.name === 'AbortError') {
          this.jobs.delete(this.key(chunk.text));
          continue;
        }
        this.fail(job.error);
        return;
      }
      const piece = this.schedule(chunk, job.value!, Math.max(lastEnd, now + 0.03));
      this.pieces.push(piece);
      lastEnd = piece.end;
      this.next++;
    }
    for (const c of this.chunks.slice(this.next, limit)) this.request(c);

    const playing = this.pieces.find((p) => p.start <= now && now < p.end);
    if (playing) {
      let u = playing.chunk.units[0];
      playing.unitStarts.forEach((t, i) => {
        if (t <= now + 0.01) u = playing.chunk.units[i];
      });
      if (u !== this.current) {
        this.current = u;
        this.opts.events.unit(u);
      }
      this.emitStatus('playing');
    } else if (this.next >= this.chunks.length && this.pieces.every((p) => p.end <= now)) {
      this.finish();
    } else if (!this.pieces.some((p) => p.end > now)) {
      this.emitStatus('loading');
    }
  }

  private finish(): void {
    this.ended = true;
    this.halt();
    this.opts.events.ended();
  }

  private fail(err: Error): void {
    this.halt();
    this.opts.events.error(err);
  }

  private halt(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.clearPieces();
  }

  pause(): void {
    if (this.stopped || this.paused) return;
    this.paused = true;
    void this.out.suspend().catch(() => {});
    this.emitStatus('paused');
  }

  resume(): void {
    if (this.stopped || !this.paused) return;
    this.paused = false;
    void this.out.resume().catch(() => {});
    this.status = null;
    this.tick();
  }

  stop(): void {
    this.stopped = true;
    this.halt();
    for (const job of this.jobs.values()) if (!job.done) job.ctrl.abort();
    this.jobs.clear();
    this.queue = [];
  }

  seek(unit: number): void {
    if (this.stopped) return;
    this.ended = false;
    this.rebuild(Math.max(0, Math.min(unit, this.end - 1)));
    this.status = null;
    if (this.paused) {
      // Show the new position at once; audio starts on resume.
      this.current = unit;
      this.opts.events.unit(unit);
      this.emitStatus('paused');
      return;
    }
    this.emitStatus('loading');
    this.tick();
  }

  setRate(rate: number): void {
    if (rate === this.rate) return;
    const now = this.out.now();
    const playing = this.pieces.find((p) => p.start <= now && now < p.speechEnd);
    this.rate = rate;
    if (!playing) {
      // Between chunks or in a pause: reschedule what is queued.
      const first = this.pieces.find((p) => p.end > now);
      if (first) {
        const idx = this.chunks.indexOf(first.chunk);
        this.clearPieces();
        this.next = idx >= 0 ? idx : this.next;
      }
      this.tick();
      return;
    }
    const sr = playing.rendered.sampleRate;
    const srcPos = playing.srcOffset + Math.round((now - playing.start) * playing.rate * sr);
    const idx = this.chunks.indexOf(playing.chunk);
    this.clearPieces();
    this.pieces.push(this.schedule(playing.chunk, playing.rendered, now + 0.02, srcPos));
    this.next = idx + 1;
    if (!this.paused) this.tick();
  }

  setVolume(volume: number): void {
    this.out.setVolume(volume);
  }

  retarget(units: SpokenUnit[], end: number, map: Int32Array, next: number): void {
    this.units = units;
    this.end = end;
    const now = this.out.now();
    const playing = this.pieces.find((p) => p.end > now);
    if (!playing) {
      const cur = this.current >= 0 && this.current < map.length ? map[this.current] : -1;
      this.rebuild(cur >= 0 ? cur : Math.min(next, Math.max(0, end - 1)));
      this.tick();
      return;
    }
    // The chunk playing now keeps its audio; its units take their new indices for the highlight.
    for (const p of this.pieces.slice(1)) p.handle.stop();
    this.pieces = [playing];
    playing.chunk = { ...playing.chunk, units: playing.chunk.units.map((u) => (u >= 0 && u < map.length ? map[u] : -1)) };
    const valid = playing.chunk.units.filter((u) => u >= 0);
    if (!valid.length) playing.chunk.units = [Math.max(0, next - 1)];
    else playing.chunk.units = playing.chunk.units.map((u) => (u >= 0 ? u : valid[0]));
    this.chunks = [playing.chunk, ...(next < end ? makeChunks(units.slice(0, end), this.engine.info.chunking, this.opts.speechOf, next) : [])];
    this.next = 1;
    this.current = -1;
    this.dropUnneededJobs();
  }

  charsPerSecond(): number | null {
    return this.measured.seconds > 0 ? this.measured.chars / this.measured.seconds : null;
  }
}

/**
 * Sessions for engines that play their own audio (the system voices). They speak one unit at a
 * time; pause and rate changes restart the sentence, because Web Speech cannot resume mid-word
 * reliably on every platform.
 */
export class SpeakerSession implements Session {
  private units: SpokenUnit[];
  private end: number;
  private rate: number;
  private volume: number;
  private i = 0;
  private gen = 0;
  private ctrl: AbortController | null = null;
  private paused = false;
  private stopped = false;
  private nextOverride: number | null = null;
  private measured = { chars: 0, seconds: 0 };

  constructor(private engine: SpeakerEngine, private opts: SessionOptions) {
    this.units = opts.units;
    this.end = opts.end;
    this.rate = opts.rate;
    this.volume = opts.volume;
  }

  start(unit: number): void {
    this.stopped = false;
    this.paused = false;
    this.i = unit;
    void this.loop();
  }

  private async loop(): Promise<void> {
    const gen = ++this.gen;
    this.ctrl?.abort();
    while (gen === this.gen && !this.stopped && !this.paused && this.i < this.end) {
      const unit = this.units[this.i];
      this.opts.events.unit(this.i);
      this.opts.events.status('playing');
      const ctrl = new AbortController();
      this.ctrl = ctrl;
      const text = this.opts.speechOf(unit);
      const t0 = performance.now();
      try {
        if (text.trim()) await this.engine.speak({ text, voice: this.opts.voice, rate: this.rate, volume: this.volume, signal: ctrl.signal });
      } catch (err) {
        if (gen !== this.gen || ctrl.signal.aborted) return;
        this.opts.events.error(err instanceof Error ? err : new Error(String(err)));
        return;
      }
      if (gen !== this.gen || ctrl.signal.aborted) return;
      this.measured.chars += text.length;
      this.measured.seconds += ((performance.now() - t0) / 1000) * this.rate;
      const pause = PAUSE_SECONDS(unit.pauseAfter, this.rate) * 1000;
      if (pause > 0) await new Promise((r) => setTimeout(r, pause));
      if (gen !== this.gen) return;
      this.i = this.nextOverride ?? this.i + 1;
      this.nextOverride = null;
    }
    if (gen === this.gen && !this.stopped && !this.paused && this.i >= this.end) this.opts.events.ended();
  }

  pause(): void {
    if (this.stopped || this.paused) return;
    this.paused = true;
    this.gen++;
    this.ctrl?.abort();
    this.opts.events.status('paused');
  }

  resume(): void {
    if (this.stopped || !this.paused) return;
    this.paused = false;
    void this.loop();
  }

  stop(): void {
    this.stopped = true;
    this.gen++;
    this.ctrl?.abort();
  }

  seek(unit: number): void {
    this.i = Math.max(0, Math.min(unit, this.end - 1));
    this.nextOverride = null;
    if (this.paused) {
      this.opts.events.unit(this.i);
      return;
    }
    void this.loop();
  }

  setRate(rate: number): void {
    if (rate === this.rate) return;
    this.rate = rate;
    if (!this.paused && !this.stopped) void this.loop();
  }

  setVolume(volume: number): void {
    this.volume = volume;
  }

  retarget(units: SpokenUnit[], end: number, map: Int32Array, next: number): void {
    const mapped = this.i < map.length ? map[this.i] : -1;
    this.units = units;
    this.end = end;
    if (mapped >= 0) {
      this.i = mapped;
      this.opts.events.unit(mapped);
    } else {
      // The sentence being spoken was edited: let it finish, then go on after it.
      this.nextOverride = next;
      this.i = Math.max(0, next - 1);
    }
  }

  charsPerSecond(): number | null {
    return this.measured.seconds > 0 ? this.measured.chars / this.measured.seconds : null;
  }
}
