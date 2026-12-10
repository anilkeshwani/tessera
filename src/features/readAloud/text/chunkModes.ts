import type { ChunkPolicy } from '../engines/types';

/** Chunk sizes the developer override offers during the engine trial. */
export type ChunkMode = 'sentence' | 'pair' | 'paragraph';

export const CHUNK_MODES: { value: ChunkMode; label: string }[] = [
  { value: 'sentence', label: 'One sentence per call' },
  { value: 'pair', label: 'Up to two sentences per call' },
  { value: 'paragraph', label: 'A paragraph per call' },
];

/**
 * Per-call text limits. Ming's prompt holds 512 positions (a 350-word call failed in the lab), so it
 * stays at 400 characters; Breeze dropped words on whole passages, so it never gets more than a
 * paragraph, and its library cuts at 600 characters anyway.
 */
const PARAGRAPH_LIMIT: Record<string, number> = { 'lab-ming': 400, 'lab-breeze': 600 };

/** The policy for a mode. Multi-sentence modes start with one sentence so the first audio comes quickly. */
export function chunkPolicyFor(mode: ChunkMode, engineId: string): ChunkPolicy {
  if (mode === 'sentence') return { kind: 'sentence' };
  const maxChars = PARAGRAPH_LIMIT[engineId] ?? 600;
  return mode === 'pair'
    ? { kind: 'paragraph', maxChars: Math.min(maxChars, 320), maxUnits: 2, shortFirst: true }
    : { kind: 'paragraph', maxChars, shortFirst: true };
}

/** Names a policy for ratings and the export. */
export function chunkModeOf(policy: ChunkPolicy): ChunkMode {
  if (policy.kind === 'sentence') return 'sentence';
  return policy.maxUnits === 2 ? 'pair' : 'paragraph';
}
