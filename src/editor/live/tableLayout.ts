export interface ColumnMeasure { natural: number; minimum: number }

export function fitTableColumns(columns: readonly ColumnMeasure[], saved: readonly number[], available: number, min: number, max: number): number[] {
  const widths = columns.map((column, i) => saved[i] > 0 ? Math.max(Math.min(min, column.minimum), Math.min(max, saved[i])) : column.minimum);
  let remaining = available - widths.reduce((sum, width) => sum + width, 0);
  let flexible = columns.map((_, i) => i).filter(i => !saved[i] && columns[i].natural > widths[i]);
  while (remaining > 0 && flexible.length) {
    const share = remaining / flexible.length;
    for (const i of flexible) {
      const extra = Math.min(share, columns[i].natural - widths[i]);
      widths[i] += extra; remaining -= extra;
    }
    flexible = flexible.filter(i => columns[i].natural - widths[i] > 0.01);
  }
  return widths;
}

export function tableDisplayText(source: string): string {
  return source.replace(/!?(?:\[\[)([^\]]+)\]\]/g, (_, label: string) => label.split(/\\?\|/).pop() ?? label)
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/<br\s*\/?>/gi, '\n').replace(/<([^<>\s]+)>/g, '$1')
    .replace(/\\([|*_`~])/g, '$1').replace(/[*_~`]|==/g, '');
}
