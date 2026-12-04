import { describe, expect, it } from 'vitest';
import { CONCORDANCE_LEAD, CONCORDANCE_TAIL, concordanceOf, snippetOf } from '@/features/panes/shared/snippet';

const hitOf = (line: string, word: string): [number, number][] => {
  const i = line.indexOf(word);
  return [[i, i + word.length]];
};

/** No string may end with a high surrogate or start with a low one: that is half a character. */
const whole = (s: string) => !/[\ud800-\udbff]$/.test(s) && !/^[\udc00-\udfff]/.test(s);

describe('concordance lines', () => {
  it('splits a line into left context, hit and right context', () => {
    const line = 'longest radius to a lobe tip. Storm damage is scored 0 to 3 with the scale.';
    const c = concordanceOf(line, hitOf(line, 'Storm damage'));
    expect(c.pre).toBe('longest radius to a lobe tip. ');
    expect(c.hit).toBe('Storm damage');
    expect(c.post).toBe(' is scored 0 to 3 with the scale.');
  });

  it('handles a hit at the start of the line', () => {
    const line = 'Storm damage heaviest at the foot of the south face.';
    const c = concordanceOf(line, hitOf(line, 'Storm damage'));
    expect(c.pre).toBe('');
    expect(c.hit).toBe('Storm damage');
  });

  it('handles a hit at the end of the line', () => {
    const line = 'the index predicts storm damage';
    const c = concordanceOf(line, hitOf(line, 'storm damage'));
    expect(c.hit).toBe('storm damage');
    expect(c.post).toBe('');
  });

  it('keeps more context than the wrapped snippet, cut at the far ends', () => {
    const left = 'word '.repeat(40);
    const right = ' tail'.repeat(60);
    const line = `${left}HIT${right}`;
    const c = concordanceOf(line, hitOf(line, 'HIT'));
    const s = snippetOf(line, hitOf(line, 'HIT'));
    expect(c.pre.length).toBeGreaterThan(s.pre.length);
    expect(c.pre.startsWith('…')).toBe(true);
    expect(c.pre.length).toBeLessThanOrEqual(CONCORDANCE_LEAD + 1);
    expect(c.post.endsWith('…')).toBe(true);
    expect(c.post.length).toBeLessThanOrEqual(CONCORDANCE_TAIL + 1);
  });

  it('never cuts a surrogate pair in half at either end', () => {
    const emoji = '\u{1F30A}';
    for (let pad = 0; pad < 6; pad++) {
      const left = 'x'.repeat(pad) + emoji.repeat(60);
      const right = emoji.repeat(90);
      const line = `${left}tide${right}`;
      const c = concordanceOf(line, hitOf(line, 'tide'));
      expect(c.hit).toBe('tide');
      expect(whole(c.pre.replace(/^…/, ''))).toBe(true);
      expect(whole(c.post.replace(/…$/, ''))).toBe(true);
    }
  });

  it('maps hits through Markdown and multi-byte text', () => {
    const line = '- [[Gezeiten|潮汐]] notes: **Sturmschäden** an der Küste 🌊';
    const c = concordanceOf(line, hitOf(line, 'Sturmschäden'));
    expect(c.pre).toBe('潮汐 notes: ');
    expect(c.hit).toBe('Sturmschäden');
    expect(c.post).toBe(' an der Küste 🌊');
  });

  it('joins words of the query matched side by side into one hit', () => {
    const line = 'Scale for storm damage: 0 intact, then storm again.';
    const c = concordanceOf(line, [[10, 15], [16, 22], [39, 44]]);
    expect(c.pre).toBe('Scale for ');
    expect(c.hit).toBe('storm damage');
    expect(c.post.slice(c.ranges[0][0], c.ranges[0][1])).toBe('storm');
  });

  it('reports later hits on the line as ranges in the right context', () => {
    const line = 'storm then storm again';
    const c = concordanceOf(line, [[0, 5], [11, 16]]);
    expect(c.hit).toBe('storm');
    expect(c.post.slice(c.ranges[0][0], c.ranges[0][1])).toBe('storm');
  });
});
