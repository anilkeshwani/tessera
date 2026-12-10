import { describe, expect, it } from 'vitest';
import { toggleFontFlag } from '@/features/diagrams/frame/fontFlags';

/** A graph whose cells carry only a font style; setCellStyleFlags works as the engine's does. */
function graphWith(styles: number[]) {
  const cells = styles.map((fontStyle, i) => ({ id: String(i), fontStyle }));
  return {
    cells,
    getSelectionCells: () => cells,
    getCurrentCellStyle: (c: { fontStyle: number }) => ({ fontStyle: String(c.fontStyle) }),
    setCellStyleFlags: (_key: string, bit: number, on: boolean, list: { fontStyle: number }[]) => {
      for (const c of list) c.fontStyle = on ? c.fontStyle | bit : c.fontStyle & ~bit;
    },
  };
}

describe('font style toggles on a selection', () => {
  it('changes only the toggled flag on each cell', () => {
    // First shape italic, second plain: Bold must not copy italic onto the second.
    const g = graphWith([2, 0]);
    toggleFontFlag(g, 'bold');
    expect(g.cells.map((c) => c.fontStyle)).toEqual([3, 1]);
    toggleFontFlag(g, 'bold');
    expect(g.cells.map((c) => c.fontStyle)).toEqual([2, 0]);
  });

  it('turns a flag on when only some cells have it', () => {
    const g = graphWith([1 | 4, 0]);
    toggleFontFlag(g, 'bold');
    expect(g.cells.map((c) => c.fontStyle)).toEqual([5, 1]);
    toggleFontFlag(g, 'italic');
    expect(g.cells.map((c) => c.fontStyle)).toEqual([7, 3]);
  });
});
