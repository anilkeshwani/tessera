import { describe, expect, it } from 'vitest';
import { concordanceOf, snippetOf } from '@/features/panes/shared/snippet';

describe('concordance context footnotes', () => {
  const line = 'The pool salinity rises as the water warms.[^sample] Next.';
  const start = line.indexOf('salinity');

  it('drops footnote references from the context', () => {
    const s = concordanceOf(line, [[start, start + 8]]);
    expect(s.post).toBe(' rises as the water warms. Next.');
  });

  it('keeps them in the standard snippet', () => {
    expect(snippetOf(line, [[start, start + 8]]).post).toContain('[^sample]');
  });
});
