import type { SpokenUnit } from './types';

export type { ChunkPolicy } from '../engines/types';
import type { ChunkPolicy } from '../engines/types';

export interface SpeechChunk {
  units: number[];
  text: string;
  /** Start offset of each unit's speech inside `text`. */
  starts: number[];
  pauseAfter: number;
}

export function makeChunks(
  units: SpokenUnit[],
  policy: ChunkPolicy,
  speechOf: (u: SpokenUnit) => string,
  startIndex = 0,
): SpeechChunk[] {
  const chunks: SpeechChunk[] = [];
  let chunk: SpeechChunk | undefined;
  for (let i = startIndex; i < units.length; i++) {
    const unit = units[i];
    const speech = speechOf(unit);
    const previous = units[i - 1];
    if (!speech) continue;
    const canJoin = chunk && policy.kind !== 'sentence' &&
      chunk.text.length + 1 + speech.length <= policy.maxChars &&
      chunk.units.length < (policy.maxUnits ?? Infinity) &&
      // A short first chunk keeps the time to first audio at one sentence.
      !(policy.shortFirst && chunks.length === 1) &&
      (previous.block === unit.block || (policy.kind === 'chars' && previous.pauseAfter <= 350));

    if (chunk && canJoin) {
      chunk.units.push(unit.index);
      chunk.starts.push(chunk.text.length + 1);
      chunk.text += ` ${speech}`;
      chunk.pauseAfter = unit.pauseAfter;
    } else {
      chunk = { units: [unit.index], text: speech, starts: [0], pauseAfter: unit.pauseAfter };
      chunks.push(chunk);
    }
  }
  return chunks;
}
