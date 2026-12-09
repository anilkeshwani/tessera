import { normalizeForSpeech } from '../text/normalize';
import type { ChunkCheck } from './renderChunk';

const words = (s: string) => s.toLowerCase().match(/[\p{L}\p{N}']+/gu) ?? [];
const LAUGHTER = /\b(?:h[aeiu]){3,}|\b(?:ha|he|hi)(?:[\s,.-]+(?:ha|he|hi)\b){2,}/i;

/**
 * Compares a chunk's text with what speech recognition heard and names the failure, or returns null.
 * The thresholds leave room for recognition errors and for numbers heard as words: only laughter,
 * four or more extra words (and 30% more), half the words missing or mostly unrelated words count.
 */
export function judgeTranscript(text: string, heard: string): string | null {
  if (LAUGHTER.test(heard) && !LAUGHTER.test(text)) return 'laughter';
  const ref = words(normalizeForSpeech(text));
  const hyp = words(heard);
  if (ref.length < 4) return null;
  if (hyp.length - ref.length >= 4 && hyp.length >= 1.3 * ref.length) return 'invented';
  if (hyp.length < 0.5 * ref.length) return 'missing';
  const known = new Set(ref);
  if (hyp.filter((w) => known.has(w)).length < 0.3 * hyp.length) return 'garbled';
  return null;
}

/** A chunk check that transcribes with the voice lab's Whisper (a developer option, off by default). */
export function recognitionCheck(transcribe: (samples: Float32Array, sampleRate: number) => Promise<string>, timeoutMs = 75_000): ChunkCheck {
  return async (samples, sampleRate, text) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const late = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('timed out')), timeoutMs); });
      return judgeTranscript(text, await Promise.race([transcribe(samples, sampleRate), late]));
    } catch {
      // A failed check must not stop the reading; the chunk plays as synthesized.
      return null;
    } finally {
      clearTimeout(timer);
    }
  };
}

/**
 * A take more than twice its expected length at 15 characters per second is suspect. In the lab it
 * caught 7 of 12 Qwen3 and Voxtral takes with laughter or invented words, and flagged 3 of 190 normal
 * sentences, each of which then costs one more synthesis.
 */
export const durationCheck: ChunkCheck = async (samples, sampleRate, text) => (samples.length / sampleRate > (2 * text.length) / 15 ? 'long' : null);
