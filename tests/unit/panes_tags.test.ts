import { describe, expect, it } from 'vitest';
import { buildTagTree, flatTags, isValidTagName, rewriteTagInText, visibleRows } from '@/features/panes/tags/tagLogic';

const counts = new Map([['#work', 5], ['#work/meeting', 3], ['#work/review', 1], ['#home', 2], ['#a/b/c', 1]]);

describe('tag tree', () => {
  it('nests tags and creates missing ancestors', () => {
    const t = buildTagTree(counts);
    expect(t.map((n) => n.name)).toEqual(['a', 'home', 'work']);
    const a = t[0];
    expect(a.children[0].name).toBe('b');
    expect(a.children[0].children[0].full).toBe('#a/b/c');
    expect(a.count).toBe(1);
  });

  it('sorts by count', () => {
    expect(buildTagTree(counts, 'count-desc').map((n) => n.name)[0]).toBe('work');
    expect(buildTagTree(counts, 'count-desc')[2].name).toBe('a');
    expect(buildTagTree(counts, 'name-desc').map((n) => n.name)).toEqual(['work', 'home', 'a']);
  });

  it('lists flat tags', () => {
    expect(flatTags(counts).map((n) => n.full)).toContain('#a/b/c');
  });

  it('computes visible rows with expansion and filter', () => {
    const t = buildTagTree(counts);
    expect(visibleRows(t, new Set()).map((r) => r.node.full)).toEqual(['#a', '#home', '#work']);
    expect(visibleRows(t, new Set(['#work'])).map((r) => r.node.full)).toEqual(['#a', '#home', '#work', '#work/meeting', '#work/review']);
    const f = visibleRows(t, new Set(), 'meet');
    expect(f.map((r) => r.node.full)).toEqual(['#work', '#work/meeting']);
    expect(f[1].depth).toBe(1);
  });

  it('validates tag names', () => {
    expect(isValidTagName('#work/meeting')).toBe(true);
    expect(isValidTagName('2024')).toBe(false);
    expect(isValidTagName('has space')).toBe(false);
    expect(isValidTagName('a//b')).toBe(false);
    expect(isValidTagName('')).toBe(false);
  });
});

describe('rewriteTagInText', () => {
  it('renames inline tags and nested children, case-insensitively', () => {
    const r = rewriteTagInText('A #Work and #work/meeting and #workshop\n', '#work', '#job');
    expect(r.text).toBe('A #job and #job/meeting and #workshop\n');
    expect(r.changed).toBe(2);
  });

  it('leaves code and headings alone', () => {
    const text = '# Heading\n\n`#work` and\n```\n#work\n```\n#work\n';
    const r = rewriteTagInText(text, 'work', 'job');
    expect(r.text).toBe('# Heading\n\n`#work` and\n```\n#work\n```\n#job\n');
    expect(r.changed).toBe(1);
  });

  it('rewrites frontmatter tag lists and keeps the body', () => {
    const text = '---\ntitle: T\ntags:\n  - work\n  - work/meeting\n  - other\n---\nBody #work\n';
    const r = rewriteTagInText(text, 'work', 'job');
    expect(r.text).toContain('- job');
    expect(r.text).toContain('- job/meeting');
    expect(r.text).toContain('- other');
    expect(r.text.endsWith('---\nBody #job\n')).toBe(true);
    expect(r.changed).toBe(3);
  });

  it('rewrites a comma separated frontmatter string and dedupes merges', () => {
    const r = rewriteTagInText('---\ntags: [work, job]\n---\n', 'work', 'job');
    expect(r.text).toContain('tags:');
    expect((r.text.match(/job/g) ?? []).length).toBe(1);
  });

  it('does nothing when the tag is absent', () => {
    const text = '---\ntags: [x]\n---\nhello #y\n';
    expect(rewriteTagInText(text, 'work', 'job')).toEqual({ text, changed: 0 });
  });

  it('merges into an existing tag', () => {
    expect(rewriteTagInText('#a #b', 'a', 'b').text).toBe('#b #b');
  });
});
