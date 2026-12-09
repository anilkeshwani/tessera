/**
 * Joins rendered chunks into one reading the way the player schedules them: each chunk's quiet lead
 * overlaps the silence before it and the silence after it makes up the heard pause (see
 * `insertedGapSeconds`). Shared by voice_lab_samples.ts and voice_lab_repolish.ts.
 */
import { gapSeconds, insertedGapSeconds } from '../src/features/readAloud/player/renderChunk';

export interface AssembledChunk {
  speech: Float32Array;
  edges: { lead: number; tail: number };
  pauseAfter: number;
}

export function assemble(chunks: AssembledChunk[], sampleRate: number): { audio: Float32Array; spans: { start: number; end: number; gapAfter: number }[] } {
  const spans: { start: number; end: number; gapAfter: number }[] = [];
  let pos = 0;
  for (const [i, c] of chunks.entries()) {
    const next = chunks[i + 1];
    // The player shifts the next chunk earlier by its quiet lead, at most into the silence before it.
    const full = Math.round(insertedGapSeconds(c.pauseAfter, 1, c.edges.tail) * sampleRate);
    const shift = next ? Math.min(Math.round(next.edges.lead * sampleRate), full) : 0;
    const gap = next ? full - shift : Math.round(gapSeconds(c.pauseAfter, 1) * sampleRate);
    spans.push({ start: pos, end: pos + c.speech.length, gapAfter: gap });
    pos += c.speech.length + gap;
  }
  const audio = new Float32Array(pos);
  for (const [i, c] of chunks.entries()) audio.set(c.speech, spans[i].start);
  return { audio, spans };
}
