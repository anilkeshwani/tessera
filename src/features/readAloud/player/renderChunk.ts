import type { SynthEvent, WordTiming } from '../engines/types';
import { polishChunk, SENTENCE_GAP_MS, skipCue, streamLimitSeconds } from './polish';

/** What happened to a chunk on its way to the speakers. */
export type GuardOutcome = 'ok' | 'retried' | 'skipped';

export interface RenderedChunk {
  samples: Float32Array;
  sampleRate: number;
  words: WordTiming[];
  guard: GuardOutcome;
  /** Seconds cut from a quiet trailing fragment, 0 when none. */
  tailCutSeconds: number;
  /** Milliseconds from the request to the first audio block of the accepted attempt. */
  firstAudioMs: number | null;
  /** Raw seconds the engine produced, before trimming, over all attempts. */
  rawSeconds: number;
}

/** Runs one synthesis attempt. `attempt` is 0, then 1 for the retry after a runaway chunk. */
export type Synthesize = (text: string, attempt: number, signal: AbortSignal) => AsyncIterable<SynthEvent>;

/** Sees each raw audio block as it arrives, for playback that starts before the chunk is complete. */
export type OnBlock = (samples: Float32Array, sampleRate: number, attempt: number) => void;

export const abortError = () => Object.assign(new Error('aborted'), { name: 'AbortError' });

interface Attempt {
  samples: Float32Array;
  sampleRate: number;
  words: WordTiming[];
  runaway: boolean;
  firstAudioMs: number | null;
}

async function attemptOnce(synth: Synthesize, text: string, attempt: number, signal: AbortSignal, defaultRate: number, onBlock?: OnBlock): Promise<Attempt> {
  const parts: Float32Array[] = [];
  const words: WordTiming[] = [];
  let sampleRate = defaultRate;
  let total = 0;
  let firstAudioMs: number | null = null;
  let runaway = false;
  const t0 = Date.now();
  const limit = streamLimitSeconds(text);
  // A local controller stops this attempt alone when it runs away; the caller's signal stops everything.
  const ctrl = new AbortController();
  const onAbort = () => ctrl.abort();
  signal.addEventListener('abort', onAbort);
  try {
    for await (const ev of synth(text, attempt, ctrl.signal)) {
      if (signal.aborted) break;
      if (ev.type === 'audio') {
        firstAudioMs ??= Date.now() - t0;
        parts.push(ev.samples);
        sampleRate = ev.sampleRate;
        total += ev.samples.length;
        onBlock?.(ev.samples, sampleRate, attempt);
        if (total / sampleRate > limit) {
          runaway = true;
          ctrl.abort();
          break;
        }
      } else words.push(...ev.words);
    }
  } finally {
    signal.removeEventListener('abort', onAbort);
  }
  if (signal.aborted) throw abortError();
  const samples = new Float32Array(total);
  let o = 0;
  for (const p of parts) {
    samples.set(p, o);
    o += p.length;
  }
  return { samples, sampleRate, words, runaway, firstAudioMs };
}

/**
 * Synthesizes one chunk and cleans it up (see polish.ts). A runaway chunk, one far longer than its
 * text allows, is synthesized once more; if it runs away again a short chime replaces it.
 */
export async function renderChunk(synth: Synthesize, text: string, signal: AbortSignal, defaultRate = 24000, onBlock?: OnBlock): Promise<RenderedChunk> {
  if (!/[\p{L}\p{N}]/u.test(text)) return { samples: new Float32Array(0), sampleRate: defaultRate, words: [], guard: 'ok', tailCutSeconds: 0, firstAudioMs: null, rawSeconds: 0 };
  let rawSeconds = 0;
  for (let attempt = 0; attempt < 2; attempt++) {
    const a = await attemptOnce(synth, text, attempt, signal, defaultRate, onBlock);
    rawSeconds += a.samples.length / a.sampleRate;
    if (!a.runaway) {
      const p = polishChunk(a.samples, a.sampleRate, text);
      if (!p.runaway) {
        // Word timings point into the untrimmed audio; trimming moves them by at most the lead silence, which the sentence highlight tolerates.
        return { samples: p.samples, sampleRate: a.sampleRate, words: a.words, guard: attempt ? 'retried' : 'ok', tailCutSeconds: p.tailCutSeconds, firstAudioMs: a.firstAudioMs, rawSeconds };
      }
    }
    if (attempt === 1) {
      return { samples: skipCue(a.sampleRate), sampleRate: a.sampleRate, words: [], guard: 'skipped', tailCutSeconds: 0, firstAudioMs: a.firstAudioMs, rawSeconds };
    }
  }
  throw new Error('unreachable');
}

/** Gap after a chunk in seconds of output: the shared sentence gap plus the unit's own pause, scaled by speed. */
export function gapSeconds(pauseAfterMs: number, rate: number): number {
  return (SENTENCE_GAP_MS + pauseAfterMs) / 1000 / rate;
}

/** Applies a gain to a copy of the samples. */
export function withGain(samples: Float32Array, gain: number): Float32Array {
  if (gain === 1) return samples;
  const out = new Float32Array(samples.length);
  for (let i = 0; i < samples.length; i++) out[i] = samples[i] * gain;
  return out;
}
