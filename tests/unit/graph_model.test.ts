import { describe, expect, it } from 'vitest';
import { buildGraph, localGraph, NodeKind, nodeRadius, substringMatcher, type GraphFile, type GraphFilter, type GraphSource } from '@/features/graph/model';

const ALL: GraphFilter = { showTags: true, showAttachments: true, existingOnly: false, showOrphans: true };

function source(): GraphSource {
  const files: GraphFile[] = [
    { path: 'A.md', ext: 'md', ctime: 1 },
    { path: 'B.md', ext: 'md', ctime: 2 },
    { path: 'sub/C.md', ext: 'md', ctime: 3 },
    { path: 'Lonely.md', ext: 'md', ctime: 4 },
    { path: 'img/pic.png', ext: 'png', ctime: 5 },
    { path: 'private/D.md', ext: 'md', ctime: 6 },
  ];
  const resolved = new Map<string, Map<string, number>>([
    ['A.md', new Map([['B.md', 2], ['img/pic.png', 1]])],
    ['B.md', new Map([['sub/C.md', 1], ['A.md', 1]])],
    ['sub/C.md', new Map([['private/D.md', 1]])],
  ]);
  const unresolved = new Map<string, Map<string, number>>([['A.md', new Map([['Missing', 1]])], ['B.md', new Map([['missing', 1]])]]);
  const tags: Record<string, string[]> = { 'A.md': ['#Project'], 'sub/C.md': ['#project', '#idea'] };
  return { files, resolvedLinks: resolved, unresolvedLinks: unresolved, tagsOf: (p) => tags[p] ?? [] };
}

const edges = (m: ReturnType<typeof buildGraph>) => {
  const out: string[] = [];
  for (let k = 0; k < m.links.length; k += 2) out.push(`${m.ids[m.links[k]]}->${m.ids[m.links[k + 1]]}`);
  return out.sort();
};

describe('buildGraph', () => {
  it('shows diagram nodes by default and draws one edge per linked note', () => {
    const files = [
      { path: 'A.md', ext: 'md', ctime: 1 },
      { path: 'X.DRAWIO', ext: 'drawio', ctime: 2 },
      { path: 'Y.dio', ext: 'dio', ctime: 3 },
      { path: 'Z.drawio.xml', ext: 'xml', ctime: 4 },
      { path: 'Image.drawio.svg', ext: 'svg', ctime: 5 },
      { path: 'Board.canvas', ext: 'canvas', ctime: 6 },
    ];
    const resolvedLinks = new Map([['X.DRAWIO', new Map([['A.md', 2]])], ['Z.drawio.xml', new Map([['A.md', 1]])]]);
    const src = { files, resolvedLinks, unresolvedLinks: new Map() };
    const filter = { ...ALL, showAttachments: false };
    const model = buildGraph(src, filter);
    expect(model.ids).toEqual(['A.md', 'X.DRAWIO', 'Y.dio', 'Z.drawio.xml', 'Board.canvas']);
    expect(Array.from(model.kinds)).toEqual([NodeKind.Note, NodeKind.Diagram, NodeKind.Diagram, NodeKind.Diagram, NodeKind.Note]);
    expect(edges(model)).toEqual(['X.DRAWIO->A.md', 'Z.drawio.xml->A.md']);
    expect(buildGraph(src, { ...filter, showDiagrams: false, showAttachments: true }).ids).toEqual(['A.md', 'Board.canvas', 'Image.drawio.svg']);
  });

  it('builds notes, attachments, unresolved and tag nodes with deduplicated links', () => {
    const m = buildGraph(source(), ALL);
    expect(new Set(m.ids)).toEqual(new Set(['A.md', 'B.md', 'sub/C.md', 'Lonely.md', 'private/D.md', 'img/pic.png', '?missing', '#project', '#idea']));
    expect(m.kinds[m.index.get('img/pic.png')!]).toBe(NodeKind.Attachment);
    expect(m.kinds[m.index.get('?missing')!]).toBe(NodeKind.Unresolved);
    expect(m.kinds[m.index.get('#project')!]).toBe(NodeKind.Tag);
    expect(m.labels[m.index.get('sub/C.md')!]).toBe('C');
    expect(edges(m)).toContain('A.md->B.md');
    expect(edges(m)).toContain('B.md->A.md');
    expect(edges(m).filter((e) => e.endsWith('?missing'))).toHaveLength(2);
    expect(m.degree[m.index.get('#project')!]).toBe(2);
    expect(m.linkCount).toBe(m.links.length / 2);
  });

  it('applies existing-only, attachments, tags and orphans toggles', () => {
    const m = buildGraph(source(), { showTags: false, showAttachments: false, existingOnly: true, showOrphans: false });
    expect([...m.ids].sort()).toEqual(['A.md', 'B.md', 'private/D.md', 'sub/C.md']);
    expect(edges(m)).toEqual(['A.md->B.md', 'B.md->A.md', 'B.md->sub/C.md', 'sub/C.md->private/D.md']);
  });

  it('honors excluded folders and the search matcher', () => {
    const m = buildGraph(source(), { ...ALL, showTags: false, excluded: ['private/'], match: substringMatcher('a') });
    expect(m.index.has('private/D.md')).toBe(false);
    expect(m.index.has('B.md')).toBe(false);
    expect(m.index.has('A.md')).toBe(true);
  });

  it('sizes nodes by degree', () => {
    expect(nodeRadius(9, 1)).toBeGreaterThan(nodeRadius(1, 1));
    expect(nodeRadius(4, 2)).toBeCloseTo(nodeRadius(4, 1) * 2);
  });
});

describe('localGraph', () => {
  const full = buildGraph(source(), { ...ALL, showTags: false, showAttachments: false });

  it('walks both directions to the given depth', () => {
    const l = localGraph(full, 'B.md', { depth: 1, incoming: true, outgoing: true, neighborLinks: true })!;
    expect([...l.ids].sort()).toEqual(['?missing', 'A.md', 'B.md', 'sub/C.md']);
    const l2 = localGraph(full, 'B.md', { depth: 2, incoming: true, outgoing: true, neighborLinks: true })!;
    expect(l2.index.has('private/D.md')).toBe(true);
  });

  it('follows only outgoing or only incoming links', () => {
    const out = localGraph(full, 'sub/C.md', { depth: 3, incoming: false, outgoing: true, neighborLinks: true })!;
    expect([...out.ids].sort()).toEqual(['private/D.md', 'sub/C.md']);
    const inc = localGraph(full, 'sub/C.md', { depth: 1, incoming: true, outgoing: false, neighborLinks: true })!;
    expect([...inc.ids].sort()).toEqual(['B.md', 'sub/C.md']);
  });

  it('drops links between same-distance neighbors when neighbor links are off', () => {
    const on = localGraph(full, 'B.md', { depth: 1, incoming: true, outgoing: true, neighborLinks: true })!;
    const off = localGraph(full, 'B.md', { depth: 1, incoming: true, outgoing: true, neighborLinks: false })!;
    expect(edges(on)).toContain('A.md->?missing');
    expect(edges(off)).not.toContain('A.md->?missing');
    expect(localGraph(full, 'Nope.md', { depth: 1, incoming: true, outgoing: true, neighborLinks: true })).toBeNull();
  });
});

describe('degreeRanks', () => {
  it('spreads nearly equal degrees over 0 to 1 and gives ties one rank', async () => {
    const { degreeRanks } = await import('@/features/graph/model');
    const ranks = degreeRanks(Uint32Array.from([5, 6, 6, 7, 40]));
    expect([...ranks].map((r) => +r.toFixed(3))).toEqual([0, 0.375, 0.375, 0.75, 1]);
    expect([...degreeRanks(Uint32Array.from([3]))]).toEqual([0]);
  });
});

describe('graph: canvases', () => {
  const src = (): GraphSource => ({
    files: [{ path: 'A.md', ext: 'md', ctime: 1 }, { path: 'Board.canvas', ext: 'canvas', ctime: 2 }],
    resolvedLinks: new Map([['Board.canvas', new Map([['A.md', 1]])]]),
    unresolvedLinks: new Map(),
  });
  const off = { showTags: false, showAttachments: false, existingOnly: true, showOrphans: true };

  it('shows canvases with their card links unless the canvas filter is off', () => {
    expect(edges(buildGraph(src(), off))).toEqual(['Board.canvas->A.md']);
    expect(buildGraph(src(), { ...off, showCanvases: false }).ids).toEqual(['A.md']);
  });
});
