import { describe, expect, it } from 'vitest';
import { applyDiff } from '@/features/agent/patchApply';

describe('applying a unified diff', () => {
  const text = 'a\nb\nc\nb\nd\n';
  it.each([
    ['one line', '@@ -3 +3 @@\n-c\n+C', 'a\nb\nC\nb\nd\n'],
    ['two hunks', '--- a\n+++ b\n@@ -1,2 +1,2 @@\n-a\n+A\n b\n@@ -4,2 +4,3 @@ heading\n b\n+x\n d\n', 'A\nb\nc\nb\nx\nd\n'],
    ['an insertion after a line', '@@ -1,0 +2,1 @@\n+new', 'a\nnew\nb\nc\nb\nd\n'],
    ['a shifted hunk that fits one place', '@@ -9 +9 @@\n-c\n+C', 'a\nb\nC\nb\nd\n'],
    ['a hunk without numbers', '@@\n c\n-b\n', 'a\nb\nc\nd\n'],
    ['content that looks like a header', '@@ -1 +1,2 @@\n-a\n+-- x\n+++ y\n\\ No newline at end of file', '-- x\n++ y\nb\nc\nb\nd\n'],
  ])('applies %s', (_, diff, expected) => expect(applyDiff(diff, text)).toBe(expected));

  it.each(['', 'no hunk', '@@ -9 +9 @@\n-b\n+B', '@@ -1 +1 @@\n-z\n+Z', '@@ -1,3 +1 @@\n-a\n+A', '@@\n+x', '@@ -1 +1 @@\n?a'])('gives up on %j', (diff) => expect(applyDiff(diff, text)).toBeNull());

  it.each([
    ['overlapping hunks', 'a\nb', '@@ -1 +1 @@\n-a\n+b\n@@ -1 +1 @@\n-b\n+c'],
    ['hunks out of order', 'a\nb\nc', '@@ -3 +3 @@\n-c\n+C\n@@ -1 +1 @@\n-a\n+A'],
    ['ranges out of order that fit in order', 'a\nb\nc', '@@ -3 +3 @@\n-a\n+A\n@@ -1 +1 @@\n-c\n+C'],
    ['old lines in two places, one of them named', text, '@@ -2 +2 @@\n-b\n+B'],
    ['a range before the first line', 'a', '@@ -0,1 +1 @@\n-a\n+b'],
    ['an insertion past the end', 'a', '@@ -5,0 +6 @@\n+b'],
    ['an insertion beside a shifted hunk', 'a\nb\nc', '@@ -1,0 +2 @@\n+x\n@@ -9 +10 @@\n-c\n+C'],
  ])('gives up on %s', (_, current, diff) => expect(applyDiff(diff, current)).toBeNull());

  it('gives up in time on lines that repeat', () => {
    const start = performance.now();
    expect(applyDiff(`@@ -1,20001 +0,0 @@\n${'-a\n'.repeat(20_000)}-b\n`, 'a\n'.repeat(100_000))).toBeNull();
    expect(performance.now() - start).toBeLessThan(1000);
  });
});
