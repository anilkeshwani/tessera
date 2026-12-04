import { describe, expect, it } from 'vitest';
import { headingAtLine, moveSection, outlineNodes, siblingIndex, subtreeEnd, visibleOutline } from '@/features/panes/outline/section';

const doc = '# One\ntext one\n\n## One.a\nsub\n\n# Two\ntext two\n\n# Three\ntext three\n';

describe('moveSection', () => {
  it('moves a section after another', () => {
    const out = moveSection(doc, 0, 3, 'after')!;
    expect(out).toBe('# Two\ntext two\n\n# Three\ntext three\n# One\ntext one\n\n## One.a\nsub\n\n');
  });

  it('moves a section before another, with its children', () => {
    const out = moveSection(doc, 3, 0, 'before')!;
    expect(out.startsWith('# Three\ntext three\n# One')).toBe(true);
    expect(out).toContain('## One.a\nsub');
    expect(out.length).toBe(doc.length);
  });

  it('refuses to drop a section into itself or onto the same place', () => {
    expect(moveSection(doc, 0, 1, 'after')).toBeNull();
    expect(moveSection(doc, 0, 0, 'before')).toBeNull();
    expect(moveSection(doc, 0, 1, 'before')).toBeNull();
    expect(moveSection(doc, 1, 1, 'after')).toBeNull();
  });

  it('moves a child section among its siblings', () => {
    const d = '# P\n## a\nA\n## b\nB\n';
    expect(moveSection(d, 1, 2, 'after')).toBe('# P\n## b\nB\n## a\nA\n');
    expect(moveSection(d, 2, 1, 'before')).toBe('# P\n## b\nB\n## a\nA\n');
  });

  it('keeps all text when the file has no trailing newline', () => {
    const d = '# a\nA\n# b\nB';
    const out = moveSection(d, 1, 0, 'before')!;
    expect(out).toBe('# b\nB\n# a\nA');
    expect(moveSection(d, 0, 1, 'after')).toBe('# b\nB\n# a\nA');
  });

  it('preserves frontmatter and preamble', () => {
    const d = '---\nx: 1\n---\nintro\n# a\nA\n# b\nB\n';
    expect(moveSection(d, 0, 1, 'after')).toBe('---\nx: 1\n---\nintro\n# b\nB\n# a\nA\n');
  });

  it('ignores heading-like lines in code blocks', () => {
    const d = '# a\n```\n# not\n```\n# b\nB\n';
    expect(moveSection(d, 0, 1, 'after')).toBe('# b\nB\n# a\n```\n# not\n```\n');
  });
});

describe('siblingIndex', () => {
  const h = (level: number) => ({ heading: 'x', level, pos: { start: 0, end: 0, line: 0 } });
  const hs = [h(1), h(2), h(3), h(2), h(1), h(2)];
  it('finds siblings under the same parent only', () => {
    expect(siblingIndex(hs, 1, 1)).toBe(3);
    expect(siblingIndex(hs, 3, -1)).toBe(1);
    expect(siblingIndex(hs, 3, 1)).toBeNull();
    expect(siblingIndex(hs, 5, -1)).toBeNull();
    expect(siblingIndex(hs, 0, 1)).toBe(4);
    expect(siblingIndex(hs, 2, 1)).toBeNull();
  });
});

describe('outline helpers', () => {
  const h = (level: number, heading: string, line: number) => ({ heading, level, pos: { start: 0, end: 0, line } });
  const hs = [h(1, 'A', 0), h(2, 'B', 2), h(3, 'C', 4), h(2, 'B', 6), h(1, 'D', 8)];

  it('builds nodes with depth, children and unique keys', () => {
    const n = outlineNodes(hs);
    expect(n.map((x) => x.depth)).toEqual([0, 1, 2, 1, 0]);
    expect(n.map((x) => x.hasChildren)).toEqual([true, true, false, false, false]);
    expect(n[1].key).not.toBe(n[3].key);
  });

  it('nests by relative depth when levels skip', () => {
    const n = outlineNodes([h(1, 'A', 0), h(3, 'C', 1), h(2, 'B', 2)]);
    expect(n.map((x) => x.depth)).toEqual([0, 1, 1]);
  });

  it('hides collapsed subtrees', () => {
    const n = outlineNodes(hs);
    expect(visibleOutline(n, new Set([n[0].key]), '').map((x) => x.heading)).toEqual(['A', 'D']);
    expect(visibleOutline(n, new Set([n[1].key]), '').map((x) => x.index)).toEqual([0, 1, 3, 4]);
  });

  it('filters with ancestors and ignores collapse state', () => {
    const n = outlineNodes(hs);
    expect(visibleOutline(n, new Set([n[0].key]), 'c').map((x) => x.heading)).toEqual(['A', 'B', 'C']);
  });

  it('finds the subtree end and the heading at a line', () => {
    expect(subtreeEnd(hs, 0)).toBe(3);
    expect(subtreeEnd(hs, 2)).toBe(2);
    expect(headingAtLine(hs, 0)).toBe(0);
    expect(headingAtLine(hs, 5)).toBe(2);
    expect(headingAtLine(hs, 100)).toBe(4);
    expect(headingAtLine([h(1, 'A', 3)], 1)).toBe(-1);
  });
});

describe('heading labels and renaming', () => {
  it('shows inline math as plain text', async () => {
    const { headingLabel } = await import('@/features/panes/outline/headingText');
    expect(headingLabel('Gradient of $\\mathbf{x}_{i}$ and $\\alpha^2$')).toBe('Gradient of xᵢ and α²');
    expect(headingLabel('**Bold** and [[Note|alias]] and `code`')).toBe('Bold and alias and code');
    expect(headingLabel('Cost is $\\frac{a}{b}$ per $\\text{unit}$')).toBe('Cost is a/b per unit');
    expect(headingLabel('Plain heading')).toBe('Plain heading');
  });

  it('rewrites only the heading text', async () => {
    const { renameHeadingInText } = await import('@/features/panes/outline/headingText');
    const text = 'intro\n\n## Old name ##\nbody\n\nSetext\n======\n';
    expect(renameHeadingInText(text, 0, 'New name')).toBe('intro\n\n## New name ##\nbody\n\nSetext\n======\n');
    expect(renameHeadingInText(text, 1, 'Other')).toBe('intro\n\n## Old name ##\nbody\n\nOther\n======\n');
    expect(renameHeadingInText(text, 0, '   ')).toBeNull();
    expect(renameHeadingInText(text, 5, 'x')).toBeNull();
  });

  it('points wikilinks and Markdown links at the new heading', async () => {
    const { headingLinkEdits, applyLinkEdits } = await import('@/features/panes/outline/headingText');
    const { parseMarkdown } = await import('@/core/metadata/parse');
    const src = 'See [[Note#Old name]] and [[Note#old NAME#Sub|alias]] and ![[Note#Old name]] and [x](Note.md#Old%20name) and [[Note#Other]].';
    const out = applyLinkEdits(src, headingLinkEdits(src, [...parseMarkdown(src).links, ...parseMarkdown(src).embeds], 'Old name', 'New name'));
    expect(out).toBe('See [[Note#New name]] and [[Note#New name#Sub|alias]] and ![[Note#New name]] and [x](Note.md#New%20name) and [[Note#Other]].');
  });
});
