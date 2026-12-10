import { budgetMs } from '../timingBudget';
import { describe, expect, it } from 'vitest';
import { diffLines, merge3, splitLines } from '../../src/core/sync/diff3';
import { mergeFile } from '../../src/core/sync/merge';
import { conflictPath, isBinary, isConflictCopy, isMergeableText } from '../../src/core/sync/paths';

const enc = (s: string) => new TextEncoder().encode(s);
const dec = (b: Uint8Array | null) => (b ? new TextDecoder().decode(b) : null);
const lines = (...xs: string[]) => xs.map((x) => x + '\n').join('');

describe('diffLines', () => {
  it('reconstructs the target from hunks', () => {
    const a = splitLines(lines('a', 'b', 'c', 'd', 'e'));
    const b = splitLines(lines('a', 'x', 'c', 'd', 'y', 'e', 'z'));
    const hunks = diffLines(a, b);
    const out: string[] = [];
    let p = 0;
    for (const h of hunks) {
      out.push(...a.slice(p, h.aStart), ...b.slice(h.bStart, h.bEnd));
      p = h.aEnd;
    }
    out.push(...a.slice(p));
    expect(out.join('')).toBe(b.join(''));
    expect(hunks).toEqual([
      { aStart: 1, aEnd: 2, bStart: 1, bEnd: 2 },
      { aStart: 4, aEnd: 4, bStart: 4, bEnd: 5 },
      { aStart: 5, aEnd: 5, bStart: 6, bEnd: 7 },
    ]);
  });

  it('handles empty inputs and identical inputs', () => {
    expect(diffLines([], [])).toEqual([]);
    expect(diffLines(['a\n'], ['a\n'])).toEqual([]);
    expect(diffLines([], ['a\n'])).toEqual([{ aStart: 0, aEnd: 0, bStart: 0, bEnd: 1 }]);
    expect(diffLines(['a\n'], [])).toEqual([{ aStart: 0, aEnd: 1, bStart: 0, bEnd: 0 }]);
  });

  it('stays fast on large notes', () => {
    const a = Array.from({ length: 20000 }, (_, i) => `line ${i}\n`);
    const b = a.map((l, i) => (i % 500 === 0 ? `changed ${i}\n` : l));
    const t = performance.now();
    expect(diffLines(a, b)).toHaveLength(40);
    expect(performance.now() - t).toBeLessThan(budgetMs(2000));
  });
});

describe('merge3', () => {
  const base = lines('one', 'two', 'three', 'four', 'five');

  it('takes the only changed side', () => {
    expect(merge3(base, base, 'x')).toEqual({ clean: true, text: 'x' });
    expect(merge3(base, 'y', base)).toEqual({ clean: true, text: 'y' });
    expect(merge3(base, 'same', 'same')).toEqual({ clean: true, text: 'same' });
  });

  it('combines edits to separate lines, including adjacent ones', () => {
    const r = merge3(base, lines('ONE', 'two', 'three', 'four', 'five'), lines('one', 'two', 'three', 'four', 'FIVE'));
    expect(r).toEqual({ clean: true, text: lines('ONE', 'two', 'three', 'four', 'FIVE') });
    const adj = merge3(base, lines('one', 'TWO', 'three', 'four', 'five'), lines('one', 'two', 'THREE', 'four', 'five'));
    expect(adj).toEqual({ clean: true, text: lines('one', 'TWO', 'THREE', 'four', 'five') });
  });

  it('combines insertions at different places and a deletion elsewhere', () => {
    const r = merge3(base, lines('zero', 'one', 'two', 'three', 'four', 'five'), lines('one', 'two', 'four', 'five', 'six'));
    expect(r).toEqual({ clean: true, text: lines('zero', 'one', 'two', 'four', 'five', 'six') });
  });

  it('accepts identical changes made on both sides', () => {
    const both = lines('one', 'two', 'THREE', 'four', 'five');
    expect(merge3(base, both + 'extra\n', both)).toEqual({ clean: true, text: both + 'extra\n' });
  });

  it('reports overlapping edits as a conflict', () => {
    expect(merge3(base, lines('one', 'two', 'mine', 'four', 'five'), lines('one', 'two', 'theirs', 'four', 'five'))).toEqual({ clean: false, conflicts: 1 });
  });

  it('reports two insertions at the same point as a conflict', () => {
    expect(merge3(base, base + 'a\n', base + 'b\n').clean).toBe(false);
  });

  it('reports an edit that overlaps a deletion as a conflict', () => {
    expect(merge3(base, lines('one', 'five'), lines('one', 'two', 'THREE', 'four', 'five')).clean).toBe(false);
  });

  it('treats a missing final newline as a change of the last line', () => {
    const r = merge3('a\nb', 'A\nb', 'a\nb\n');
    expect(r).toEqual({ clean: true, text: 'A\nb\n' });
  });

  it('keeps CRLF line endings byte for byte', () => {
    const b = 'a\r\nb\r\nc\r\n';
    expect(merge3(b, 'A\r\nb\r\nc\r\n', 'a\r\nb\r\nC\r\n')).toEqual({ clean: true, text: 'A\r\nb\r\nC\r\n' });
  });

  it('merges two independent edits to frontmatter and body', () => {
    const note = lines('---', 'tags: [a]', '---', '', '# Title', '', 'Body text.');
    const ours = note.replace('tags: [a]', 'tags: [a, b]');
    const theirs = note.replace('Body text.', 'Body text, revised.');
    expect(merge3(note, ours, theirs)).toEqual({ clean: true, text: ours.replace('Body text.', 'Body text, revised.') });
  });
});

describe('mergeFile', () => {
  const base = enc(lines('a', 'b', 'c'));

  it('keeps the edit when the other side deleted (both directions)', () => {
    expect(mergeFile('n.md', base, null, enc('edited'))).toMatchObject({ kind: 'take', how: 'theirs' });
    expect(mergeFile('n.md', base, enc('edited'), null)).toMatchObject({ kind: 'take', how: 'ours' });
  });

  it('deletes when one side deleted and the other left it alone', () => {
    expect(mergeFile('n.md', base, null, base)).toEqual({ kind: 'take', data: null, how: 'ours' });
    expect(mergeFile('n.md', base, base, null)).toEqual({ kind: 'take', data: null, how: 'theirs' });
  });

  it('line-merges Markdown and keeps both on overlap', () => {
    const m = mergeFile('n.md', base, enc(lines('A', 'b', 'c')), enc(lines('a', 'b', 'C')));
    expect(m.kind === 'take' && dec(m.data)).toBe(lines('A', 'b', 'C'));
    const c = mergeFile('n.md', base, enc(lines('a', 'X', 'c')), enc(lines('a', 'Y', 'c')));
    expect(c).toMatchObject({ kind: 'conflict', reason: 'overlap' });
    if (c.kind === 'conflict') {
      expect(dec(c.keep)).toBe(lines('a', 'X', 'c'));
      expect(dec(c.copy)).toBe(lines('a', 'Y', 'c'));
    }
  });

  it('keeps both versions of a binary file and of files added on both sides', () => {
    const png = (n: number) => new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0, n]);
    expect(mergeFile('i.png', png(1), png(2), png(3))).toMatchObject({ kind: 'conflict', reason: 'binary' });
    expect(mergeFile('n.md', null, enc('mine\n'), enc('theirs\n'))).toMatchObject({ kind: 'conflict', reason: 'add-add' });
    expect(mergeFile('n.md', null, enc('same\n'), enc('same\n'))).toMatchObject({ kind: 'take', how: 'ours' });
  });

  it('does not line-merge text that is not valid UTF-8', () => {
    const bad = new Uint8Array([0x61, 0xff, 0x0a]);
    expect(mergeFile('n.md', enc('a\n'), bad, enc('b\n'))).toMatchObject({ kind: 'conflict', reason: 'binary' });
  });
});

describe('conflict copies', () => {
  const when = new Date(2026, 11, 3, 14, 5);

  it('names the copy after the other device and the time', () => {
    expect(conflictPath('Folder/Note.md', 'Phone', when, () => false)).toBe('Folder/Note (conflict from Phone 2026-12-03 1405).md');
    expect(conflictPath('README', 'Mac', when, () => false)).toBe('README (conflict from Mac 2026-12-03 1405)');
    expect(conflictPath('a.b/c.tar.gz', 'X', when, () => false)).toBe('a.b/c.tar (conflict from X 2026-12-03 1405).gz');
  });

  it('adds a counter when the name is taken and strips unsafe characters from the device name', () => {
    const taken = new Set(['Note (conflict from Phone 2026-12-03 1405).md']);
    expect(conflictPath('Note.md', 'Phone', when, (p) => taken.has(p))).toBe('Note (conflict from Phone 2026-12-03 1405) 2.md');
    expect(conflictPath('Note.md', 'a/b:c[d]', when, () => false)).toBe('Note (conflict from a b c d 2026-12-03 1405).md');
    expect(conflictPath('Note.md', '', when, () => false)).toBe('Note (conflict from another device 2026-12-03 1405).md');
  });

  it('recognizes its own names', () => {
    expect(isConflictCopy('x/Note (conflict from Phone 2026-12-03 1405).md')).toBe(true);
    expect(isConflictCopy('Note (conflict from Phone 2026-12-03 1405) 2.md')).toBe(true);
    expect(isConflictCopy('Note (draft).md')).toBe(false);
  });
});

describe('content classification', () => {
  it('detects binary data and mergeable extensions', () => {
    expect(isBinary(enc('plain text'))).toBe(false);
    expect(isBinary(new Uint8Array([1, 0, 2]))).toBe(true);
    expect(isMergeableText('a/b.md')).toBe(true);
    expect(isMergeableText('a/b.canvas')).toBe(true);
    expect(isMergeableText('a/b.png')).toBe(false);
    expect(isMergeableText('a.d/README')).toBe(false);
  });
});
