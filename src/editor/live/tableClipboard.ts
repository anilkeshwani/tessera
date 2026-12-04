import { emptyTable, sanitizeCell, serializeTable, parseTable, splitRow, type TableModel } from '../logic/tableModel';

export function parseDelimited(text: string, delimiter: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [], cell = '', quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '"' && (quoted || cell === '')) {
      if (quoted && text[i + 1] === '"') { cell += '"'; i++; }
      else quoted = !quoted;
    } else if (!quoted && ch === delimiter) { row.push(cell); cell = ''; }
    else if (!quoted && (ch === '\n' || ch === '\r')) {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(cell); rows.push(row); row = []; cell = '';
    } else cell += ch;
  }
  if (cell || row.length || !rows.length) { row.push(cell); rows.push(row); }
  return rows;
}

export function clipboardCells(plain: string, html = ''): string[][] | null {
  if (/<table[\s>]/i.test(html)) {
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const tables = doc.querySelectorAll('table'), table = tables[0];
    // Clipboard wrappers and comments carry no content; siblings must stay on the ordinary paste path.
    const onlyTable = (node: Node): boolean => node === table || node.nodeType === 8
      || node.nodeType === 3 && !node.textContent?.trim()
      || node.nodeType === 1 && (node as Element).contains(table) && [...node.childNodes].every(onlyTable);
    if (tables.length !== 1 || !onlyTable(doc.body)) return null;
    if (table) {
      const rows: string[][] = [];
      for (const [r, tr] of [...table.rows].entries()) {
        rows[r] ??= [];
        let c = 0;
        for (const td of [...tr.cells]) {
          while (rows[r][c] !== undefined) c++;
          const copy = td.cloneNode(true) as HTMLElement;
          for (const br of copy.querySelectorAll('br')) br.replaceWith('\n');
          const value = copy.textContent ?? '';
          for (let dr = 0; dr < Math.min(500, td.rowSpan || 1); dr++) {
            rows[r + dr] ??= [];
            for (let dc = 0; dc < Math.min(100, td.colSpan || 1); dc++) rows[r + dr][c + dc] = dr || dc ? '' : value;
          }
          c += Math.min(100, td.colSpan || 1);
        }
      }
      return rows.length ? rows.map(r => Array.from({ length: r.length }, (_, c) => r[c] ?? '')) : null;
    }
  }
  const markdown = plain.includes('|') ? parseTable(plain) : null;
  if (markdown) {
    const lines = plain.replace(/\r\n?/g, '\n').trimEnd().split('\n');
    if (!lines.every((line, i) => {
      const content = line.slice(markdown.format!.prefixes[i].length);
      return content.includes('|') && splitRow(content).length === markdown.header.length;
    })) return null;
    return [markdown.header, ...markdown.rows];
  }
  const delimiter = plain.includes('\t') ? '\t' : ',';
  const rows = parseDelimited(plain, delimiter);
  if (rows.length < 2 && delimiter !== '\t') return null;
  return rows.some(r => r.length > 1) && rows.every(r => r.length === rows[0].length) ? rows : null;
}

export function pasteRange(model: TableModel, row: number, col: number, values: string[][]): TableModel {
  const cols = Math.max(model.header.length, col + Math.max(0, ...values.map(r => r.length)));
  const count = Math.max(model.rows.length, row + values.length);
  const fit = (r: string[]) => Array.from({ length: cols }, (_, c) => r[c] ?? '');
  const next: TableModel = { ...model, header: fit(model.header), aligns: Array.from({ length: cols }, (_, c) => model.aligns[c] ?? null), rows: Array.from({ length: count }, (_, r) => fit(model.rows[r] ?? [])), ...(model.format ? { format: { ...model.format, edited: true } } : {}) };
  for (let r = 0; r < values.length; r++) for (let c = 0; c < values[r].length; c++) (row + r < 0 ? next.header : next.rows[row + r])[col + c] = sanitizeCell(values[r][c].replace(/\r\n?|\n/g, '<br>'));
  return next;
}

export function cellsToMarkdown(values: string[][]): string {
  if (!values.length) return '';
  return serializeTable(pasteRange(emptyTable(1, 0), -1, 0, values));
}

export function cellsToTSV(values: string[][]): string {
  return values.map(row => row.map(c => /[\t\n\r"]/.test(c) ? '"' + c.replace(/"/g, '""') + '"' : c).join('\t')).join('\n');
}
