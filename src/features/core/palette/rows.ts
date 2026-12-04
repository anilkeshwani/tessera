/** Flattens titled sections into the rows of one fixed-height virtual list. */

export interface Section<T> {
  id: string;
  /** Section head text; a section without one renders no head. */
  label?: string;
  items: T[];
}

export type PaletteRow<T> =
  | { kind: 'head'; id: string; label: string; firstOption: number; lastOption: number }
  | { kind: 'item'; item: T; option: number };

export interface RowModel<T> {
  rows: PaletteRow<T>[];
  /** Row index of each option, in option order. Heads are not options, so keyboard movement skips them. */
  optionRows: number[];
}

export function buildRows<T>(sections: Section<T>[]): RowModel<T> {
  const rows: PaletteRow<T>[] = [];
  const optionRows: number[] = [];
  for (const s of sections) {
    if (!s.items.length) continue;
    const firstOption = optionRows.length;
    if (s.label) rows.push({ kind: 'head', id: s.id, label: s.label, firstOption, lastOption: firstOption + s.items.length - 1 });
    for (const item of s.items) {
      optionRows.push(rows.length);
      rows.push({ kind: 'item', item, option: optionRows.length - 1 });
    }
  }
  return { rows, optionRows };
}

/** The row to scroll into view for an option: its section head when the option opens a section, so the head never hides above it. */
export function revealRow<T>(model: RowModel<T>, option: number): number {
  const row = model.optionRows[option];
  return row > 0 && model.rows[row - 1].kind === 'head' ? row - 1 : row;
}

/** Next option index with wrap-around; `count` is the number of options. */
export function stepOption(current: number, count: number, step: number): number {
  return count ? (((current + step) % count) + count) % count : 0;
}
