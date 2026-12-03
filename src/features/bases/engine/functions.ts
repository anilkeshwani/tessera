import dayjs from 'dayjs';
import { Env, type Fn } from './env';
import {
  Duration,
  EvalError,
  FileValue,
  LinkValue,
  Special,
  addDuration,
  asDate,
  compareValues,
  equals,
  isEmptyValue,
  linkPath,
  parseDateString,
  parseDuration,
  parseWikilink,
  toStr,
  truthy,
  typeOf,
  type Value,
  type ValueType,
} from './values';

/** Functions and fields documented in the reference whose exact behavior could not be confirmed. */
export const UNCONFIRMED_FUNCTIONS: string[] = [
  'list.mean (docs example only)',
  'list.sum',
  'list.min',
  'list.max',
  'string.upper',
  'string.title (rest of each word is lowercased)',
  'duration fields days/hours/minutes/seconds/milliseconds',
  'this (shape of the object; file fields and frontmatter keys are both readable)',
  'list.flat (flattens fully)',
  'Stddev summary (population deviation)',
];

type Args = Value[];
type Method = (recv: any, args: Args, env: Env) => Value;
type LazyMethod = (recv: any, args: Fn[], env: Env) => Value;
interface Entry {
  f: Method | LazyMethod;
  lazy?: boolean;
}

const table = (): Record<string, Entry> => Object.create(null);
const eager = (f: Method): Entry => ({ f });
const lazy = (f: LazyMethod): Entry => ({ f, lazy: true });

function num(v: Value, what = 'number'): number {
  if (typeof v !== 'number') throw new EvalError(`Expected a ${what}`);
  return v;
}
function str(v: Value): string {
  if (typeof v !== 'string') throw new EvalError('Expected a string');
  return v;
}
/** Variadic arguments may also arrive as one list. */
function spread(args: Args): Value[] {
  return args.length === 1 && Array.isArray(args[0]) ? (args[0] as Value[]) : args;
}

function toRegexOrString(v: Value): RegExp | string {
  if (v instanceof RegExp || typeof v === 'string') return v;
  throw new EvalError('Expected a string or regular expression');
}

export function lookupFile(env: Env, v: Value): FileValue | null {
  if (v instanceof FileValue) return v;
  const src = env.scope.source;
  if (v instanceof LinkValue) {
    const p = v.resolved;
    const rec = p ? src.record(p) : undefined;
    return rec ? new FileValue(src, rec) : null;
  }
  if (typeof v === 'string') {
    const text = v.replace(/^\[\[|\]\]$/g, '');
    const { path } = parseWikilink(text);
    const hit = src.record(path) ? path : src.resolve(path, env.row?.rec.path ?? '');
    const rec = hit ? src.record(hit) : undefined;
    return rec ? new FileValue(src, rec) : null;
  }
  return null;
}

function relative(d: Date, now: Date): string {
  const diff = d.getTime() - now.getTime();
  const abs = Math.abs(diff);
  const units: [Intl.RelativeTimeFormatUnit, number][] = [
    ['year', 31557600000], ['month', 2629800000], ['week', 604800000], ['day', 86400000], ['hour', 3600000], ['minute', 60000], ['second', 1000],
  ];
  const rtf = new Intl.RelativeTimeFormat('en', { numeric: 'auto' });
  for (const [u, size] of units) if (abs >= size || u === 'second') return rtf.format(Math.round(diff / size), u);
  return '';
}

// ---- any ----
const ANY = table();
ANY.isTruthy = eager((r) => truthy(r));
ANY['toString'] = eager((r) => toStr(r));
ANY.isType = eager((r, a) => {
  const want = str(a[0]);
  const t = typeOf(r);
  return t === want || (want === 'array' && t === 'list') || (want === 'boolean' && t === 'boolean');
});

// ---- string ----
const STRING = table();
STRING.contains = eager((s: string, a) => s.includes(str(a[0])));
STRING.containsAll = eager((s: string, a) => spread(a).every((x) => s.includes(str(x))));
STRING.containsAny = eager((s: string, a) => spread(a).some((x) => s.includes(str(x))));
STRING.startsWith = eager((s: string, a) => s.startsWith(str(a[0])));
STRING.endsWith = eager((s: string, a) => s.endsWith(str(a[0])));
STRING.isEmpty = eager((s: string) => s.length === 0);
STRING.lower = eager((s: string) => s.toLowerCase());
STRING.upper = eager((s: string) => s.toUpperCase());
STRING.title = eager((s: string) => s.toLowerCase().replace(/(^|[\s\-_/])(\p{L})/gu, (_m, p, c) => p + c.toUpperCase()));
STRING.trim = eager((s: string) => s.trim());
STRING.repeat = eager((s: string, a) => {
  const count = Math.max(0, Math.floor(num(a[0])));
  if (s.length * count > MAX_STRING_LENGTH) throw new EvalError(`repeat() result would exceed ${MAX_STRING_LENGTH} characters`);
  return s.repeat(count);
});
STRING.reverse = eager((s: string) => [...s].reverse().join(''));
STRING.slice = eager((s: string, a) => s.slice(num(a[0]), a[1] === undefined || a[1] === null ? undefined : num(a[1])));
STRING.split = eager((s: string, a) => {
  const sep = toRegexOrString(a[0]);
  const n = a[1] === undefined || a[1] === null ? undefined : num(a[1]);
  return s.split(sep as string, n);
});
STRING.replace = eager((s: string, a) => {
  const pat = toRegexOrString(a[0]);
  const rep = str(a[1]);
  if (typeof pat === 'string') return s.split(pat).join(rep);
  return s.replace(pat, rep);
});

// ---- number ----
const NUMBER = table();
NUMBER.abs = eager((n: number) => Math.abs(n));
NUMBER.ceil = eager((n: number) => Math.ceil(n));
NUMBER.floor = eager((n: number) => Math.floor(n));
NUMBER.round = eager((n: number, a) => {
  if (a[0] === undefined || a[0] === null) return Math.round(n);
  const f = 10 ** num(a[0]);
  return Math.round(n * f) / f;
});
NUMBER.toFixed = eager((n: number, a) => n.toFixed(num(a[0])));
NUMBER.isEmpty = eager(() => false);

// ---- boolean ----
const BOOLEAN = table();

// ---- list ----
const LIST = table();
const contains = (l: Value[], x: Value) => l.some((e) => equals(e, x));
LIST.contains = eager((l: Value[], a) => contains(l, a[0]));
LIST.containsAll = eager((l: Value[], a) => spread(a).every((x) => contains(l, x)));
LIST.containsAny = eager((l: Value[], a) => spread(a).some((x) => contains(l, x)));
LIST.filter = lazy((l: Value[], a, env) => {
  if (!a[0]) throw new EvalError('filter needs an expression');
  const out: Value[] = [];
  l.forEach((value, index) => {
    if (truthy(env.withLocals({ value, index }, () => a[0](env)))) out.push(value);
  });
  return out;
});
LIST.map = lazy((l: Value[], a, env) => {
  if (!a[0]) throw new EvalError('map needs an expression');
  return l.map((value, index) => env.withLocals({ value, index }, () => a[0](env)));
});
LIST.reduce = lazy((l: Value[], a, env) => {
  if (!a[0]) throw new EvalError('reduce needs an expression');
  let acc: Value = a[1] ? a[1](env) : null;
  l.forEach((value, index) => {
    acc = env.withLocals({ value, index, acc }, () => a[0](env));
  });
  return acc;
});
LIST.flat = eager((l: Value[]) => (l as any[]).flat(Infinity) as Value[]);
LIST.join = eager((l: Value[], a) => l.map(toStr).join(a[0] === undefined || a[0] === null ? ',' : str(a[0])));
LIST.reverse = eager((l: Value[]) => [...l].reverse());
LIST.slice = eager((l: Value[], a) => l.slice(num(a[0] ?? 0), a[1] === undefined || a[1] === null ? undefined : num(a[1])));
LIST.sort = eager((l: Value[]) => [...l].sort((x, y) => (x === null ? 1 : y === null ? -1 : compareValues(x, y))));
LIST.unique = eager((l: Value[]) => {
  const out: Value[] = [];
  const seen = new Set<unknown>();
  for (const x of l) {
    if (x === null || typeof x !== 'object') {
      if (seen.has(x)) continue;
      seen.add(x);
      out.push(x);
    } else if (!contains(out, x)) out.push(x);
  }
  return out;
});
LIST.isEmpty = eager((l: Value[]) => l.length === 0);
const numbers = (l: Value[]) => l.filter((x): x is number => typeof x === 'number');
LIST.sum = eager((l: Value[]) => numbers(l).reduce((s, x) => s + x, 0));
LIST.mean = eager((l: Value[]) => {
  const n = numbers(l);
  return n.length ? n.reduce((s, x) => s + x, 0) / n.length : null;
});
LIST.min = eager((l: Value[]) => {
  const n = numbers(l);
  return n.length ? Math.min(...n) : null;
});
LIST.max = eager((l: Value[]) => {
  const n = numbers(l);
  return n.length ? Math.max(...n) : null;
});

// ---- date ----
const DATE = table();
DATE.date = eager((d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()));
DATE.format = eager((d: Date, a) => dayjs(d).format(str(a[0])));
DATE.time = eager((d: Date) => dayjs(d).format('HH:mm:ss'));
DATE.relative = eager((d: Date, _a, env) => relative(d, env.scope.now));
DATE.isEmpty = eager(() => false);

const DATE_FIELDS: Record<string, (d: Date) => number> = {
  year: (d) => d.getFullYear(),
  month: (d) => d.getMonth() + 1,
  day: (d) => d.getDate(),
  hour: (d) => d.getHours(),
  minute: (d) => d.getMinutes(),
  second: (d) => d.getSeconds(),
  millisecond: (d) => d.getMilliseconds(),
};
const DURATION_FIELDS: Record<string, number> = { milliseconds: 1, seconds: 1000, minutes: 60000, hours: 3600000, days: 86400000, weeks: 604800000 };

// ---- link / file / object / regexp / duration ----
const LINK = table();
LINK.asFile = eager((l: LinkValue, _a, env) => lookupFile(env, l));
LINK.linksTo = eager((l: LinkValue, a) => {
  const target = linkPath(a[0]);
  return target !== null && l.resolved === target;
});

const FILE = table();
FILE.asLink = eager((f: FileValue, a) => f.asLink(a[0] === undefined || a[0] === null ? undefined : str(a[0])));
FILE.hasLink = eager((f: FileValue, a, env) => {
  const arg = a[0];
  let target = linkPath(arg);
  if (target === null && typeof arg === 'string') target = env.scope.source.record(arg) ? arg : env.scope.source.resolve(arg.replace(/^\[\[|\]\]$/g, ''), f.rec.path);
  return target !== null && f.linkSet().has(target);
});
FILE.hasProperty = eager((f: FileValue, a) => f.hasProperty(str(a[0])));
FILE.hasTag = eager((f: FileValue, a) => spread(a).some((t) => typeof t === 'string' && f.hasTag(t)));
FILE.inFolder = eager((f: FileValue, a) => f.inFolder(str(a[0])));
FILE.isEmpty = eager(() => false);

const OBJECT = table();
OBJECT.isEmpty = eager((o: Record<string, Value>) => Object.keys(o).length === 0);
OBJECT.keys = eager((o: Record<string, Value>) => Object.keys(o));
OBJECT.values = eager((o: Record<string, Value>) => Object.values(o));

const REGEXP = table();
REGEXP.matches = eager((r: RegExp, a) => {
  const re = new RegExp(r.source, r.flags.replace(/[gy]/g, ''));
  // Bounds the cost of a backtracking pattern; long values are tested on their head only.
  return re.test(str(a[0]).slice(0, MAX_REGEX_SUBJECT));
});

const TABLES: Partial<Record<ValueType, Record<string, Entry>>> = {
  string: STRING, number: NUMBER, boolean: BOOLEAN, list: LIST, date: DATE, link: LINK, file: FILE, object: OBJECT, regexp: REGEXP,
};

const NULL_METHODS = table();
NULL_METHODS.isEmpty = eager(() => true);
NULL_METHODS.isTruthy = eager(() => false);
NULL_METHODS['toString'] = eager(() => '');
NULL_METHODS.isType = ANY.isType;

/** Calls `recv.name(...args)`. Lazy entries (filter, map, reduce) get the argument closures instead of values. */
export function callMethod(recv: Value, name: string, args: Fn[], env: Env): Value {
  if (recv === null || recv === undefined) {
    const e = NULL_METHODS[name];
    if (!e) return null;
    return (e.f as Method)(null, args.map((a) => a(env)), env);
  }
  const t = typeOf(recv);
  let target: Value = recv;
  let entry = TABLES[t]?.[name];
  if (!entry && t === 'link' && (recv as LinkValue).isUrl) {
    entry = STRING[name];
    target = (recv as LinkValue).target;
  }
  if (!entry && t === 'string' && DATE[name]) {
    const d = parseDateString(recv as string);
    if (d) {
      entry = DATE[name];
      target = d;
    }
  }
  entry ??= ANY[name];
  if (!entry) throw new EvalError(`Unknown method "${name}" on ${t}`);
  if (entry.lazy) return (entry.f as LazyMethod)(target, args, env);
  return (entry.f as Method)(target, args.map((a) => a(env)), env);
}

/** Reads `recv.name`. */
export function getField(recv: Value, name: string, env: Env): Value {
  if (recv === null || recv === undefined) return null;
  switch (typeOf(recv)) {
    case 'string':
      if (name === 'length') return (recv as string).length;
      return null;
    case 'list':
      return name === 'length' ? (recv as Value[]).length : null;
    case 'file': {
      const f = recv as FileValue;
      return f.fileProp(name);
    }
    case 'date':
      return DATE_FIELDS[name]?.(recv as Date) ?? null;
    case 'duration': {
      const f = DURATION_FIELDS[name];
      return f ? (recv as Duration).totalMs / f : null;
    }
    case 'link': {
      const l = recv as LinkValue;
      if (name === 'length' && l.isUrl) return l.target.length;
      return null;
    }
    case 'object':
      return Object.hasOwn(recv as object, name) ? (recv as Record<string, Value>)[name] : null;
    default:
      return null;
  }
}

// ---- globals ----
type Global = { f: (args: Args, env: Env) => Value; lazy?: false } | { f: (args: Fn[], env: Env) => Value; lazy: true };

export const GLOBALS: Record<string, Global> = Object.assign(Object.create(null), {
  if: { lazy: true, f: (a: Fn[], env: Env) => (truthy(a[0]?.(env) ?? null) ? (a[1]?.(env) ?? null) : (a[2]?.(env) ?? null)) },
  now: { f: (_a: Args, env: Env) => new Date(env.scope.now.getTime()) },
  today: { f: (_a: Args, env: Env) => new Date(env.scope.now.getFullYear(), env.scope.now.getMonth(), env.scope.now.getDate()) },
  date: {
    f: (a: Args) => {
      const v = a[0];
      if (v instanceof Date) return v;
      const d = typeof v === 'string' ? parseDateString(v) : null;
      if (!d) throw new EvalError(`Invalid date "${toStr(v ?? null)}"`);
      return d;
    },
  },
  duration: {
    f: (a: Args) => {
      const d = typeof a[0] === 'string' ? parseDuration(a[0]) : a[0] instanceof Duration ? a[0] : null;
      if (!d) throw new EvalError(`Invalid duration "${toStr(a[0] ?? null)}"`);
      return d;
    },
  },
  number: {
    f: (a: Args) => {
      const v = a[0] ?? null;
      if (v === null) return null;
      if (typeof v === 'number') return v;
      if (typeof v === 'boolean') return v ? 1 : 0;
      if (v instanceof Date) return v.getTime();
      if (typeof v === 'string') {
        const n = v.trim() === '' ? NaN : Number(v);
        if (Number.isNaN(n)) throw new EvalError(`Cannot convert "${v}" to a number`);
        return n;
      }
      throw new EvalError('Cannot convert value to a number');
    },
  },
  min: { f: (a: Args) => minmax(a, Math.min) },
  max: { f: (a: Args) => minmax(a, Math.max) },
  random: { f: () => Math.random() },
  link: {
    f: (a: Args, env: Env) => {
      const v = a[0] ?? null;
      const display = typeof a[1] === 'string' ? a[1] : undefined;
      if (v instanceof LinkValue) return display ? new LinkValue(v.target, display, v.subpath, v.resolved, v.isUrl) : v;
      if (v instanceof FileValue) return v.asLink(display);
      if (typeof v !== 'string') throw new EvalError('link() needs a path, file or URL');
      if (/^[a-z][a-z0-9+.-]*:/i.test(v) && !/^[a-z]:[\\/]/i.test(v)) {
        if (!isSafeExternalUrl(v)) throw new EvalError('link() accepts only http, https and mailto URLs');
        return new LinkValue(v, display, '', null, true);
      }
      const w = parseWikilink(v.replace(/^\[\[|\]\]$/g, ''));
      return new LinkValue(w.path, display ?? w.display, w.subpath, w.path ? env.scope.source.resolve(w.path, env.row?.rec.path ?? '') : null);
    },
  },
  file: { f: (a: Args, env: Env) => lookupFile(env, a[0] ?? null) },
  image: { f: (a: Args) => new Special('image', a[0] instanceof LinkValue ? (a[0].resolved ?? a[0].target) : str(a[0] ?? null)) },
  icon: { f: (a: Args) => new Special('icon', str(a[0] ?? null)) },
  html: { f: (a: Args) => new Special('html', str(a[0] ?? null)) },
  escapeHTML: {
    f: (a: Args) => str(a[0] ?? null).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!),
  },
  list: { f: (a: Args) => (a[0] === undefined || a[0] === null ? [] : Array.isArray(a[0]) ? a[0] : [a[0]]) },
}) as Record<string, Global>;

function minmax(a: Args, op: (...n: number[]) => number): Value {
  const items = spread(a).filter((x) => x !== null);
  if (!items.length) return null;
  const nums = items.map((x) => num(x));
  return op(...nums);
}

export { addDuration, asDate, isEmptyValue, DATE_FIELDS };

/** Caps that keep a hostile or careless formula from freezing the app. */
export const MAX_STRING_LENGTH = 100_000;
export const MAX_REGEX_SUBJECT = 10_000;
export const MAX_REGEX_SOURCE = 500;

/** True for the only URL schemes a base may turn into a clickable external link. */
export function isSafeExternalUrl(raw: string): boolean {
  try {
    const p = new URL(raw.trim()).protocol;
    return p === 'http:' || p === 'https:' || p === 'mailto:';
  } catch {
    return false;
  }
}
