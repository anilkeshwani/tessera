import { describe, expect, it } from 'vitest';
import { collapseContext, diffStats, lineDiff } from '@/features/workflow/recovery/lineDiff';
import { memoryKv, parseSnapshotKey, SnapshotStore, snapshotKey } from '@/features/workflow/recovery/snapshotStore';

const apply = (ops: ReturnType<typeof lineDiff>, side: 'old' | 'new') =>
  ops.filter((o) => o.kind === 'equal' || o.kind === (side === 'old' ? 'del' : 'add')).map((o) => o.text);

describe('lineDiff', () => {
  it('reports equal text as all equal', () => {
    const ops = lineDiff('a\nb', 'a\nb');
    expect(ops.every((o) => o.kind === 'equal')).toBe(true);
    expect(diffStats(ops)).toEqual({ added: 0, removed: 0 });
  });
  it('handles empty sides', () => {
    expect(lineDiff('', 'a\nb').map((o) => o.kind)).toEqual(['add', 'add']);
    expect(lineDiff('a', '').map((o) => o.kind)).toEqual(['del']);
    expect(lineDiff('', '')).toEqual([]);
  });
  it('finds a minimal edit script', () => {
    const ops = lineDiff('a\nb\nc\nd', 'a\nx\nc\nd\ne');
    expect(diffStats(ops)).toEqual({ added: 2, removed: 1 });
    expect(ops.find((o) => o.kind === 'del')).toMatchObject({ text: 'b', oldLine: 2 });
    expect(ops.find((o) => o.text === 'e')).toMatchObject({ kind: 'add', newLine: 5 });
  });
  it('reconstructs both sides for random inputs', () => {
    let seed = 7;
    const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
    for (let t = 0; t < 200; t++) {
      const gen = () => Array.from({ length: Math.floor(rnd() * 15) }, () => 'abcde'[Math.floor(rnd() * 5)]);
      const a = gen();
      const b = gen();
      const ops = lineDiff(a.join('\n'), b.join('\n'));
      expect(apply(ops, 'old')).toEqual(a);
      expect(apply(ops, 'new')).toEqual(b);
    }
  });
  it('is minimal against an LCS length', () => {
    const lcs = (a: string[], b: string[]) => {
      const t = Array.from({ length: a.length + 1 }, () => new Array(b.length + 1).fill(0));
      for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) t[i][j] = a[i - 1] === b[j - 1] ? t[i - 1][j - 1] + 1 : Math.max(t[i - 1][j], t[i][j - 1]);
      return t[a.length][b.length];
    };
    const a = 'x a b c a b b a y'.split(' ');
    const b = 'c b a b a c'.split(' ');
    const s = diffStats(lineDiff(a.join('\n'), b.join('\n')));
    expect(s.removed).toBe(a.length - lcs(a, b));
    expect(s.added).toBe(b.length - lcs(a, b));
  });
  it('falls back for very large unrelated inputs', () => {
    const a = Array.from({ length: 3000 }, (_, i) => `a${i}`).join('\n');
    const b = Array.from({ length: 3000 }, (_, i) => `b${i}`).join('\n');
    const ops = lineDiff(a, b);
    expect(diffStats(ops)).toEqual({ added: 3000, removed: 3000 });
  });
  it('collapses long unchanged runs', () => {
    const base = Array.from({ length: 30 }, (_, i) => `l${i}`);
    const changed = [...base];
    changed[15] = 'X';
    const view = collapseContext(lineDiff(base.join('\n'), changed.join('\n')), 2);
    expect(view.filter((v) => v === null)).toHaveLength(2);
    expect(view.filter((v) => v && v.kind !== 'equal')).toHaveLength(2);
  });
});

describe('SnapshotStore', () => {
  const opts = { intervalMs: 300_000, keepDays: 7 };
  const DAY = 86_400_000;
  it('keeps one snapshot per interval and skips identical text', async () => {
    const s = new SnapshotStore(memoryKv());
    expect(await s.record('a.md', 'one', 1_000_000, opts)).toBe(true);
    expect(await s.record('a.md', 'two', 1_100_000, opts)).toBe(false);
    expect(await s.record('a.md', 'one', 1_400_000, opts)).toBe(false);
    expect(await s.record('a.md', 'three', 1_400_000, opts)).toBe(true);
    expect((await s.history('a.md')).map((m) => m.ts)).toEqual([1_400_000, 1_000_000]);
    expect((await s.get('a.md', 1_000_000))?.text).toBe('one');
  });
  it('resumes interval tracking from stored keys', async () => {
    const kv = memoryKv();
    await new SnapshotStore(kv).record('a.md', 'x', 5_000_000, opts);
    const again = new SnapshotStore(kv);
    expect(await again.record('a.md', 'y', 5_100_000, opts)).toBe(false);
  });
  it('prunes by age and lists paths newest first', async () => {
    const s = new SnapshotStore(memoryKv());
    const now = 100 * DAY;
    await s.record('old.md', 'x', now - 8 * DAY, opts);
    await s.record('new.md', 'y', now - 1 * DAY, opts);
    await s.record('new.md', 'z', now - 0.5 * DAY, opts);
    expect(await s.prune(now, 7)).toBe(1);
    expect((await s.paths()).map((p) => p.path)).toEqual(['new.md']);
    expect(await s.history('new.md')).toHaveLength(2);
  });
  it('renames and clears', async () => {
    const s = new SnapshotStore(memoryKv());
    await s.record('a.md', 'x', 1_000_000, opts);
    await s.rename('a.md', 'b.md');
    expect(await s.history('a.md')).toEqual([]);
    expect((await s.get('b.md', 1_000_000))?.path).toBe('b.md');
    await s.clear();
    expect(await s.paths()).toEqual([]);
  });
  it('round-trips keys', () => {
    expect(parseSnapshotKey(snapshotKey('dir/a.md', 123))).toEqual({ path: 'dir/a.md', ts: 123 });
    expect(parseSnapshotKey('nokey')).toBeNull();
  });
});
