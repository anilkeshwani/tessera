import { describe, expect, it } from 'vitest';
import { linkTypeColor, linkTypeSlot, LINK_TYPE_COLOR_TOKENS } from '@/core/metadata/linkTypes';
import { buildGraph, linkTypeCounts, localGraph, type GraphFilter, type GraphModel, type GraphSource } from '@/features/graph/model';
import { shuffledLinks } from '@/features/graph/render/webgl';

const ALL: GraphFilter = { showTags: false, showAttachments: false, existingOnly: false, showOrphans: true };

function source(typed = true): GraphSource {
  const files = ['A.md', 'B.md', 'C.md', 'D.md'].map((path, i) => ({ path, ext: 'md', ctime: i }));
  const resolvedLinks = new Map([
    ['A.md', new Map([['B.md', 2], ['C.md', 1]])],
    ['B.md', new Map([['C.md', 1]])],
    ['C.md', new Map([['D.md', 1]])],
  ]);
  const unresolvedLinks = new Map([['A.md', new Map([['Ghost', 1]])]]);
  const typedLinks = new Map([
    ['A.md', new Map([['B.md', 'supports'], ['?ghost', 'refutes']])],
    ['C.md', new Map([['D.md', 'supports']])],
  ]);
  return { files, resolvedLinks, unresolvedLinks, typedLinks: typed ? typedLinks : undefined };
}

/** "source->target:type" per link, sorted. */
function typedEdges(m: GraphModel): string[] {
  const out: string[] = [];
  for (let k = 0; k < m.linkCount; k++) {
    const t = m.linkTypes?.[k] ?? 0;
    out.push(`${m.ids[m.links[k * 2]]}->${m.ids[m.links[k * 2 + 1]]}:${t ? m.typeNames![t - 1] : ''}`);
  }
  return out.sort();
}

describe('graph link types', () => {
  it('assigns types per link and counts them', () => {
    const m = buildGraph(source(), ALL);
    expect(m.typeNames).toEqual(['refutes', 'supports']);
    expect(typedEdges(m)).toEqual(['A.md->?ghost:refutes', 'A.md->B.md:supports', 'A.md->C.md:', 'B.md->C.md:', 'C.md->D.md:supports']);
    expect(linkTypeCounts(m)).toEqual([1, 2]);
  });

  it('leaves the model untyped without typed links', () => {
    const m = buildGraph(source(false), ALL);
    expect(m.linkTypes).toBeUndefined();
    expect(linkTypeCounts(m)).toEqual([]);
  });

  it('keeps types in local graphs and drops them when no typed link remains', () => {
    const full = buildGraph(source(), ALL);
    const local = localGraph(full, 'A.md', { depth: 1, incoming: true, outgoing: true, neighborLinks: false })!;
    expect(typedEdges(local)).toEqual(['A.md->?ghost:refutes', 'A.md->B.md:supports', 'A.md->C.md:']);
    const plain = localGraph(full, 'B.md', { depth: 1, incoming: false, outgoing: true, neighborLinks: true })!;
    expect(plain.linkTypes).toBeUndefined();
  });

  it('shuffles link types with their links', () => {
    const links = Uint32Array.from({ length: 200 }, (_, i) => (i % 2 ? i * 7 : i));
    const types = Uint8Array.from({ length: 100 }, (_, k) => k % 5);
    const s = shuffledLinks(links, types);
    const before = new Map<string, number>();
    for (let k = 0; k < 100; k++) before.set(`${links[k * 2]},${links[k * 2 + 1]}`, types[k]);
    for (let k = 0; k < 100; k++) expect(s.types[k]).toBe(before.get(`${s.links[k * 2]},${s.links[k * 2 + 1]}`));
  });

  it('derives a stable theme color from the type name', () => {
    expect(linkTypeSlot('supports')).toBe(linkTypeSlot('supports'));
    expect(linkTypeColor('supports')).toBe(`var(${LINK_TYPE_COLOR_TOKENS[linkTypeSlot('supports')]})`);
  });
});
