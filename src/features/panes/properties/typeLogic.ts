import { splitFrontmatter } from '@/core/frontmatter';
import type { PropertyType } from '@/core/metadata/types';

export const TYPES_FILE = '.tessera/types.json';

export const PROPERTY_TYPES: PropertyType[] = ['text', 'multitext', 'number', 'checkbox', 'date', 'datetime', 'tags', 'aliases'];

export const TYPE_LABELS: Record<PropertyType, string> = {
  text: 'Text', multitext: 'List', number: 'Number', checkbox: 'Checkbox', date: 'Date', datetime: 'Date and time', tags: 'Tags', aliases: 'Aliases',
};

/** Icon names registered in src/ui/icons.ts. */
export const TYPE_ICONS: Record<PropertyType, string> = {
  text: 'type', multitext: 'list', number: 'hash', checkbox: 'check-square', date: 'calendar', datetime: 'clock', tags: 'tags', aliases: 'at-sign',
};

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const DATETIME_RE = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?$/;

/** The type shown for a value when nothing else decides: by default name, then by value shape. */
export function inferType(name: string, value: unknown): PropertyType {
  const lower = name.toLowerCase();
  if (lower === 'tags') return 'tags';
  if (lower === 'aliases') return 'aliases';
  if (lower === 'cssclasses') return 'multitext';
  if (Array.isArray(value)) return 'multitext';
  if (typeof value === 'boolean') return 'checkbox';
  if (typeof value === 'number') return 'number';
  if (typeof value === 'string') {
    const s = value.trim();
    if (DATE_RE.test(s) && !Number.isNaN(Date.parse(s))) return 'date';
    if (DATETIME_RE.test(s) && !Number.isNaN(Date.parse(s.replace(' ', 'T')))) return 'datetime';
  }
  return 'text';
}

/** Reads `.tessera/types.json` leniently. Unknown keys and type ids are kept in `rest` and `unknown`. */
export interface TypeOverrides {
  types: Record<string, string>;
  rest: Record<string, unknown>;
}

export function parseTypeOverrides(text: string | null): TypeOverrides {
  const empty: TypeOverrides = { types: {}, rest: {} };
  if (!text) return empty;
  try {
    const raw = JSON.parse(text) as Record<string, unknown>;
    if (!raw || typeof raw !== 'object') return empty;
    const { types, ...rest } = raw;
    const out: Record<string, string> = {};
    if (types && typeof types === 'object') {
      for (const [k, v] of Object.entries(types as Record<string, unknown>)) if (typeof v === 'string') out[k.toLowerCase()] = v;
    }
    return { types: out, rest };
  } catch {
    return empty;
  }
}

export function serializeTypeOverrides(o: TypeOverrides): string {
  return JSON.stringify({ ...o.rest, types: o.types }, null, 2);
}

export function isPropertyType(v: string): v is PropertyType {
  return (PROPERTY_TYPES as string[]).includes(v);
}

/** Override first (names are case-insensitive), then the index's inferred type, then the value shape. */
export function resolveType(name: string, value: unknown, overrides: Record<string, string>, indexed?: PropertyType): PropertyType {
  const o = overrides[name.toLowerCase()];
  if (o && isPropertyType(o)) return o;
  if (name.toLowerCase() === 'tags') return 'tags';
  if (name.toLowerCase() === 'aliases') return 'aliases';
  return indexed ?? inferType(name, value);
}

export function isListType(t: PropertyType): boolean {
  return t === 'multitext' || t === 'tags' || t === 'aliases';
}

export function emptyValue(t: PropertyType): unknown {
  if (isListType(t)) return [];
  if (t === 'checkbox') return false;
  if (t === 'number') return null;
  return '';
}

/** Converts a value to the representation of `type`, keeping as much of it as makes sense. */
export function coerceValue(value: unknown, type: PropertyType): unknown {
  if (isListType(type)) {
    let list: string[];
    if (Array.isArray(value)) list = value.map((v) => String(v ?? '').trim());
    else if (value === null || value === undefined || value === '') list = [];
    else list = String(value).split(',').map((s) => s.trim());
    list = list.filter(Boolean);
    return type === 'tags' ? list.map((t) => t.replace(/^#+/, '').replace(/\s+/g, '-')).filter(Boolean) : list;
  }
  const scalar = Array.isArray(value) ? value.join(', ') : value;
  switch (type) {
    case 'checkbox':
      return scalar === true || (typeof scalar === 'string' && scalar.trim().toLowerCase() === 'true');
    case 'number': {
      if (typeof scalar === 'number') return scalar;
      const n = Number(String(scalar ?? '').trim());
      return String(scalar ?? '').trim() === '' || Number.isNaN(n) ? null : n;
    }
    case 'date': {
      const s = String(scalar ?? '').trim();
      return s.length >= 10 && DATE_RE.test(s.slice(0, 10)) ? s.slice(0, 10) : '';
    }
    case 'datetime': {
      const s = String(scalar ?? '').trim().replace(' ', 'T');
      if (DATETIME_RE.test(s)) return s;
      return DATE_RE.test(s.slice(0, 10)) ? `${s.slice(0, 10)}T00:00` : '';
    }
    default:
      return scalar === null || scalar === undefined ? '' : String(scalar);
  }
}

export interface RenameResult {
  text: string;
  renamed: boolean;
}

/**
 * Renames a top-level frontmatter key (case-insensitive match) on its own line, so order,
 * comments and values stay untouched. Returns `renamed: false` when the key is absent or the new
 * name already exists in the note.
 */
export function renameFrontmatterKey(text: string, from: string, to: string): RenameResult {
  const split = splitFrontmatter(text);
  if (split.yaml === null) return { text, renamed: false };
  const keyRe = /^(["']?)([^\s:#'"][^:]*?)\1(\s*:(?:\s|$))/;
  const lines = split.yaml.split('\n');
  let at = -1;
  for (let i = 0; i < lines.length; i++) {
    const m = keyRe.exec(lines[i]);
    if (!m) continue;
    const name = m[2].toLowerCase();
    if (name === to.toLowerCase() && name !== from.toLowerCase()) return { text, renamed: false };
    if (name === from.toLowerCase() && at < 0) at = i;
  }
  if (at < 0) return { text, renamed: false };
  const q = keyRe.exec(lines[at])![1];
  const safe = /^[\w .-]+$/.test(to) ? to : JSON.stringify(to);
  lines[at] = lines[at].replace(keyRe, (_m, _q, _k, rest) => `${safe.startsWith('"') ? '' : q}${safe}${safe.startsWith('"') ? '' : q}${rest}`);
  const yaml = lines.join('\n');
  return { text: text.slice(0, split.yamlStart) + yaml + text.slice(split.yamlStart + split.yaml.length), renamed: true };
}
