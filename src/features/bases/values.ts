import { deletePath, getPath, setPath } from '@/core/metadata/propertyPath';
import type { Column, ResultRow } from './engine';
import type { ColumnType } from './viewOptions';

// Parsing between typed text and stored frontmatter values. Kept free of UI imports so unit tests can load it.

export const p2 = (n: number) => String(n).padStart(2, '0');
export const isoDay = (d: Date) => `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`;

export function rawValue(row: ResultRow, name: string): unknown {
  return getProp(row.file.frontmatter(), name);
}

export function isEditable(col: Pick<Column, 'kind'>, row: ResultRow, type: ColumnType): boolean {
  if (type === 'title') return row.file.rec.ext === 'md';
  return col.kind === 'note' && row.file.rec.ext === 'md' && type !== 'formula' && type !== 'links' && type !== 'file';
}

/** Parses typed or pasted text into the value stored for a column type. `undefined` clears the property. */
export function parseForType(type: ColumnType, text: string): unknown {
  const t = text.trim();
  if (t === '') return undefined;
  switch (type) {
    case 'number': {
      const n = Number(t.replace(/[,\s$%]/g, ''));
      return Number.isFinite(n) ? n : null;
    }
    case 'checkbox': return /^(true|yes|1|x|checked|✓)$/i.test(t);
    case 'date': {
      const d = parseLooseDate(t);
      return d ? isoDay(d) : null;
    }
    case 'datetime': {
      const d = parseLooseDate(t);
      return d ? `${isoDay(d)}T${p2(d.getHours())}:${p2(d.getMinutes())}` : null;
    }
    case 'multiselect':
    case 'tags': return t.split(/\s*,\s*/).map((x) => (type === 'tags' ? x.replace(/^#/, '') : x)).filter(Boolean);
    default: return t;
  }
}

export function parseLooseDate(t: string): Date | null {
  const m = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T ](\d{1,2}):(\d{2}))?/.exec(t);
  if (m) return new Date(+m[1], +m[2] - 1, +m[3], m[4] ? +m[4] : 0, m[5] ? +m[5] : 0);
  const d = new Date(t);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** Text form of a raw frontmatter value, for the inline editor and for copying. */
export function rawText(raw: unknown): string {
  if (raw === null || raw === undefined) return '';
  if (Array.isArray(raw)) return raw.map(rawText).join(', ');
  if (typeof raw === 'object') return JSON.stringify(raw);
  return String(raw);
}

/**
 * Reads a property by name or dot path ("author.name", "items.0.title"). A literal top-level key
 * with the same text wins, so notes with dotted key names keep working.
 */
export function getProp(fm: Record<string, unknown> | undefined | null, name: string): unknown {
  if (!fm) return undefined;
  if (Object.prototype.hasOwnProperty.call(fm, name) || !name.includes('.')) return fm[name];
  return getPath(fm, name);
}

/** Writes a property by name or dot path; `undefined` removes it. Untouched keys keep their order. */
export function setProp(fm: Record<string, unknown>, name: string, value: unknown): void {
  const literal = Object.prototype.hasOwnProperty.call(fm, name) || !name.includes('.');
  if (value === undefined) {
    if (literal) delete fm[name];
    else deletePath(fm, name);
  } else if (literal) fm[name] = value;
  else setPath(fm, name, value);
}
