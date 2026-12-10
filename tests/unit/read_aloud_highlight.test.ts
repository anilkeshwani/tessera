import { describe, expect, it } from 'vitest';
import { locateSentence } from '@/features/readAloud/ui/highlight';

const find = (hay: string, needle: string, near = 0) => {
  const r = locateSentence(hay, needle, near);
  return r ? hay.slice(r.from, r.to) : null;
};

describe('locateSentence', () => {
  it('finds the sentence with its closing punctuation', () => {
    expect(find('Intro here. A rival launched a cheaper arm. Next.', 'A rival launched a cheaper arm.')).toBe('A rival launched a cheaper arm.');
    expect(find('She said "go now!" Then left.', 'She said "go now!"')).toBe('She said "go now!"');
  });

  it('ignores case, accents and markup differences', () => {
    expect(find('Café opens at 9 — really.', 'cafe opens at 9 really.')).toBe('Café opens at 9 — really.');
  });

  it('spans extras the source lacks, such as footnote numbers', () => {
    expect(find('Revenue grew sharply in the third quarter1 according to filings. Next.', 'Revenue grew sharply in the third quarter according to filings.')).toBe(
      'Revenue grew sharply in the third quarter1 according to filings.',
    );
  });

  it('prefers the occurrence nearest the expected position', () => {
    const hay = 'Yes. Middle text here. Yes.';
    const r = locateSentence(hay, 'Yes.', 1)!;
    expect(r.from).toBe(hay.lastIndexOf('Yes'));
  });

  it('returns null when nothing matches', () => {
    expect(locateSentence('Something else entirely.', 'Unrelated words appear')).toBeNull();
  });
});
