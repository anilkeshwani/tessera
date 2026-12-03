import { parse } from 'yaml';
import type { PropertyType } from '@/core/metadata/types';

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const DATETIME_RE = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?$/;

function validDay(y: number, m: number, d: number): boolean {
  if (m < 1 || m > 12 || d < 1) return false;
  return d <= new Date(Date.UTC(y, m, 0)).getUTCDate();
}

function isDateString(s: string): boolean {
  const m = DATE_RE.exec(s);
  return !!m && validDay(+m[1], +m[2], +m[3]);
}

function isDateTimeString(s: string): boolean {
  const m = DATETIME_RE.exec(s);
  return !!m && validDay(+m[1], +m[2], +m[3]) && +m[4] < 24 && +m[5] < 60;
}

/**
 * Type shown for a property. A type the vault already assigned to the name wins, then the
 * default properties by name, then the shape of the value.
 */
export function inferType(name: string, value: unknown, known?: PropertyType): PropertyType {
  if (known) return known;
  const lower = name.toLowerCase();
  if (lower === 'tags') return 'tags';
  if (lower === 'aliases') return 'aliases';
  if (lower === 'cssclasses') return 'multitext';
  if (Array.isArray(value)) return 'multitext';
  if (typeof value === 'boolean') return 'checkbox';
  if (typeof value === 'number') return 'number';
  if (typeof value === 'string') {
    const s = value.trim();
    if (isDateString(s)) return 'date';
    if (isDateTimeString(s)) return 'datetime';
  }
  return 'text';
}

function isListType(type: PropertyType): boolean {
  return type === 'multitext' || type === 'tags' || type === 'aliases';
}

function toStringList(value: unknown, type: PropertyType): string[] {
  let items: string[];
  if (Array.isArray(value)) items = value.map(v => (v == null ? '' : String(v)));
  else if (value == null) items = [];
  else items = String(value).split(',');
  items = items.map(s => s.trim()).filter(s => s.length > 0);
  if (type === 'tags') items = items.map(s => s.replace(/^#+/, '').replace(/\s+/g, '-')).filter(s => s.length > 0);
  return items;
}

function toText(value: unknown): string {
  if (value == null) return '';
  if (Array.isArray(value)) return value.map(v => (v == null ? '' : String(v))).join(', ');
  return String(value);
}

function normalizeDate(value: unknown, withTime: boolean): string | null {
  const s = toText(value).trim();
  const d = DATE_RE.exec(s);
  if (d && validDay(+d[1], +d[2], +d[3])) return withTime ? `${s}T00:00` : s;
  const t = DATETIME_RE.exec(s);
  if (t && validDay(+t[1], +t[2], +t[3]) && +t[4] < 24 && +t[5] < 60) {
    const day = `${t[1]}-${t[2]}-${t[3]}`;
    return withTime ? `${day}T${t[4]}:${t[5]}` : day;
  }
  return null;
}

/** Converts a value to the shape of `type` when the user switches a property's type. Values that cannot convert become empty (null for number, date and datetime). */
export function coerceValue(value: unknown, type: PropertyType): unknown {
  switch (type) {
    case 'text':
      return toText(value);
    case 'multitext':
    case 'tags':
    case 'aliases':
      return toStringList(value, type);
    case 'number': {
      if (typeof value === 'number') return Number.isFinite(value) ? value : null;
      const s = toText(value).trim();
      if (s === '') return null;
      const n = Number(s);
      return Number.isFinite(n) ? n : null;
    }
    case 'checkbox': {
      if (typeof value === 'boolean') return value;
      if (typeof value === 'number') return value !== 0;
      const s = toText(value).trim().toLowerCase();
      return s === 'true' || s === 'yes' || s === '1';
    }
    case 'date':
      return normalizeDate(value, false);
    case 'datetime':
      return normalizeDate(value, true);
  }
}

/** Value written for a property that was just added. */
export function emptyValue(type: PropertyType): unknown {
  if (type === 'text') return '';
  if (type === 'checkbox') return false;
  return coerceValue(null, type);
}

export interface ParsedYaml {
  data: Record<string, unknown> | null;
  error: string | null;
}

/** Parses frontmatter text. Empty text is an empty object; a scalar, a list or a syntax error gives `data: null` and a message. */
export function parseYamlObject(text: string): ParsedYaml {
  if (text.trim() === '') return { data: {}, error: null };
  let value: unknown;
  try {
    value = parse(text);
  } catch (e) {
    return { data: null, error: e instanceof Error ? e.message : String(e) };
  }
  if (value == null) return { data: {}, error: null };
  if (typeof value !== 'object' || Array.isArray(value)) {
    return { data: null, error: 'Frontmatter must be a mapping of names to values' };
  }
  return { data: value as Record<string, unknown>, error: null };
}

/** True for values the properties UI cannot edit: nested mappings, or lists that contain them. */
export function isNestedValue(value: unknown): boolean {
  if (value == null || typeof value !== 'object') return false;
  if (Array.isArray(value)) return value.some(v => v != null && typeof v === 'object');
  return true;
}

const ICONS: Record<PropertyType, string> = {
  text: 'text',
  multitext: 'list',
  number: 'binary',
  checkbox: 'square-check',
  date: 'calendar',
  datetime: 'clock',
  tags: 'tags',
  aliases: 'forward',
};

/** Lucide icon name for a property type. */
export function typeIcon(type: PropertyType): string {
  return ICONS[type];
}

export const PROPERTY_TYPE_LABELS: Record<PropertyType, string> = {
  text: 'Text',
  multitext: 'List',
  number: 'Number',
  checkbox: 'Checkbox',
  date: 'Date',
  datetime: 'Date and time',
  tags: 'Tags',
  aliases: 'Aliases',
};
