/**
 * Dot paths into nested frontmatter: `author.name`, `meta.review.status`, `items.0.title`.
 * A key that contains a dot or a backslash escapes it with a backslash (`v1\.2` is the key "v1.2").
 * A segment of digits indexes a list; on a mapping it is an ordinary key.
 *
 * Lookups prefer a literal top-level key over a path, so a note with the key "author.name" keeps
 * meaning what it meant before nested paths existed.
 */

export type PathSegment = string | number;

/** Escapes one key for use as a path segment. */
export function escapeKey(key: string): string {
  return key.replace(/[\\.]/g, (c) => '\\' + c);
}

/** Joins segments into a dot path, escaping dots and backslashes inside keys. */
export function formatPath(segments: readonly PathSegment[]): string {
  return segments.map((s) => (typeof s === 'number' ? String(s) : escapeKey(s))).join('.');
}

/** Splits a dot path into keys, honoring backslash escapes. Every segment comes back as a string. */
export function parsePath(path: string): string[] {
  const out: string[] = [];
  let cur = '';
  for (let i = 0; i < path.length; i++) {
    const c = path[i];
    if (c === '\\' && i + 1 < path.length) cur += path[++i];
    else if (c === '.') {
      out.push(cur);
      cur = '';
    } else cur += c;
  }
  out.push(cur);
  return out;
}

/** True when the path has more than one segment. */
export function isNestedPath(path: string): boolean {
  return parsePath(path).length > 1;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function step(container: unknown, key: string): unknown {
  if (Array.isArray(container)) return /^\d+$/.test(key) ? container[Number(key)] : undefined;
  if (isRecord(container)) return Object.prototype.hasOwnProperty.call(container, key) ? container[key] : undefined;
  return undefined;
}

/**
 * Value at `path` in `obj`, or undefined. A literal top-level key equal to the whole path wins, and
 * key matching is exact first, then case-insensitive at each level.
 */
export function getPath(obj: Record<string, unknown> | undefined | null, path: string): unknown {
  if (!obj) return undefined;
  if (Object.prototype.hasOwnProperty.call(obj, path)) return obj[path];
  let cur: unknown = obj;
  for (const key of parsePath(path)) {
    let next = step(cur, key);
    if (next === undefined && isRecord(cur)) {
      const lower = key.toLowerCase();
      const k = Object.keys(cur).find((x) => x.toLowerCase() === lower);
      if (k !== undefined) next = cur[k];
    }
    if (next === undefined) return undefined;
    cur = next;
  }
  return cur;
}

/** The actual keys (as written in the note) that `path` resolves to, or null when it does not resolve. */
export function resolvePath(obj: Record<string, unknown> | undefined | null, path: string): PathSegment[] | null {
  if (!obj) return null;
  if (Object.prototype.hasOwnProperty.call(obj, path)) return [path];
  const out: PathSegment[] = [];
  let cur: unknown = obj;
  for (const key of parsePath(path)) {
    if (Array.isArray(cur)) {
      if (!/^\d+$/.test(key) || Number(key) >= cur.length) return null;
      out.push(Number(key));
      cur = cur[Number(key)];
      continue;
    }
    if (!isRecord(cur)) return null;
    let k: string | undefined = Object.prototype.hasOwnProperty.call(cur, key) ? key : undefined;
    if (k === undefined) {
      const lower = key.toLowerCase();
      k = Object.keys(cur).find((x) => x.toLowerCase() === lower);
    }
    if (k === undefined) return null;
    out.push(k);
    cur = cur[k];
  }
  return out;
}

/** Keys that reach the prototype chain when assigned. Property names come from note files, which are untrusted. */
function isUnsafeKey(key: string): boolean {
  return key === '__proto__' || key === 'constructor' || key === 'prototype';
}

/**
 * Sets the value at `path`, creating mappings on the way. Existing keys keep their casing.
 * Returns false when a step runs into a scalar or an out-of-range list index.
 */
export function setPath(obj: Record<string, unknown>, path: string, value: unknown): boolean {
  if (Object.prototype.hasOwnProperty.call(obj, path)) {
    obj[path] = value;
    return true;
  }
  const keys = parsePath(path);
  if (keys.some(isUnsafeKey)) return false;
  let cur: unknown = obj;
  for (let i = 0; i < keys.length; i++) {
    const last = i === keys.length - 1;
    const key = keys[i];
    if (Array.isArray(cur)) {
      if (!/^\d+$/.test(key)) return false;
      const n = Number(key);
      if (n > cur.length) return false;
      if (last) cur[n] = value;
      else {
        if (cur[n] === undefined || cur[n] === null) cur[n] = {};
        cur = cur[n];
      }
      continue;
    }
    if (!isRecord(cur)) return false;
    const lower = key.toLowerCase();
    const k = Object.prototype.hasOwnProperty.call(cur, key) ? key : (Object.keys(cur).find((x) => x.toLowerCase() === lower) ?? key);
    const own = Object.prototype.hasOwnProperty.call(cur, k);
    if (last) cur[k] = value;
    else {
      if (!own || cur[k] === undefined || cur[k] === null) cur[k] = {};
      cur = cur[k];
    }
  }
  return true;
}

/** Removes the value at `path`. Returns true when something was removed. */
export function deletePath(obj: Record<string, unknown>, path: string): boolean {
  const resolved = resolvePath(obj, path);
  if (!resolved) return false;
  let cur: unknown = obj;
  for (let i = 0; i < resolved.length - 1; i++) cur = (cur as Record<PathSegment, unknown>)[resolved[i]];
  const last = resolved[resolved.length - 1];
  if (Array.isArray(cur) && typeof last === 'number') cur.splice(last, 1);
  else delete (cur as Record<string, unknown>)[last as string];
  return true;
}

/**
 * Renames the last key of `path` in place (same position among its siblings). Returns false when
 * the path does not resolve, ends in a list index, or a sibling already has the new name.
 */
export function renamePathKey(obj: Record<string, unknown>, path: string, newKey: string): boolean {
  const resolved = resolvePath(obj, path);
  if (!resolved) return false;
  const last = resolved[resolved.length - 1];
  if (typeof last !== 'string') return false;
  let parent: unknown = obj;
  for (let i = 0; i < resolved.length - 1; i++) parent = (parent as Record<PathSegment, unknown>)[resolved[i]];
  if (!isRecord(parent) || isUnsafeKey(newKey)) return false;
  if (newKey === last) return true;
  if (Object.keys(parent).some((k) => k !== last && k.toLowerCase() === newKey.toLowerCase())) return false;
  const entries = Object.entries(parent);
  for (const k of Object.keys(parent)) delete parent[k];
  for (const [k, v] of entries) parent[k === last ? newKey : k] = v;
  return true;
}

export interface PathEntry {
  /** Escaped dot path. */
  path: string;
  depth: number;
  value: unknown;
  /** True for mappings and lists of mappings, which render as groups. */
  group: boolean;
}

function isGroupValue(v: unknown): boolean {
  if (isRecord(v)) return true;
  return Array.isArray(v) && v.length > 0 && v.every(isRecord);
}

/**
 * Every nested path below the top level of `obj`, depth first: mappings contribute their keys,
 * lists of mappings their item indexes. Plain lists are leaves. `limit` caps the output.
 */
export function nestedPaths(obj: Record<string, unknown>, limit = 2000): PathEntry[] {
  const out: PathEntry[] = [];
  const walk = (v: unknown, prefix: PathSegment[]) => {
    if (out.length >= limit) return;
    if (isRecord(v)) {
      for (const [k, x] of Object.entries(v)) {
        const p = [...prefix, k];
        out.push({ path: formatPath(p), depth: p.length - 1, value: x, group: isGroupValue(x) });
        walk(x, p);
      }
    } else if (Array.isArray(v) && isGroupValue(v)) {
      v.forEach((x, i) => {
        const p = [...prefix, i];
        out.push({ path: formatPath(p), depth: p.length - 1, value: x, group: true });
        walk(x, p);
      });
    }
  };
  for (const [k, v] of Object.entries(obj)) if (isGroupValue(v)) walk(v, [k]);
  return out;
}

/** Orders dot paths so children follow their parent and list indexes sort numerically. */
export function comparePaths(a: string, b: string): number {
  const x = parsePath(a);
  const y = parsePath(b);
  for (let i = 0; i < Math.min(x.length, y.length); i++) {
    if (x[i] === y[i]) continue;
    const nx = /^\d+$/.test(x[i]) ? Number(x[i]) : NaN;
    const ny = /^\d+$/.test(y[i]) ? Number(y[i]) : NaN;
    if (!Number.isNaN(nx) && !Number.isNaN(ny)) return nx - ny;
    return x[i].localeCompare(y[i]);
  }
  return x.length - y.length;
}
