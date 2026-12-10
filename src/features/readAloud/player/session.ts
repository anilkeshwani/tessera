import type { ChunkPolicy, PcmEngine, SpeakerEngine, WordTiming } from '../engines/types';
import { makeChunks, type SpeechChunk } from '../text/chunks';
import type { SpokenUnit } from '../text/types';
import type { AudioOut, PlayHandle } from './audioOut';
import { applyGain, frameLevels, LoudnessMatcher, NORMAL_CPS } from './polish';
import { gapSeconds, insertedGapSeconds, renderChunk, type ChunkCheck, type GuardOutcome } from './renderChunk';
import { timeStretch } from './stretch';

/** The error text the main process sends when a helper process died; the session restarts the engine. */
export const ENGINE_STOPPED = 'Voice engine stopped; restarting';
/** Shown for a few seconds after a sentence the engine could not finish in time was skipped. */
export const SKIPPED_NOTICE = 'Skipped a sentence';
const SKIPPED_NOTICE_MS = 4000;
const MAX_RESTARTS = 3;

export type SessionStatus = 'loading' | 'playing' | 'paused';

export interface SessionEvents {
  /** The unit being spoken changed. */
  unit(index: number): void;
  status(status: SessionStatus): void;
  /** Reached the end of the range. */
  ended(): void;
  error(err: Error): void;
  /** A short state for the player, such as "Voice engine stopped; restarting", or null to clear it. */
  notice?(message: string | null): void;
  /** A chunk ran far too long and was retried or skipped. */
  guard?(outcome: Exclude<GuardOutcome, 'ok'>, text: string): void;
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
  /** Overrides the engine's chunk policy (the developer setting of the trial). */
  policy?: ChunkPolicy;
  /** Looks for failures a length guard misses; a suspect chunk not yet heard is synthesized again. */
  check?: ChunkCheck;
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
/** Chunks synthesized ahead of the one playing, for an engine well faster than playback. */
const LOOKAHEAD = 2;
/**
 * For an engine near or below playback speed, and for every engine while paused: synthesize ahead
 * until this much output is buffered, so listening at a higher speed or pausing builds a reserve.
 */
const BUFFER_SECONDS = 90;
const MAX_AHEAD_CHUNKS = 32;
/** After running dry, wait for this much more ready audio per underrun so far (at most 20 s) before playing on. */
const REBUFFER_STEP_SECONDS = 5;
const REBUFFER_MAX_SECONDS = 20;
const TICK_MS = 50;
const CACHE_LIMIT = 48;

interface Rendered {
  samples: Float32Array;
  sampleRate: number;
  words: WordTiming[];
  /** Heard silence at each edge in source seconds; counts toward the pauses around the chunk. */
  edges?: { lead: number; tail: number };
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
  /** A streamed part of a chunk still being synthesized. */
  partial?: boolean;
}

interface Job {
  promise: Promise<Rendered>;
  ctrl: AbortController;
  done: boolean;
  value?: Rendered;
  error?: Error;
  /** Raw blocks of the attempt in progress, for playback before the chunk is complete. */
  live?: { parts: Float32Array[]; total: number; sampleRate: number; attempt: number };
  /** Set once playback of this chunk started from its live blocks. */
  streamed?: { rawUsed: number; attempt: number; gain: number; started: boolean };
}

/** Each engine's running loudness from the last reading, so the next one starts at the right level. */
const engineLoudness = new Map<string, number>();

/** Raw audio held back while streaming, so the chunk's trailing silence can still be trimmed. */
const STREAM_HOLD_SECONDS = 0.3;
const STREAM_LEAD_PAD_SECONDS = 0.02;
/**
 * Level that counts as speech while a chunk streams and its loudest frame is not known yet: 24 dB
 * below the engine's typical loudness, and never above -45 dBFS. Voxtral speaks at about -34 LUFS,
 * so a fixed -45 cut the soft ends of its sentences.
 */
function streamSpeechDb(loudness: number | undefined): number {
  return Math.min(-45, (loudness ?? -23) - 24);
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

function concat(parts: Float32Array[]): Float32Array {
  if (parts.length === 1) return parts[0];
  const out = new Float32Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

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
  private matcher: LoudnessMatcher;
  /** Audio has played since the last start or seek; running dry after that means catching up. */
  private playedSinceStart = false;
  private underruns = 0;
  private rebuffering = false;
  private noticeTimer: ReturnType<typeof setTimeout> | undefined;

  private get policy() {
    return this.opts.policy ?? this.engine.info.chunking;
  }

  /** True when the engine is not comfortably faster than playback at the current speed (unknown counts as fast). */
  private get slow(): boolean {
    const rtf = this.engine.info.realTimeFactor;
    return rtf !== undefined && rtf < 1.5 * this.rate;
  }

  /** How many chunks after `from` to keep synthesized or queued. */
  private ahead(from: number): number {
    // An engine that ran dry once is treated as slow from then on, so the buffer it waits for can fill.
    if (!this.slow && !this.paused && this.underruns === 0) return LOOKAHEAD;
    const cps = this.charsPerSecond() ?? NORMAL_CPS;
    let seconds = 0;
    let n = 0;
    while (n < MAX_AHEAD_CHUNKS && from + n + 1 < this.chunks.length && seconds < BUFFER_SECONDS) {
      n++;
      const c = this.chunks[from + n];
      const job = this.jobs.get(this.key(c.text));
      seconds += job?.value ? job.value.samples.length / job.value.sampleRate / this.rate : c.text.length / cps / this.rate;
    }
    return Math.max(LOOKAHEAD, n);
  }

  /** Output seconds ready to play from chunk `from` on, up to the first chunk still being synthesized. */
  private readySeconds(from: number): { seconds: number; toEnd: boolean } {
    let seconds = 0;
    for (let i = from; i < this.chunks.length; i++) {
      const job = this.jobs.get(this.key(this.chunks[i].text));
      // A failed chunk ends the wait so the loop below can report it.
      if (job?.error) return { seconds, toEnd: true };
      if (!job?.value) return { seconds, toEnd: false };
      seconds += job.value.samples.length / job.value.sampleRate / this.rate + gapSeconds(this.chunks[i].pauseAfter, this.rate);
    }
    return { seconds, toEnd: true };
  }

  constructor(private engine: PcmEngine, private out: AudioOut, private opts: SessionOptions) {
    this.units = opts.units;
    this.end = opts.end;
    this.rate = opts.rate;
    this.matcher = new LoudnessMatcher(engineLoudness.get(engine.info.id) ?? engine.info.loudness ?? null);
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
    this.playedSinceStart = false;
    this.rebuffering = false;
    this.chunks = makeChunks(this.units.slice(0, this.end), this.policy, this.opts.speechOf, unit);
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
    const wanted = new Set(this.chunks.slice(this.next, this.next + this.ahead(this.next) + 1).map((c) => this.key(c.text)));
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
        const r = await this.render(chunk.text, ctrl.signal, j);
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

  private async render(text: string, signal: AbortSignal, job?: Job): Promise<Rendered> {
    const synth = (t: string, attempt: number, sig: AbortSignal) => this.engine.synthesize({ text: t, voice: this.opts.voice, signal: sig, attempt });
    const onBlock = (samples: Float32Array, sampleRate: number, attempt: number) => {
      if (!job) return;
      if (!job.live || job.live.attempt !== attempt) job.live = { parts: [], total: 0, sampleRate, attempt };
      job.live.parts.push(samples);
      job.live.total += samples.length;
      if (!this.paused && !this.stopped) this.tick();
    };
    for (let restarts = 0; ; restarts++) {
      try {
        // A chunk already partly heard cannot be taken back, so it is not checked.
        const check = this.opts.check && ((s: Float32Array, sr: number, t: string) => (job?.streamed?.started ? Promise.resolve(null) : this.opts.check!(s, sr, t)));
        const r = await renderChunk(synth, text, signal, this.engine.info.sampleRate ?? 24000, onBlock, this.engine.info.realTimeFactor, check || undefined);
        if ((r.guard === 'skipped' || r.guard === 'timedOut') && job) job.live = undefined;
        if (restarts) this.opts.events.notice?.(null);
        if (r.guard !== 'ok') this.opts.events.guard?.(r.guard, text);
        if (r.guard === 'timedOut') await this.recoverFromStall(signal);
        if (r.samples.length) {
          this.measured.chars += text.length;
          this.measured.seconds += r.samples.length / r.sampleRate;
        }
        const gain = r.guard === 'skipped' ? 1 : this.matcher.gainFor(r.samples, r.sampleRate);
        const level = this.matcher.running();
        if (level !== null) engineLoudness.set(this.engine.info.id, level);
        return { samples: applyGain(r.samples, gain, r.sampleRate), sampleRate: r.sampleRate, words: r.words, edges: r.edges };
      } catch (err) {
        if (signal.aborted || !(err instanceof Error) || !err.message.includes(ENGINE_STOPPED) || restarts >= MAX_RESTARTS) throw err;
        // The helper died: say so in the player, start it again (the main process backs off) and retry this chunk.
        this.opts.events.notice?.(ENGINE_STOPPED);
        if (job) {
          job.live = undefined;
          // The new take differs from the one partly heard, so it plays whole and is never spliced onto it.
          if (job.streamed?.started) job.streamed.attempt = -1;
          else job.streamed = undefined;
        }
        await this.engine.load();
        if (signal.aborted) throw err;
      }
    }
  }

  /**
   * After a chunk ran out of time: says so briefly and, for a helper engine, starts the helper again.
   * A stalled model keeps the helper's only synthesis thread busy, so every later sentence would wait
   * behind it; a fresh process is the one way out.
   */
  private async recoverFromStall(signal: AbortSignal): Promise<void> {
    this.opts.events.notice?.(SKIPPED_NOTICE);
    clearTimeout(this.noticeTimer);
    this.noticeTimer = setTimeout(() => {
      if (!this.stopped) this.opts.events.notice?.(null);
    }, SKIPPED_NOTICE_MS);
    if (this.engine.info.runtime !== 'helper' || signal.aborted) return;
    await this.engine.unload().catch(() => {});
    if (!signal.aborted && !this.stopped) await this.engine.load();
  }

  /**
   * Plays the live blocks of a chunk that is still being synthesized, when nothing else is queued:
   * the first sentence of a reading, or when a slow engine falls behind. Leading silence is skipped
   * and the newest 0.3 s is held back, so the end can still be trimmed once the chunk is complete.
   */
  private streamLive(chunk: SpeechChunk, job: Job, at: number): Piece | null {
    const live = job.live;
    if (!live || (job.streamed && job.streamed.attempt !== live.attempt)) return null;
    const st = (job.streamed ??= { rawUsed: 0, attempt: live.attempt, gain: this.matcher.currentGain(), started: false });
    const hold = Math.round(STREAM_HOLD_SECONDS * live.sampleRate);
    const available = live.total - hold;
    if (available <= st.rawUsed) return null;
    let raw = concat(live.parts).subarray(st.rawUsed, available);
    if (!st.started) {
      const frame = Math.max(1, Math.round(live.sampleRate * 0.01));
      const pad = Math.round(STREAM_LEAD_PAD_SECONDS * live.sampleRate);
      const whole = raw.length - raw.length % frame;
      const levels = frameLevels(raw.subarray(0, whole), live.sampleRate);
      const first = levels.findIndex((l) => l >= streamSpeechDb(this.engine.info.loudness));
      if (first < 0) {
        // The last quiet frames can become the pad when speech arrives in the next block.
        st.rawUsed += Math.max(0, whole - Math.ceil(pad / frame) * frame);
        return null;
      }
      const lead = Math.max(0, first * frame - pad);
      raw = raw.subarray(lead);
    }
    const consumed = available;
    const piece = this.schedule(chunk, { samples: applyGain(raw, st.gain, live.sampleRate), sampleRate: live.sampleRate, words: [] }, at, 0, !st.started, true);
    st.started = true;
    st.rawUsed = consumed;
    return piece;
  }

  /** A `partial` piece is a streamed part of a chunk and gets no pause; `first` false means it carries no unit times. */
  private schedule(chunk: SpeechChunk, rendered: Rendered, at: number, srcOffset = 0, first = true, partial = false): Piece {
    const { sampleRate } = rendered;
    // A whole chunk's quiet lead overlaps the silence after the previous chunk, so the heard pause stays the same.
    const lead = !partial && first && srcOffset === 0 ? (rendered.edges?.lead ?? 0) / this.rate : 0;
    const prev = this.pieces[this.pieces.length - 1];
    if (lead > 0 && prev && !prev.partial && Math.abs(prev.end - at) < 1e-6) {
      at = Math.max(prev.speechEnd, this.out.now() + 0.03, at - Math.min(lead, prev.end - prev.speechEnd));
    }
    const src = srcOffset > 0 ? rendered.samples.subarray(Math.min(srcOffset, rendered.samples.length)) : rendered.samples;
    const speech = timeStretch(src, sampleRate, this.rate);
    const pause = partial ? 0 : Math.round(insertedGapSeconds(chunk.pauseAfter, this.rate, rendered.edges?.tail ?? 0) * sampleRate);
    const buf = new Float32Array(speech.length + pause);
    buf.set(speech);
    const handle = this.out.play(buf, sampleRate, at);
    const offsetSec = srcOffset / sampleRate;
    const unitStarts = first ? unitSourceTimes(chunk, rendered).map((t) => at + (t - offsetSec) / this.rate) : [];
    const speechEnd = at + speech.length / sampleRate;
    return { chunk, rendered, start: at, srcOffset, rate: this.rate, speechEnd, end: speechEnd + pause / sampleRate, unitStarts, handle, partial };
  }

  /** Schedules the rest of a streamed chunk: the remaining raw audio with its end trimmed, or the retry or chime that replaced it. */
  private finishStream(chunk: SpeechChunk, job: Job, at: number): Piece {
    const st = job.streamed!;
    const live = job.live;
    const value = job.value!;
    if (!live || live.attempt !== st.attempt) return this.schedule(chunk, value, at, 0, false);
    const rest = concat(live.parts).subarray(st.rawUsed);
    const levels = frameLevels(rest, live.sampleRate);
    let last = levels.length - 1;
    while (last >= 0 && levels[last] < streamSpeechDb(this.engine.info.loudness)) last--;
    const frame = Math.round(live.sampleRate * 0.01);
    const end = last < 0 ? 0 : Math.min(rest.length, (last + 1) * frame + Math.round(0.05 * live.sampleRate));
    const tail = applyGain(rest.slice(0, end), st.gain, live.sampleRate);
    for (let i = 0, n = Math.min(tail.length, Math.round(0.005 * live.sampleRate)); i < n; i++) tail[tail.length - 1 - i] *= i / n;
    return this.schedule(chunk, { samples: tail, sampleRate: live.sampleRate, words: [] }, at, 0, false);
  }

  /** While paused, keeps synthesizing ahead so the buffer fills. */
  private fill(): void {
    const audible = this.pieces[0];
    const from = audible ? Math.max(0, this.chunks.indexOf(audible.chunk)) : this.next;
    for (const c of this.chunks.slice(this.next, from + this.ahead(from) + 1)) this.request(c);
  }

  private tick(): void {
    if (this.stopped || this.ended) return;
    if (this.paused) {
      this.fill();
      return;
    }
    const now = this.out.now();
    this.pieces = this.pieces.filter((p) => p.end > now - 0.5);
    let lastEnd = this.pieces.length ? this.pieces[this.pieces.length - 1].end : now;
    const audible = this.pieces.find((p) => p.end > now);
    const playingIdx = audible ? Math.max(0, this.chunks.indexOf(audible.chunk)) : this.next;
    // A fast engine runs two chunks ahead of the one being heard; a slow one builds a buffer.
    const limit = playingIdx + this.ahead(playingIdx) + 1;
    if (this.rebuffering) {
      const ready = this.readySeconds(this.next);
      if (ready.toEnd || ready.seconds >= Math.min(REBUFFER_MAX_SECONDS, REBUFFER_STEP_SECONDS * this.underruns)) this.rebuffering = false;
    }
    while (!this.rebuffering && this.next < Math.min(limit, this.chunks.length) && lastEnd - now < AHEAD) {
      const chunk = this.chunks[this.next];
      const job = this.request(chunk);
      if (!job.done) {
        // Nothing queued and this chunk is on its way: play what has arrived. Only the first chunk
        // after a start streams; later ones wait for a buffer, so a slow engine is not heard in pieces.
        if (job.streamed || (lastEnd - now < 0.15 && !this.playedSinceStart)) {
          const part = this.streamLive(chunk, job, Math.max(lastEnd, now + 0.03));
          if (part) {
            this.pieces.push(part);
            lastEnd = part.end;
          }
        }
        break;
      }
      if (job.error) {
        if (job.error.name === 'AbortError') {
          this.jobs.delete(this.key(chunk.text));
          continue;
        }
        this.fail(job.error);
        return;
      }
      const piece = job.streamed?.started ? this.finishStream(chunk, job, Math.max(lastEnd, now + 0.03)) : this.schedule(chunk, job.value!, Math.max(lastEnd, now + 0.03));
      this.pieces.push(piece);
      lastEnd = piece.end;
      this.next++;
    }
    for (const c of this.chunks.slice(this.next, limit)) this.request(c);

    const playing = this.pieces.find((p) => p.start <= now && now < p.end);
    if (playing) {
      // A streamed chunk's later parts carry no unit times; the first part's times still apply.
      const timed = playing.unitStarts.length ? playing : this.pieces.find((p) => p.chunk === playing.chunk && p.unitStarts.length) ?? playing;
      let u = playing.chunk.units[0];
      timed.unitStarts.forEach((t, i) => {
        if (t <= now + 0.01) u = timed.chunk.units[i];
      });
      if (u !== this.current) {
        this.current = u;
        this.opts.events.unit(u);
      }
      this.playedSinceStart = true;
      this.emitStatus('playing');
    } else if (this.next >= this.chunks.length && this.pieces.every((p) => p.end <= now)) {
      this.finish();
    } else if (!this.pieces.some((p) => p.end > now)) {
      if (this.playedSinceStart && !this.rebuffering) {
        // Ran dry after playing: catch up with a growing buffer before playing on.
        this.underruns++;
        this.rebuffering = true;
      }
      this.emitStatus('loading');
    }
  }

  private finish(): void {
    this.ended = true;
    this.halt();
    this.opts.events.ended();
  }

  private fail(err: Error): void {
    // Later ticks (a queued chunk finishing) must not report the same failure again.
    this.ended = true;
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
    this.fill();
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
    clearTimeout(this.noticeTimer);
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
    if (this.pieces.some((p) => p.partial && p.end > now)) {
      // A chunk is streaming: its parts keep their speed and the next chunk starts at the new one.
      this.rate = rate;
      return;
    }
    const playing = this.pieces.find((p) => p.start <= now && now < p.speechEnd);
    this.rate = rate;
    if (!playing) {
      // Between chunks or in a pause: reschedule what is queued.
      const first = this.pieces.find((p) => p.end > now);
      if (first) {
        const idx = this.chunks.indexOf(first.chunk);
        // A chunk already heard, in the pause after it, is not said again.
        const heard = first.speechEnd <= now;
        this.clearPieces();
        this.next = idx >= 0 ? idx + (heard ? 1 : 0) : this.next;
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
    // A piece that ended within the last half second may still sit before it, and a streamed chunk has several pieces.
    const old = playing.chunk;
    const streaming = playing.partial && this.chunks[this.next] === old;
    for (const p of this.pieces) if (p.chunk !== old) p.handle.stop();
    this.pieces = this.pieces.filter((p) => p.chunk === old);
    const chunk = { ...old, units: old.units.map((u) => (u >= 0 && u < map.length ? map[u] : -1)) };
    const valid = chunk.units.filter((u) => u >= 0);
    if (!valid.length) chunk.units = [Math.max(0, next - 1)];
    else chunk.units = chunk.units.map((u) => (u >= 0 ? u : valid[0]));
    for (const p of this.pieces) p.chunk = chunk;
    this.chunks = [chunk, ...(next < end ? makeChunks(units.slice(0, end), this.policy, this.opts.speechOf, next) : [])];
    // A chunk still streaming stays next, so its remaining audio is scheduled.
    this.next = streaming ? 0 : 1;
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
