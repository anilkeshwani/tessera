import { Text } from '@codemirror/state';
import { describe, expect, it } from 'vitest';
import { diffLines, splitLines } from '@/features/git/gutter/lineDiff';
import { hunkPatch, revertReplacement } from '@/features/git/gutter/hunkOps';

const base = ['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight'];

function revertAll(baseLines: string[], newLines: string[]): string {
  // Reverts hunks from the last to the first so earlier offsets stay valid.
  let doc = Text.of(newLines);
  for (const h of diffLines(baseLines, newLines).reverse()) {
    const r = revertReplacement(doc, baseLines, h);
    doc = doc.replace(r.from, r.to, Text.of(r.insert.split('\n')));
  }
  return doc.toString();
}

describe('revertReplacement', () => {
  it.each([
    ['modified', base.map((l) => (l === 'three' ? 'THREE' : l))],
    ['added in the middle', [...base.slice(0, 4), 'extra', 'more', ...base.slice(4)]],
    ['added at the end', [...base, 'nine']],
    ['added at the start', ['zero', ...base]],
    ['deleted in the middle', base.filter((l) => l !== 'four' && l !== 'five')],
    ['deleted at the end', base.slice(0, 6)],
    ['deleted at the start', base.slice(2)],
    ['several hunks', ['ONE', ...base.slice(1, 4), ...base.slice(5), 'nine']],
  ])('restores the base text after a %s change', (_name, edited) => {
    expect(revertAll(base, edited)).toBe(base.join('\n'));
  });
});

describe('hunkPatch', () => {
  it('writes a hunk with three lines of context from the index side', () => {
    const edited = base.map((l) => (l === 'five' ? 'FIVE' : l));
    const [h] = diffLines(base, edited);
    expect(hunkPatch('notes/a.md', base, edited, h)).toBe(
      [
        'diff --git a/notes/a.md b/notes/a.md',
        '--- a/notes/a.md',
        '+++ b/notes/a.md',
        '@@ -2,7 +2,7 @@',
        ' two',
        ' three',
        ' four',
        '-five',
        '+FIVE',
        ' six',
        ' seven',
        ' eight',
        '',
      ].join('\n'),
    );
  });

  it('clips context at the file edges and counts an insertion', () => {
    const edited = ['zero', ...base];
    const [h] = diffLines(base, edited);
    const lines = hunkPatch('a.md', base, edited, h).split('\n');
    expect(lines[3]).toBe('@@ -1,3 +1,4 @@');
    expect(lines.slice(4, 8)).toEqual(['+zero', ' one', ' two', ' three']);
  });

  it('uses the zero-length convention for an insertion into an empty file', () => {
    const lines = hunkPatch('a.md', [], ['x'], { oldStart: 0, oldCount: 0, newStart: 0, newCount: 1 }).split('\n');
    expect(lines[3]).toBe('@@ -0,0 +0,1 @@');
    expect(splitLines('x\n')).toEqual(['x']);
  });
});
