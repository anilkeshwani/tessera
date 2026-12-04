import type { BaseDataSource, FileRecord, RawLink } from './source';
import { getPath } from '@/core/metadata/propertyPath';

export class EvalError extends Error {}

const MONTH_MS = 2629800000;

/** A span of time. Months are kept apart from milliseconds because they have no fixed length. */
export class Duration {
  constructor(readonly ms: number, readonly months = 0) {}
  get totalMs(): number {
    return this.ms + this.months * MONTH_MS;
  }
}

/** A wikilink, Markdown link or URL. */
export class LinkValue {
  constructor(
    /** Target as written (path, link text or URL). */
    readonly target: string,
    readonly display: string | undefined,
    readonly subpath: string,
    /** Vault path the link resolves to, or null. */
    readonly resolved: string | null,
    readonly isUrl = false,
  ) {}
  toString(): string {
    if (this.display) return this.display;
    if (this.isUrl) return this.target;
    const p = this.resolved ?? this.target;
    const name = p.slice(p.lastIndexOf('/') + 1);
    return this.resolved ? name.replace(/\.md$/i, '') : name;
  }
}

/** Marker for values the UI renders specially: image(), icon(), html(). */
export class Special {
  constructor(readonly kind: 'image' | 'icon' | 'html', readonly value: string) {}
}

export type Value =
  | null
  | boolean
  | number
  | string
  | Date
  | Duration
  | LinkValue
  | FileValue
  | RegExp
  | Special
  | Value[]
  | { [key: string]: Value };

const LINK_RE = /^\s*\[\[([^\]]*)\]\]\s*$/;

export function parseWikilink(inner: string): { path: string; subpath: string; display?: string } {
  let target = inner;
  let display: string | undefined;
  const bar = inner.indexOf('|');
  if (bar >= 0) {
    target = inner.slice(0, bar);
    display = inner.slice(bar + 1);
  }
  let subpath = '';
  const hash = target.indexOf('#');
  if (hash >= 0) {
    subpath = target.slice(hash);
    target = target.slice(0, hash);
  }
  return { path: target.trim(), subpath, display };
}

export function makeLink(source: BaseDataSource, raw: RawLink, sourcePath: string): LinkValue {
  const resolved = raw.path ? source.resolve(raw.path, sourcePath) : sourcePath;
  return new LinkValue(raw.path, raw.display, raw.subpath ?? '', resolved);
}

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3})\d*)?)?)?\s*(Z|[+-]\d{2}:?\d{2})?$/;

/** Parses "YYYY-MM-DD", optionally followed by " HH:mm[:ss[.SSS]]" (or "T"), as local time unless a zone is given. */
export function parseDateString(s: string): Date | null {
  if (s.length < 10 || s.charCodeAt(4) !== 45) return null;
  const m = DATE_RE.exec(s.trim());
  if (!m) return null;
  const [y, mo, d, h, mi, sec, ms] = [+m[1], +m[2], +m[3], +(m[4] ?? 0), +(m[5] ?? 0), +(m[6] ?? 0), m[7] ? +m[7].padEnd(3, '0') : 0];
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59 || sec > 59) return null;
  let date: Date;
  if (m[8]) {
    const z = m[8];
    let offset = 0;
    if (z !== 'Z') offset = (z[0] === '-' ? -1 : 1) * (+z.slice(1, 3) * 60 + +z.slice(-2));
    date = new Date(Date.UTC(y, mo - 1, d, h, mi, sec, ms) - offset * 60000);
  } else {
    date = new Date(y, mo - 1, d, h, mi, sec, ms);
    if (date.getMonth() !== mo - 1 || date.getDate() !== d) return null;
  }
  return Number.isNaN(date.getTime()) ? null : date;
}

const p2 = (n: number) => (n < 10 ? '0' + n : String(n));

export function formatDateDefault(d: Date): string {
  const day = `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`;
  if (!d.getHours() && !d.getMinutes() && !d.getSeconds() && !d.getMilliseconds()) return day;
  return `${day} ${p2(d.getHours())}:${p2(d.getMinutes())}:${p2(d.getSeconds())}`;
}

const UNITS: Record<string, [months: number, ms: number]> = {
  y: [12, 0], year: [12, 0], years: [12, 0],
  M: [1, 0], month: [1, 0], months: [1, 0],
  w: [0, 604800000], week: [0, 604800000], weeks: [0, 604800000],
  d: [0, 86400000], day: [0, 86400000], days: [0, 86400000],
  h: [0, 3600000], hour: [0, 3600000], hours: [0, 3600000],
  m: [0, 60000], min: [0, 60000], minute: [0, 60000], minutes: [0, 60000],
  s: [0, 1000], sec: [0, 1000], second: [0, 1000], seconds: [0, 1000],
  ms: [0, 1], millisecond: [0, 1], milliseconds: [0, 1],
};

/** "1 day", "5h", "1y 2M", "-3 weeks". Returns null when the text is not a duration. */
export function parseDuration(s: string): Duration | null {
  const re = /\s*([+-]?\d+(?:\.\d+)?)\s*([A-Za-z]+)\s*,?/y;
  let months = 0;
  let ms = 0;
  let pos = 0;
  const text = s.trim();
  if (!text) return null;
  while (pos < text.length) {
    re.lastIndex = pos;
    const m = re.exec(text);
    if (!m) return null;
    const unit = UNITS[m[2]] ?? (m[2].length > 1 ? UNITS[m[2].toLowerCase()] : undefined);
    if (!unit) return null;
    const n = +m[1];
    months += n * unit[0];
    ms += n * unit[1];
    pos = re.lastIndex;
  }
  return new Duration(ms, months);
}

export function addDuration(d: Date, dur: Duration, sign: 1 | -1 = 1): Date {
  const out = new Date(d.getTime());
  if (dur.months) {
    const total = Math.trunc(dur.months);
    const day = out.getDate();
    out.setDate(1);
    out.setMonth(out.getMonth() + sign * total);
    const last = new Date(out.getFullYear(), out.getMonth() + 1, 0).getDate();
    out.setDate(Math.min(day, last));
    const frac = dur.months - total;
    if (frac) out.setTime(out.getTime() + sign * frac * MONTH_MS);
  }
  if (dur.ms) out.setTime(out.getTime() + sign * dur.ms);
  return out;
}

export function formatDuration(d: Duration): string {
  const parts: string[] = [];
  let months = d.months;
  const sign = d.totalMs < 0 ? '-' : '';
  months = Math.abs(months);
  let ms = Math.abs(d.ms);
  if (months >= 12) parts.push(`${Math.floor(months / 12)}y`);
  if (months % 12) parts.push(`${months % 12}M`);
  const units: [string, number][] = [['d', 86400000], ['h', 3600000], ['m', 60000], ['s', 1000]];
  for (const [u, size] of units) {
    const n = Math.floor(ms / size);
    if (n) parts.push(`${n}${u}`);
    ms -= n * size;
  }
  if (ms) parts.push(`${ms}ms`);
  return parts.length ? sign + parts.join(' ') : '0s';
}

export type ValueType = 'null' | 'boolean' | 'number' | 'string' | 'date' | 'duration' | 'link' | 'file' | 'regexp' | 'list' | 'object' | 'special';

export function typeOf(v: unknown): ValueType {
  if (v === null || v === undefined) return 'null';
  switch (typeof v) {
    case 'boolean': return 'boolean';
    case 'number': return 'number';
    case 'string': return 'string';
  }
  if (Array.isArray(v)) return 'list';
  if (v instanceof Date) return 'date';
  if (v instanceof Duration) return 'duration';
  if (v instanceof LinkValue) return 'link';
  if (v instanceof FileValue) return 'file';
  if (v instanceof RegExp) return 'regexp';
  if (v instanceof Special) return 'special';
  return 'object';
}

export function truthy(v: Value): boolean {
  if (v === null || v === undefined || v === false || v === 0 || v === '') return false;
  if (typeof v === 'number' && Number.isNaN(v)) return false;
  return true;
}

export function isEmptyValue(v: Value): boolean {
  if (v === null || v === undefined) return true;
  if (typeof v === 'string') return v.length === 0;
  if (Array.isArray(v)) return v.length === 0;
  if (typeOf(v) === 'object') return Object.keys(v as object).length === 0;
  return false;
}

export function toStr(v: Value): string {
  switch (typeOf(v)) {
    case 'null': return '';
    case 'string': return v as string;
    case 'number': return String(v);
    case 'boolean': return String(v);
    case 'date': return formatDateDefault(v as Date);
    case 'duration': return formatDuration(v as Duration);
    case 'link': return (v as LinkValue).toString();
    case 'file': return (v as FileValue).rec.path;
    case 'regexp': return String(v);
    case 'special': return (v as Special).value;
    case 'list': return (v as Value[]).map(toStr).join(', ');
    default: return JSON.stringify(v, (_k, x) => (x instanceof Date ? formatDateDefault(x) : x));
  }
}

/** Date, or an ISO date string read as a date. */
export function asDate(v: Value): Date | null {
  if (v instanceof Date) return v;
  if (typeof v === 'string') return parseDateString(v);
  return null;
}

export function linkPath(v: Value): string | null {
  if (v instanceof FileValue) return v.rec.path;
  if (v instanceof LinkValue) return v.resolved;
  return null;
}

export function equals(a: Value, b: Value): boolean {
  if (a === b) return true;
  if (a === null || a === undefined || b === null || b === undefined) return false;
  const ta = typeOf(a);
  const tb = typeOf(b);
  if (ta === 'date' || tb === 'date') {
    const da = asDate(a);
    const db = asDate(b);
    return !!da && !!db && da.getTime() === db.getTime();
  }
  if ((ta === 'link' || ta === 'file') && (tb === 'link' || tb === 'file')) {
    const pa = linkPath(a);
    const pb = linkPath(b);
    if (pa !== null && pb !== null) return pa === pb;
    if (ta === 'link' && tb === 'link') return (a as LinkValue).target === (b as LinkValue).target;
    return false;
  }
  if (ta !== tb) return false;
  if (ta === 'duration') return (a as Duration).totalMs === (b as Duration).totalMs;
  if (ta === 'list') {
    const x = a as Value[];
    const y = b as Value[];
    return x.length === y.length && x.every((e, i) => equals(e, y[i]));
  }
  if (ta === 'object') {
    const x = a as Record<string, Value>;
    const y = b as Record<string, Value>;
    const kx = Object.keys(x);
    return kx.length === Object.keys(y).length && kx.every((k) => Object.hasOwn(y, k) && equals(x[k], y[k]));
  }
  if (ta === 'regexp') return String(a) === String(b);
  return false;
}

const collator = new Intl.Collator(undefined, { sensitivity: 'base', numeric: false });
const RANK: Record<ValueType, number> = { null: 9, boolean: 1, number: 0, string: 2, date: 3, duration: 4, link: 2, file: 2, regexp: 8, list: 5, object: 6, special: 7 };

/** Total order for sorting. Callers place nulls last before calling. */
export function compareValues(a: Value, b: Value): number {
  const ta = typeOf(a);
  const tb = typeOf(b);
  if (ta === 'number' && tb === 'number') return (a as number) - (b as number);
  if (ta === 'string' && tb === 'string') {
    const da = parseDateString(a as string);
    if (da) {
      const db = parseDateString(b as string);
      if (db) return da.getTime() - db.getTime();
    }
    return collator.compare(a as string, b as string);
  }
  if (ta === 'date' || tb === 'date') {
    const da = asDate(a);
    const db = asDate(b);
    if (da && db) return da.getTime() - db.getTime();
  }
  if (ta === 'duration' && tb === 'duration') return (a as Duration).totalMs - (b as Duration).totalMs;
  if (ta === 'boolean' && tb === 'boolean') return Number(a) - Number(b);
  if (ta === 'list' && tb === 'list') {
    const x = a as Value[];
    const y = b as Value[];
    for (let i = 0; i < Math.min(x.length, y.length); i++) {
      const c = compareValues(x[i], y[i]);
      if (c) return c;
    }
    return x.length - y.length;
  }
  if (RANK[ta] !== RANK[tb]) return RANK[ta] - RANK[tb];
  return collator.compare(toStr(a), toStr(b));
}

/** Loose ordering used by `<`, `>`: undefined when the operands are not comparable. */
export function orderOf(a: Value, b: Value): number | undefined {
  if (a === null || b === null || a === undefined || b === undefined) return undefined;
  const ta = typeOf(a);
  const tb = typeOf(b);
  if (ta === 'number' && tb === 'number') return (a as number) - (b as number);
  if (ta === 'date' || tb === 'date') {
    const da = asDate(a);
    const db = asDate(b);
    return da && db ? da.getTime() - db.getTime() : undefined;
  }
  if (ta === 'string' && tb === 'string') return (a as string) < (b as string) ? -1 : a === b ? 0 : 1;
  if (ta === 'duration' && tb === 'duration') return (a as Duration).totalMs - (b as Duration).totalMs;
  if (ta === 'boolean' && tb === 'boolean') return Number(a) - Number(b);
  return undefined;
}

/** Converts a frontmatter value into an engine value. Strings written as `[[links]]` become links. */
export function fromRaw(raw: unknown, source: BaseDataSource, sourcePath: string): Value {
  if (raw === null || raw === undefined) return null;
  switch (typeof raw) {
    case 'string': {
      if (raw.charCodeAt(0) === 91 || raw.charCodeAt(1) === 91) {
        const m = LINK_RE.exec(raw);
        if (m) return makeLink(source, parseWikilink(m[1]), sourcePath);
      }
      return raw;
    }
    case 'number':
    case 'boolean':
      return raw;
    case 'bigint':
      return Number(raw);
    case 'object': {
      if (raw instanceof Date) return raw;
      if (Array.isArray(raw)) return raw.map((x) => fromRaw(x, source, sourcePath));
      const out: Record<string, Value> = {};
      for (const k of Object.keys(raw as object)) out[k] = fromRaw((raw as Record<string, unknown>)[k], source, sourcePath);
      return out;
    }
    default:
      return null;
  }
}

/** One file as seen by expressions: `file.*`, note properties and the row of a base. */
export class FileValue {
  private fm: Record<string, unknown> | undefined | null = null;
  private noteCache = new Map<string, Value>();
  private cachedLinkTargets: Set<string> | null = null;

  constructor(readonly source: BaseDataSource, readonly rec: FileRecord) {}

  get path(): string {
    return this.rec.path;
  }

  frontmatter(): Record<string, unknown> {
    if (this.fm === null) this.fm = this.source.frontmatter(this.rec.path);
    return this.fm ?? {};
  }

  /** A property by name or dot path; a literal top-level key with the same text wins. */
  raw(name: string): unknown {
    const fm = this.frontmatter();
    if (Object.prototype.hasOwnProperty.call(fm, name) || !name.includes('.')) return fm[name];
    return getPath(fm, name);
  }

  hasProperty(name: string): boolean {
    return this.raw(name) !== undefined;
  }

  /** Frontmatter property by name. */
  note(name: string): Value {
    const cache = this.noteCache;
    let v = cache.get(name);
    if (v !== undefined) return v;
    const raw = this.raw(name);
    if (raw === undefined || raw === null) v = null;
    else {
      v = fromRaw(raw, this.source, this.rec.path);
      if (typeof v === 'string') {
        const t = this.source.propertyType?.(name);
        if (t === 'date' || t === 'datetime') v = parseDateString(v) ?? v;
      }
    }
    cache.set(name, v);
    return v;
  }

  tags(): string[] {
    return this.source.tags(this.rec.path);
  }

  linkSet(): Set<string> {
    return (this.cachedLinkTargets ??= new Set(this.source.linkTargets(this.rec.path)));
  }

  hasTag(wanted: string): boolean {
    const w = (wanted.startsWith('#') ? wanted : '#' + wanted).toLowerCase();
    for (const t of this.tags()) {
      const l = t.toLowerCase();
      if (l === w || l.startsWith(w + '/')) return true;
    }
    return false;
  }

  inFolder(folder: string): boolean {
    const f = folder.replace(/^\/+|\/+$/g, '');
    const mine = this.rec.folder;
    return f === '' || mine === f || mine.startsWith(f + '/');
  }

  /** Value of a `file.*` property. */
  fileProp(name: string): Value {
    const r = this.rec;
    switch (name) {
      case 'name': return r.name;
      case 'basename': return r.basename;
      case 'path': return r.path;
      case 'folder': return r.folder;
      case 'ext': return r.ext;
      case 'size': return r.size;
      case 'ctime': return new Date(r.ctime);
      case 'mtime': return new Date(r.mtime);
      case 'tags': return this.tags();
      case 'links': return this.source.links(r.path).map((l) => makeLink(this.source, l, r.path));
      case 'embeds': return this.source.embeds(r.path).map((l) => makeLink(this.source, l, r.path));
      case 'backlinks': return this.source.backlinks(r.path).map((p) => makeLink(this.source, { path: p }, r.path));
      case 'properties': return fromRaw(this.frontmatter(), this.source, r.path);
      case 'file': return this;
      default: return null;
    }
  }

  asLink(display?: string): LinkValue {
    return new LinkValue(this.rec.path, display, '', this.rec.path);
  }

  toString(): string {
    return this.rec.path;
  }
}
