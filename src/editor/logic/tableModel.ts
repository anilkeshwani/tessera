export type Align = 'left' | 'center' | 'right' | null;

export interface TableModel {
  header: string[];
  aligns: Align[];
  rows: string[][];
  /** Leading whitespace or blockquote prefix of every line, e.g. "" or "> ". */
  prefix: string;
  format?: { original: string; delimiters: string[]; prefixes: string[]; lineBreak: string; tail: string; edited?: boolean };
}

const PREFIX_RE = /^[ \t]*(?:>[ \t]*|(?:[-+*]|\d+[.)])[ \t]+)*/;
const DELIMITER_CELL_RE = /^:?-+:?$/;

/** Splits on unescaped pipes. `\|` stays in the cell text so `[[Note\|alias]]` survives a round trip. */
export function splitRow(line: string): string[] {
  const s = line.trim();
  const cells: string[] = [];
  let cur = '';
  let endsWithPipe = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch === '\\' && i + 1 < s.length) {
      cur += ch + s[i + 1];
      i++;
    } else if (ch === '|') {
      cells.push(cur);
      cur = '';
      endsWithPipe = i === s.length - 1;
    } else {
      cur += ch;
    }
  }
  cells.push(cur);
  if (s.startsWith('|')) cells.shift();
  if (endsWithPipe) cells.pop();
  return cells.map((c) => c.trim());
}

function fit<T>(cells: T[], n: number, fill: () => T): T[] {
  const out = cells.slice(0, n);
  while (out.length < n) out.push(fill());
  return out;
}

export function parseTable(text: string, sourcePrefixes?: readonly string[]): TableModel | null {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  while (lines.length > 0 && lines[lines.length - 1].trim() === '') lines.pop();
  if (lines.length < 2) return null;
  const prefixes = lines.map((line, i) => sourcePrefixes?.[i] ?? PREFIX_RE.exec(line)![0]);
  const prefix = prefixes[0];
  const header = splitRow(lines[0].slice(prefix.length));
  const delimiter = splitRow(lines[1].slice(prefixes[1].length));
  if (delimiter.length === 0 || !delimiter.every((c) => DELIMITER_CELL_RE.test(c))) return null;
  // Without a pipe a one-column "table" is a setext heading.
  if (delimiter.length === 1 && !lines[1].includes('|')) return null;
  if (header.length !== delimiter.length) return null;
  const cols = delimiter.length;
  const aligns = delimiter.map((c): Align => {
    const l = c.startsWith(':');
    const r = c.endsWith(':');
    return l && r ? 'center' : l ? 'left' : r ? 'right' : null;
  });
  const rows = lines
    .slice(2)
    .map((line, i) => line.slice(prefixes[i + 2].length))
    .filter((l) => l.trim() !== '')
    .map((l) => fit(splitRow(l), cols, () => ''));
  return { header, aligns, rows, prefix, format: { original: text, delimiters: delimiter, prefixes, lineBreak: text.includes('\r\n') ? '\r\n' : '\n', tail: /(?:\r?\n)+$/.exec(text)?.[0] ?? '' } };
}

export function tableCellRange(text: string, model: TableModel, row: number, col: number): { from: number; to: number } | null {
  const lines = text.split('\n'), index = row < 0 ? 0 : row + 2, line = lines[index];
  if (line === undefined) return null;
  const base = lines.slice(0, index).reduce((n, line) => n + line.length + 1, 0);
  let start = model.format?.prefixes[index]?.length ?? model.prefix.length;
  while (/\s/.test(line[start] ?? '') && start < line.length) start++;
  if (line[start] === '|') start++;
  let column = 0;
  for (let i = start; i <= line.length; i++) {
    if (line[i] === '\\' && i + 1 < line.length) { i++; continue; }
    if (i < line.length && line[i] !== '|') continue;
    if (column++ === col) {
      while (start < i && /\s/.test(line[start])) start++;
      let end = i; while (end > start && /\s/.test(line[end - 1])) end--;
      return { from: base + start, to: base + end };
    }
    start = i + 1;
  }
  return null;
}

function charWidth(cp: number): number {
  if (
    (cp >= 0x0300 && cp <= 0x036f) ||
    (cp >= 0x200b && cp <= 0x200f) ||
    (cp >= 0xfe00 && cp <= 0xfe0f) ||
    (cp >= 0x1f3fb && cp <= 0x1f3ff)
  ) {
    return 0;
  }
  if (
    (cp >= 0x1100 && cp <= 0x115f) ||
    (cp >= 0x2e80 && cp <= 0xa4cf) ||
    (cp >= 0xac00 && cp <= 0xd7a3) ||
    (cp >= 0xf900 && cp <= 0xfaff) ||
    (cp >= 0xfe30 && cp <= 0xfe6f) ||
    (cp >= 0xff00 && cp <= 0xff60) ||
    (cp >= 0xffe0 && cp <= 0xffe6) ||
    (cp >= 0x1f300 && cp <= 0x1f64f) ||
    (cp >= 0x1f680 && cp <= 0x1f6ff) ||
    (cp >= 0x1f900 && cp <= 0x1f9ff) ||
    (cp >= 0x20000 && cp <= 0x3fffd)
  ) {
    return 2;
  }
  return 1;
}

export function displayWidth(s: string): number {
  // Grapheme clusters keep joined emoji and combining marks in one display column group.
  if (!/[^\x00-\x7f]/.test(s)) return s.length;
  let w = 0;
  for (const { segment } of new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(s)) {
    if (/\p{Extended_Pictographic}|\p{Regional_Indicator}|\u20e3/u.test(segment)) w += 2;
    else for (const ch of segment) w += /\p{Mark}/u.test(ch) ? 0 : charWidth(ch.codePointAt(0)!);
  }
  return w;
}

function padCell(text: string, width: number, align: Align): string {
  const gap = Math.max(0, width - displayWidth(text));
  if (align === 'right') return ' '.repeat(gap) + text;
  if (align === 'center') {
    const left = Math.floor(gap / 2);
    return ' '.repeat(left) + text + ' '.repeat(gap - left);
  }
  return text + ' '.repeat(gap);
}

function delimiterCell(width: number, align: Align): string {
  if (align === 'center') return ':' + '-'.repeat(width - 2) + ':';
  if (align === 'left') return ':' + '-'.repeat(width - 1);
  if (align === 'right') return '-'.repeat(width - 1) + ':';
  return '-'.repeat(width);
}

export function serializeTable(m: TableModel, options: { align?: boolean; force?: boolean } = {}): string {
  if (m.format && !m.format.edited && !options.force) return m.format.original;
  const t = normalize(m);
  const header = t.header.map(sanitizeCell);
  const rows = t.rows.map(r => r.map(sanitizeCell));
  const widths = header.map((h, i) => Math.max(3, displayWidth(h), t.format?.delimiters[i]?.length ?? 0));
  if (options.align !== false) for (const row of rows) row.forEach((c, i) => widths[i] = Math.max(widths[i], displayWidth(c)));
  const continuation = t.prefix.replace(/(?:[-+*]|\d+[.)])[ \t]+/g, m => ' '.repeat(m.length));
  const prefix = (i: number) => t.format?.prefixes[i] ?? (i ? continuation : t.prefix);
  const line = (cells: string[], i: number) => prefix(i) + '| ' + cells.map((c, j) => options.align === false ? c : padCell(c, widths[j], t.aligns[j])).join(' | ') + ' |';
  const delimiter = prefix(1) + '| ' + widths.map((w, i) => {
    const old = t.format?.delimiters[i];
    const same = old && (old.startsWith(':') ? old.endsWith(':') ? 'center' : 'left' : old.endsWith(':') ? 'right' : null) === t.aligns[i];
    const d = same ? old : delimiterCell(t.format || options.align === false ? 3 : w, t.aligns[i]);
    return options.align === false ? d : d.padEnd(Math.max(w, d.length));
  }).join(' | ') + ' |';
  return [line(header, 0), delimiter, ...rows.map((r, i) => line(r, i + 2))].join(t.format?.lineBreak ?? '\n') + (t.format?.tail ?? '');
}

export function normalize(m: TableModel): TableModel {
  const cols = Math.max(1, m.header.length);
  return {
    header: fit(m.header, cols, () => ''),
    aligns: fit(m.aligns, cols, () => null as Align),
    rows: m.rows.map((r) => fit(r, cols, () => '')),
    prefix: m.prefix,
    ...(m.format ? { format: { ...m.format, edited: true } } : {}),
  };
}

function clamp(n: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, n));
}

function move<T>(arr: T[], from: number, to: number): T[] {
  const out = arr.slice();
  if (from < 0 || from >= out.length) return out;
  const [item] = out.splice(from, 1);
  out.splice(clamp(to, 0, out.length), 0, item);
  return out;
}

export function insertRow(m: TableModel, index: number): TableModel {
  const t = normalize(m);
  const rows = t.rows.slice();
  rows.splice(clamp(index, 0, rows.length), 0, t.header.map(() => ''));
  return { ...t, rows };
}

export function deleteRow(m: TableModel, index: number): TableModel {
  const t = normalize(m);
  return { ...t, rows: t.rows.filter((_, i) => i !== index) };
}

export function moveRow(m: TableModel, from: number, to: number): TableModel {
  const t = normalize(m);
  return { ...t, rows: move(t.rows, from, to) };
}

export function insertColumn(m: TableModel, index: number): TableModel {
  const t = normalize(m);
  const at = clamp(index, 0, t.header.length);
  const add = <T>(arr: T[], v: T) => [...arr.slice(0, at), v, ...arr.slice(at)];
  return {
    ...t,
    header: add(t.header, ''),
    aligns: add<Align>(t.aligns, null),
    rows: t.rows.map((r) => add(r, '')),
    ...(t.format ? { format: { ...t.format, delimiters: add(t.format.delimiters, '---') } } : {}),
  };
}

export function deleteColumn(m: TableModel, index: number): TableModel {
  const t = normalize(m);
  if (t.header.length <= 1) return t;
  const drop = <T>(arr: T[]) => arr.filter((_, i) => i !== index);
  return { ...t, header: drop(t.header), aligns: drop(t.aligns), rows: t.rows.map(drop), ...(t.format ? { format: { ...t.format, delimiters: drop(t.format.delimiters) } } : {}) };
}

export function moveColumn(m: TableModel, from: number, to: number): TableModel {
  const t = normalize(m);
  return {
    ...t,
    header: move(t.header, from, to),
    aligns: move(t.aligns, from, to),
    rows: t.rows.map((r) => move(r, from, to)),
    ...(t.format ? { format: { ...t.format, delimiters: move(t.format.delimiters, from, to) } } : {}),
  };
}

export function setAlign(m: TableModel, col: number, align: Align): TableModel {
  const t = normalize(m);
  if (col < 0 || col >= t.aligns.length) return t;
  return { ...t, aligns: t.aligns.map((a, i) => (i === col ? align : a)) };
}

export function sanitizeCell(text: string): string {
  const flat = text.replace(/\r\n?|\n/g, ' ');
  let out = '';
  for (let i = 0; i < flat.length; i++) {
    const ch = flat[i];
    if (ch === '\\' && i + 1 < flat.length) {
      out += ch + flat[i + 1];
      i++;
    } else {
      out += ch === '|' ? '\\|' : ch;
    }
  }
  return out;
}

export function setCell(m: TableModel, row: number, col: number, text: string): TableModel {
  if (col < 0 || col >= m.header.length || row < -1 || row >= m.rows.length) return m;
  const t = { ...m, ...(m.format ? { format: { ...m.format, edited: true } } : {}) };
  const value = sanitizeCell(text);
  const put = (cells: string[]) => cells.map((c, i) => (i === col ? value : c));
  if (row === -1) return { ...t, header: put(t.header) };
  return { ...t, rows: t.rows.map((r, i) => (i === row ? put(r) : r)) };
}

export function sortByColumn(m: TableModel, col: number, dir: 'asc' | 'desc'): TableModel {
  const t = normalize(m);
  if (col < 0 || col >= t.header.length) return t;
  const sign = dir === 'asc' ? 1 : -1;
  const numeric = (s: string) => /^[-+]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(s.trim()) ? Number(s) : null;
  const date = (s: string) => /^(?:\d{4}-\d{2}-\d{2}|\d{1,2}\/\d{1,2}\/\d{4})(?:[T ].*)?$/.test(s) ? Date.parse(s) : NaN;
  const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
  // Empty cells sort last in both directions so blank rows never lead the table.
  const rows = t.rows.slice().sort((a, b) => {
    const x = a[col];
    const y = b[col];
    if (x === '' || y === '') return x === y ? 0 : x === '' ? 1 : -1;
    const nx = numeric(x), ny = numeric(y), dx = date(x), dy = date(y);
    return sign * (nx !== null && ny !== null ? nx - ny : Number.isFinite(dx) && Number.isFinite(dy) ? dx - dy : collator.compare(x, y));
  });
  return { ...t, rows };
}

export function emptyTable(cols: number, rows: number): TableModel {
  const c = Math.max(1, Math.floor(cols));
  const r = Math.max(0, Math.floor(rows));
  return {
    header: Array.from({ length: c }, () => ''),
    aligns: Array.from({ length: c }, () => null as Align),
    rows: Array.from({ length: r }, () => Array.from({ length: c }, () => '')),
    prefix: '',
  };
}
