import type { SynthEvent, WordTiming } from '../engines/types';
import { chunkTimeLimitSeconds, polishChunk, SENTENCE_GAP_MS, skipCue, stallSeconds, streamLimitSeconds } from './polish';

/** What happened to a chunk on its way to the speakers. */
export type GuardOutcome = 'ok' | 'retried' | 'skipped' | 'timedOut' | 'suspect';

/**
 * Looks at a cleaned chunk and names a likely failure (laughter, invented speech), or returns null.
 * A suspect first take is synthesized again; a suspect second take is played and reported.
 */
export type ChunkCheck = (samples: Float32Array, sampleRate: number, text: string) => Promise<string | null>;

export interface RenderedChunk {
  samples: Float32Array;
  sampleRate: number;
  words: WordTiming[];
  /** Heard silence at each edge of `samples` (see `quietEdges`), subtracted from the pauses around it. */
  edges: { lead: number; tail: number };
  guard: GuardOutcome;
  /** Seconds cut from a quiet trailing fragment, 0 when none. */
  tailCutSeconds: number;
  /** Milliseconds from the request to the first audio block of the accepted attempt. */
  firstAudioMs: number | null;
  /** Raw seconds the engine produced, before trimming, over all attempts. */
  rawSeconds: number;
  /** What a chunk check found in the first take (or both), when it found something. */
  suspect?: string;
}

/** Runs one synthesis attempt. `attempt` is 0, then 1 for the retry after a runaway chunk. */
export type Synthesize = (text: string, attempt: number, signal: AbortSignal) => AsyncIterable<SynthEvent>;

/** Sees each raw audio block as it arrives, for playback that starts before the chunk is complete. */
export type OnBlock = (samples: Float32Array, sampleRate: number, attempt: number) => void;

const NO_EDGES = { lead: 0, tail: 0 };

export const abortError = () => Object.assign(new Error('aborted'), { name: 'AbortError' });

interface Attempt {
  samples: Float32Array;
  sampleRate: number;
  words: WordTiming[];
  runaway: boolean;
  /** The attempt ran past its time limit or stopped sending audio; it was abandoned. */
  timedOut: boolean;
  firstAudioMs: number | null;
}

async function attemptOnce(synth: Synthesize, text: string, attempt: number, signal: AbortSignal, defaultRate: number, onBlock?: OnBlock, realTimeFactor = 1): Promise<Attempt> {
  const parts: Float32Array[] = [];
  const words: WordTiming[] = [];
  let sampleRate = defaultRate;
  let total = 0;
  let firstAudioMs: number | null = null;
  let runaway = false;
  let timedOut = false;
  const t0 = Date.now();
  const limit = streamLimitSeconds(text);
  const timeLimit = chunkTimeLimitSeconds(text, realTimeFactor);
  const deadline = t0 + timeLimit * 1000;
  const stall = stallSeconds(timeLimit) * 1000;
  // A local controller stops this attempt alone when it runs away; the caller's signal stops everything.
  const ctrl = new AbortController();
  const onAbort = () => ctrl.abort();
  signal.addEventListener('abort', onAbort);
  const it = synth(text, attempt, ctrl.signal)[Symbol.asyncIterator]();
  // The caller's abort also ends a wait on an engine that ignores its signal.
  let wake!: () => void;
  const aborted = new Promise<'abort'>((resolve) => {
    wake = () => resolve('abort');
    signal.addEventListener('abort', wake);
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    while (true) {
      // A stalled engine may never answer, so each block is awaited against the deadline. The stall
      // limit applies between blocks only: Ming and Kokoro send a whole chunk as its first block.
      const left = deadline - Date.now();
      const wait = Math.max(0, firstAudioMs === null ? left : Math.min(left, stall));
      const late = new Promise<'late'>((resolve) => { timer = setTimeout(() => resolve('late'), wait); });
      const next = await Promise.race([it.next(), late, aborted]);
      clearTimeout(timer);
      if (next === 'abort') break;
      if (next === 'late') {
        timedOut = true;
        ctrl.abort();
        void Promise.resolve(it.return?.()).catch(() => {});
        break;
      }
      if (next.done) break;
      const ev = next.value;
      if (signal.aborted) break;
      if (ev.type === 'audio') {
        firstAudioMs ??= Date.now() - t0;
        parts.push(ev.samples);
        sampleRate = ev.sampleRate;
        total += ev.samples.length;
        if (total / sampleRate > limit) {
          runaway = true;
          ctrl.abort();
          void Promise.resolve(it.return?.()).catch(() => {});
          break;
        }
        onBlock?.(ev.samples, sampleRate, attempt);
      } else words.push(...ev.words);
    }
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', onAbort);
    signal.removeEventListener('abort', wake);
  }
  if (signal.aborted) {
    void Promise.resolve(it.return?.()).catch(() => {});
    throw abortError();
  }
  const samples = new Float32Array(total);
  let o = 0;
  for (const p of parts) {
    samples.set(p, o);
    o += p.length;
  }
  return { samples, sampleRate, words, runaway, timedOut, firstAudioMs };
}

/**
 * Synthesizes one chunk and cleans it up (see polish.ts). A runaway chunk, one far longer than its
 * text allows, is synthesized once more; if it runs away again a short chime replaces it. A chunk that
 * runs out of time (see `chunkTimeLimitSeconds`) is skipped at once with the chime: a stalled engine
 * does not recover with a new random draw. `realTimeFactor` is the engine's typical speed.
 */
export async function renderChunk(synth: Synthesize, text: string, signal: AbortSignal, defaultRate = 24000, onBlock?: OnBlock, realTimeFactor = 1, check?: ChunkCheck): Promise<RenderedChunk> {
  if (!/[\p{L}\p{N}]/u.test(text)) return { samples: new Float32Array(0), sampleRate: defaultRate, words: [], edges: NO_EDGES, guard: 'ok', tailCutSeconds: 0, firstAudioMs: null, rawSeconds: 0 };
  let rawSeconds = 0;
  let suspect: string | undefined;
  for (let attempt = 0; attempt < 2; attempt++) {
    const a = await attemptOnce(synth, text, attempt, signal, defaultRate, onBlock, realTimeFactor);
    rawSeconds += a.samples.length / a.sampleRate;
    if (a.timedOut) {
      return { samples: skipCue(a.sampleRate), sampleRate: a.sampleRate, words: [], edges: NO_EDGES, guard: 'timedOut', tailCutSeconds: 0, firstAudioMs: a.firstAudioMs, rawSeconds };
    }
    if (!a.runaway) {
      const p = polishChunk(a.samples, a.sampleRate, text);
      const found = !p.runaway && check ? await check(p.samples, a.sampleRate, text) : null;
      if (signal.aborted) throw abortError();
      if (!p.runaway && (!found || attempt === 1)) {
        // Word timings point into the untrimmed audio; trimming moves them by at most the lead silence, which the sentence highlight tolerates.
        const guard: GuardOutcome = found ? 'suspect' : attempt ? 'retried' : 'ok';
        return { samples: p.samples, sampleRate: a.sampleRate, words: a.words, edges: p.edges, guard, tailCutSeconds: p.tailCutSeconds, firstAudioMs: a.firstAudioMs, rawSeconds, suspect: found ?? suspect };
      }
      if (found) {
        suspect = found;
        continue;
      }
    }
    if (attempt === 1) {
      return { samples: skipCue(a.sampleRate), sampleRate: a.sampleRate, words: [], edges: NO_EDGES, guard: 'skipped', tailCutSeconds: 0, firstAudioMs: a.firstAudioMs, rawSeconds };
    }
  }
  throw new Error('unreachable');
}

/** Heard pause after a chunk in seconds of output: the shared sentence gap plus the unit's own pause, scaled by speed. */
export function gapSeconds(pauseAfterMs: number, rate: number): number {
  return (SENTENCE_GAP_MS + pauseAfterMs) / 1000 / rate;
}

/**
 * Silence to append after a chunk so the heard pause is `gapSeconds`: the chunk's own quiet tail and
 * the next chunk's quiet lead (both in source seconds) count toward it.
 */
export function insertedGapSeconds(pauseAfterMs: number, rate: number, tail = 0, nextLead = 0): number {
  return Math.max(0, gapSeconds(pauseAfterMs, rate) - (tail + nextLead) / rate);
}

/** Applies a gain to a copy of the samples. */
export function withGain(samples: Float32Array, gain: number): Float32Array {
  if (gain === 1) return samples;
  const out = new Float32Array(samples.length);
  for (let i = 0; i < samples.length; i++) out[i] = samples[i] * gain;
  return out;
}
