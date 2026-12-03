import { describe, expect, it } from 'vitest';
import { extractFootnotes } from '@/features/panes/footnotes/extract';

describe('extractFootnotes', () => {
  it('numbers footnotes by first reference and reads definition text', () => {
    const text = 'Text[^b] and named[^a] again[^b].\n\n[^a]: First.\n[^b]: Second\n  continues here.\n';
    const f = extractFootnotes(text);
    expect(f.map((x) => [x.id, x.number, x.text])).toEqual([
      ['b', 1, 'Second continues here.'],
      ['a', 2, 'First.'],
    ]);
    expect(f[0].refs).toHaveLength(2);
    expect(f[0].defStart).toBe(text.indexOf('[^b]:'));
  });

  it('reports orphans and missing definitions', () => {
    const f = extractFootnotes('See[^x] here.\n\n[^y]: Unused.\n');
    expect(f.find((x) => x.id === 'x')).toMatchObject({ missing: true, orphan: false, text: '' });
    expect(f.find((x) => x.id === 'y')).toMatchObject({ orphan: true, missing: false, number: 2 });
  });

  it('reads inline footnotes and skips code', () => {
    const f = extractFootnotes('Inline.^[Quick note here] and `code[^z]` and\n```\n[^q]\n```\n');
    expect(f).toHaveLength(1);
    expect(f[0]).toMatchObject({ inline: true, text: 'Quick note here' });
  });

  it('returns nothing for a note without footnotes', () => {
    expect(extractFootnotes('# Title\n\nJust text.')).toEqual([]);
  });
});
