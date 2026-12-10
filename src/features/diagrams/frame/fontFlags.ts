/* eslint-disable @typescript-eslint/no-explicit-any */
export const FONT_BITS = { bold: 1, italic: 2, underline: 4, strikethrough: 8 } as const;
export type FontFlag = keyof typeof FONT_BITS;

/**
 * Turns one font flag on or off for every selected cell and leaves each cell's other flags alone.
 * The flag goes on when any selected cell lacks it, so a mixed selection ends up uniform.
 */
export function toggleFontFlag(graph: any, flag: FontFlag): void {
  const bit = FONT_BITS[flag];
  if (!bit) throw new Error('Unknown font style.');
  const selected: any[] = graph.getSelectionCells();
  const cells: any[] = graph.getEditableCells ? graph.getEditableCells(selected) : selected;
  if (!cells.length) return;
  const on = cells.some((c) => !((Number(graph.getCurrentCellStyle(c).fontStyle) || 0) & bit));
  graph.setCellStyleFlags('fontStyle', bit, on, cells);
}
