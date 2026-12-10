import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { normalizeForSpeech } from '@/features/readAloud/text/normalize';
import { prepareNote } from '@/features/readAloud/text/prepare';

function words(text: string): string[] {
  return (text.toLowerCase().replace(/[-\u2010-\u2015]/g, ' ').replace(/\p{P}/gu, '')
    .match(/[\p{L}\p{N}\p{M}]+/gu) ?? []).filter((word) => word !== 'and');
}

type Difference = { at: number; reference: string[]; speech: string[] };

function wordDifferences(reference: string[], speech: string[]): Difference[] {
  const shared = Array.from({ length: reference.length + 1 }, () => new Uint32Array(speech.length + 1));
  for (let i = reference.length - 1; i >= 0; i--) {
    for (let j = speech.length - 1; j >= 0; j--) {
      shared[i][j] = reference[i] === speech[j] ? 1 + shared[i + 1][j + 1] : Math.max(shared[i + 1][j], shared[i][j + 1]);
    }
  }

  const differences: Difference[] = [];
  let change: Difference | undefined;
  let i = 0;
  let j = 0;
  while (i < reference.length || j < speech.length) {
    if (i < reference.length && reference[i] === speech[j]) {
      change = undefined;
      i++;
      j++;
      continue;
    }
    if (!change) {
      change = { at: i, reference: [], speech: [] };
      differences.push(change);
    }
    if (j === speech.length || (i < reference.length && shared[i + 1][j] >= shared[i][j + 1])) {
      change.reference.push(reference[i++]);
    } else {
      change.speech.push(speech[j++]);
    }
  }
  return differences;
}

const fixtures = [
  {
    name: '02_company_briefing',
    allowance: 5,
    styles: [
      { after: 'dollars annual recurring revenue', reference: 'a r r', speech: '' },
      { after: 'of three mergers acquisitions', reference: 'm a', speech: '' },
    ],
  },
  { name: '03_meeting_brief', allowance: 0, styles: [] },
  {
    name: '05_stress_set',
    allowance: 3,
    styles: [{ after: 'matters a lot a', reference: 'url', speech: 'u r l' }],
  },
];

it.each(fixtures)('matches the speech reference for $name', ({ name, allowance, styles }) => {
  const fixture = (suffix: string) => readFileSync(new URL(`../fixtures/readAloud/normalize/${name}${suffix}.txt`, import.meta.url), 'utf8');
  const units = prepareNote(fixture(''));
  const speech = words(units.map((unit) => normalizeForSpeech(unit.speech)).join(' '));
  const reference = words(fixture('_reference'));
  const differences = wordDifferences(reference, speech);
  let styleWords = 0;
  for (const diff of differences) {
    const change = {
      after: reference.slice(Math.max(0, diff.at - 4), diff.at).join(' '),
      reference: diff.reference.join(' '),
      speech: diff.speech.join(' '),
    };
    expect(styles).toContainEqual(change);
    styleWords += Math.max(diff.reference.length, diff.speech.length);
  }
  expect(styleWords).toBeLessThanOrEqual(allowance);
});
