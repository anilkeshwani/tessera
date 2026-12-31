import { describe, expect, it } from 'vitest';
import { buildHunks, hunkMatches, isText, revertHunk } from '@/features/agent/review/model';

const numbered = (n: number) => Array.from({ length: n }, (_, i) => `line ${i + 1}\n`).join('');
const edit = (text: string, ...at: number[]) => at.reduce((t, n) => t.replace(`line ${n}\n`, `changed ${n}\n`), text);

function random(seed: number) {
  let s = seed;
  return (n: number) => {
    s = (s * 48271) % 2147483647;
    return s % n;
  };
}

function revertAll(before: string, after: string, pick: (n: number) => number): string {
  let text = after;
  for (let step = 0; step < 200; step++) {
    const hunks = buildHunks(before, text);
    if (!hunks.length) return text;
    const hunk = hunks[pick(hunks.length)];
    expect(hunkMatches(text, hunk)).toBe(true);
    text = revertHunk(text, hunk);
  }
  throw new Error('reverting did not converge');
}

describe('buildHunks', () => {
  it('keeps three lines of context at the start, middle and end', () => {
    const before = numbered(40);
    const hunks = buildHunks(before, edit(before, 1, 20, 40));
    expect(hunks.map((h) => [h.newStart, h.newCount])).toEqual([[0, 4], [16, 7], [36, 4]]);
    expect(hunks[1].lines.map((l) => l.kind)).toEqual(['context', 'context', 'context', 'del', 'add', 'context', 'context', 'context']);
    expect(hunks[1].lines[3]).toMatchObject({ oldLine: 20, text: 'line 20\n' });
    expect(hunks[1].lines[4]).toMatchObject({ newLine: 20, text: 'changed 20\n' });
  });

  it('merges hunks whose context touches and no others', () => {
    const before = numbered(40);
    expect(buildHunks(before, edit(before, 10, 17))).toHaveLength(1);
    expect(buildHunks(before, edit(before, 10, 18))).toHaveLength(2);
  });

  it('returns nothing for identical texts', () => {
    expect(buildHunks('', '')).toEqual([]);
    expect(buildHunks('a\r\nb', 'a\r\nb')).toEqual([]);
  });
});

describe('revertHunk', () => {
  it('reverts one hunk and leaves the others', () => {
    const before = numbered(30);
    const after = edit(before, 5, 25);
    expect(revertHunk(after, buildHunks(before, after)[0])).toBe(edit(before, 25));
  });

  it.each([
    ['CRLF', 'a\r\nb\r\nc\r\n', 'a\r\nB\r\nc\r\nd\r\n'],
    ['a change of line endings', 'a\r\nb\r\n', 'a\nb\n'],
    ['a final newline added', 'a\nb', 'a\nb\n'],
    ['a final newline removed', 'a\nb\n', 'a\nb'],
    ['no final newline', 'a\nb\nc', 'a\nx\nc'],
    ['an empty before', '', 'a\nb'],
    ['an empty after', 'a\nb\n', ''],
    ['a lone newline', '\n', ''],
  ])('restores %s byte for byte', (_name, before, after) => {
    expect(revertAll(before, after, () => 0)).toBe(before);
  });

  it('restores generated texts in any order', () => {
    const next = random(7);
    const words = ['', 'a', 'b', 'c', 'long line', 'x\r'];
    const word = () => words[next(words.length)];
    for (let n = 0; n < 60; n++) {
      const lines = Array.from({ length: next(60) }, () => `${word()}${next(30)}`);
      const changed = [...lines];
      for (let e = next(8); e >= 0; e--) changed.splice(next(changed.length + 1), next(4), ...Array.from({ length: next(4) }, word));
      const join = (ls: string[]) => ls.join('\n') + (next(2) ? '\n' : '');
      const before = next(10) ? join(lines) : '';
      const after = next(10) ? join(changed) : '';
      expect(revertAll(before, after, next)).toBe(before);
    }
  });

  it('refuses a hunk that no longer matches', () => {
    const before = numbered(20);
    const [hunk] = buildHunks(before, edit(before, 10));
    expect(hunkMatches(edit(before, 10, 11), hunk)).toBe(false);
    expect(hunkMatches(`new\n${edit(before, 10)}`, hunk)).toBe(false);
    const [emptied] = buildHunks('a\n', '');
    expect(hunkMatches('typed', emptied)).toBe(false);
  });

  it('treats lossy decodes as not text', () => {
    expect(isText('a\r\n')).toBe(true);
    expect(isText('a\0')).toBe(false);
    expect(isText('a\uFFFD')).toBe(false);
  });
});
