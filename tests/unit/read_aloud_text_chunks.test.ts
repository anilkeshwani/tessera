import { expect, it, vi } from 'vitest';
import { makeChunks } from '@/features/readAloud/text/chunks';
import type { SpokenUnit } from '@/features/readAloud/text/types';

const units: SpokenUnit[] = ['One.', 'Two.', 'Three.', 'Four.', 'Five.'].map((speech, index) => ({
  index, speech, display: speech, from: index * 8, to: index * 8 + speech.length, kind: 'paragraph',
  block: [0, 0, 1, 1, 2][index], pauseAfter: [0, 350, 0, 600, 350][index],
}));
const speechOf = (unit: SpokenUnit) => unit.speech;

it('chunks single sentences from the requested index', () => {
  const read = vi.fn((u: SpokenUnit) => u.speech.toUpperCase());
  expect(makeChunks(units, { kind: 'sentence' }, read, 3)).toEqual([
    { units: [3], text: 'FOUR.', starts: [0], pauseAfter: 600 },
    { units: [4], text: 'FIVE.', starts: [0], pauseAfter: 350 },
  ]);
  expect(read.mock.calls).toEqual([[units[3]], [units[4]]]);
  expect(makeChunks([], { kind: 'sentence' }, read)).toEqual([]);
  expect(makeChunks(units, { kind: 'sentence' }, read, units.length)).toEqual([]);
});

it('joins paragraph units within the same block and counts inserted spaces', () => {
  expect(makeChunks(units, { kind: 'paragraph', maxChars: 9 }, speechOf)).toEqual([
    { units: [0, 1], text: 'One. Two.', starts: [0, 5], pauseAfter: 350 },
    { units: [2], text: 'Three.', starts: [0], pauseAfter: 0 },
    { units: [3], text: 'Four.', starts: [0], pauseAfter: 600 },
    { units: [4], text: 'Five.', starts: [0], pauseAfter: 350 },
  ]);
  expect(makeChunks(units, { kind: 'paragraph', maxChars: 100 }, speechOf, 1).map((chunk) => chunk.units)).toEqual([[1], [2, 3], [4]]);
});

it('lets char chunks cross short pauses and budgets the transformed speech', () => {
  const read = (unit: SpokenUnit) => unit.index === 2 ? 'Three, with a longer pronunciation.' : unit.speech;
  expect(makeChunks(units, { kind: 'chars', maxChars: 100 }, speechOf)).toEqual([
    { units: [0, 1, 2, 3], text: 'One. Two. Three. Four.', starts: [0, 5, 10, 17], pauseAfter: 600 },
    { units: [4], text: 'Five.', starts: [0], pauseAfter: 350 },
  ]);
  expect(makeChunks(units, { kind: 'chars', maxChars: 14 }, read, 1)).toEqual([
    { units: [1], text: 'Two.', starts: [0], pauseAfter: 350 },
    { units: [2], text: 'Three, with a longer pronunciation.', starts: [0], pauseAfter: 0 },
    { units: [3], text: 'Four.', starts: [0], pauseAfter: 600 },
    { units: [4], text: 'Five.', starts: [0], pauseAfter: 350 },
  ]);
});
