import { describe, expect, it } from 'vitest';
import { diffDiagrams, diagramSummaryLine } from '@/features/diagrams/model/diff';
import { readDiagram } from '@/features/diagrams/model/reader';

const shape = (id: string, x = 0, label = '') =>
  `<mxCell id="${id}" parent="1" vertex="1" value="${label}"><mxGeometry x="${x}" width="40" height="20" as="geometry"/></mxCell>`;

function diagram(...cells: string[]) {
  const result = readDiagram(`<mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/>${cells.join('')}</root></mxGraphModel>`);
  if ('error' in result) throw new Error(result.message);
  return result;
}

describe('diagram summary line', () => {
  it('counts moved cells alongside additions, removals and other changes', () => {
    const before = diagram(shape('moved'), shape('changed'), shape('removed'));
    const after = diagram(shape('moved', 30), shape('changed', 0, 'Renamed'), shape('added'));
    expect(diagramSummaryLine(diffDiagrams(before, after))).toBe('Diagram: 1 added, 1 removed, 1 changed, 1 moved');
    expect(diagramSummaryLine(diffDiagrams(diagram(), after))).toBe('Diagram: 3 added');
  });

  it('distinguishes layout changes, unchanged shapes and ambiguous matches', () => {
    const before = diagram(shape('shape'));
    expect(diagramSummaryLine(diffDiagrams(before, diagram(shape('shape', 30))))).toBe('Diagram: layout only');
    expect(diagramSummaryLine(diffDiagrams(before, before))).toBe('Diagram: no shape changes');
    expect(diagramSummaryLine(diffDiagrams(before, diagram(shape('shape'), shape('shape'))))).toBeNull();
  });

  it('counts each cell once in mixed cases', () => {
    const sized = (id: string, w: number) => `<mxCell id="${id}" parent="1" vertex="1" value=""><mxGeometry width="${w}" height="20" as="geometry"/></mxCell>`;
    // A shape relabeled and moved is one changed shape, not also a moved one.
    expect(diagramSummaryLine(diffDiagrams(diagram(shape('a', 0, 'A')), diagram(shape('a', 30, 'B'))))).toBe('Diagram: 1 changed');
    // A resize beside an addition is still reported, under the word that covers it.
    expect(diagramSummaryLine(diffDiagrams(diagram(sized('r', 40)), diagram(sized('r', 80), shape('n'))))).toBe('Diagram: 1 added, 1 rearranged');
    // Moves and resizes together are rearranged; moves alone are moved.
    expect(diagramSummaryLine(diffDiagrams(diagram(shape('m'), sized('r', 40), shape('x')), diagram(shape('m', 30), sized('r', 80))))).toBe('Diagram: 1 removed, 2 rearranged');
  });
});
