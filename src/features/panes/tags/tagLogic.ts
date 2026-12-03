import { splitFrontmatter, updateFrontmatter } from '@/core/frontmatter';
import { parseMarkdown } from '@/core/metadata/parse';

export type TagSort = 'name-asc' | 'name-desc' | 'count-desc' | 'count-asc';

export interface TagNode {
  /** Last path segment, e.g. "child" for "#parent/child". */
  name: string;
  /** Lowercased key with the leading "#". */
  full: string;
  /** Files using the tag or a nested child. */
  count: number;
  children: TagNode[];
}

export interface TagRow {
  node: TagNode;
  depth: number;
  hasChildren: boolean;
  expanded: boolean;
}

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

function comparer(sort: TagSort): (a: TagNode, b: TagNode) => number {
  switch (sort) {
    case 'name-desc': return (a, b) => collator.compare(b.name, a.name);
    case 'count-desc': return (a, b) => b.count - a.count || collator.compare(a.name, b.name);
    case 'count-asc': return (a, b) => a.count - b.count || collator.compare(a.name, b.name);
    default: return (a, b) => collator.compare(a.name, b.name);
  }
}

/** Builds the nested tree from `tagCounts()`. Missing ancestors are created with the largest child count. */
export function buildTagTree(counts: ReadonlyMap<string, number>, sort: TagSort = 'name-asc'): TagNode[] {
  const nodes = new Map<string, TagNode>();
  const roots: TagNode[] = [];
  const get = (full: string): TagNode => {
    let n = nodes.get(full);
    if (n) return n;
    const i = full.lastIndexOf('/');
    n = { name: i < 0 ? full.slice(1) : full.slice(i + 1), full, count: 0, children: [] };
    nodes.set(full, n);
    if (i < 0) roots.push(n);
    else get(full.slice(0, i)).children.push(n);
    return n;
  };
  for (const [tag, count] of counts) get(tag).count = count;
  for (const n of nodes.values()) {
    if (n.count === 0 && n.children.length) n.count = Math.max(...n.children.map((c) => c.count));
  }
  const cmp = comparer(sort);
  const sortRec = (list: TagNode[]) => {
    list.sort(cmp);
    for (const n of list) sortRec(n.children);
  };
  sortRec(roots);
  return roots;
}

/** One node per tag with no nesting, for the flat view. */
export function flatTags(counts: ReadonlyMap<string, number>, sort: TagSort = 'name-asc'): TagNode[] {
  const out = [...counts].map(([full, count]) => ({ name: full.slice(1), full, count, children: [] as TagNode[] }));
  return out.sort(comparer(sort));
}

/** Visible rows for the virtual list. A non-empty `filter` keeps matching tags and their ancestors, all expanded. */
export function visibleRows(roots: TagNode[], expanded: ReadonlySet<string>, filter = ''): TagRow[] {
  const q = filter.trim().replace(/^#/, '').toLowerCase();
  const rows: TagRow[] = [];
  const matches = (n: TagNode): boolean => n.full.includes(q) || n.children.some(matches);
  const walk = (list: TagNode[], depth: number) => {
    for (const n of list) {
      if (q && !matches(n)) continue;
      const open = q ? true : expanded.has(n.full);
      rows.push({ node: n, depth, hasChildren: n.children.length > 0, expanded: open });
      if (open && n.children.length) walk(n.children, depth + 1);
    }
  };
  walk(roots, 0);
  return rows;
}

/** Characters allowed in a tag name: letters, digits, "_", "-" and "/", with at least one non-digit. */
export function isValidTagName(name: string): boolean {
  const n = name.replace(/^#/, '');
  return /^[\p{L}\p{N}_/-]+$/u.test(n) && /[^\p{N}/]/u.test(n) && !n.startsWith('/') && !n.endsWith('/') && !n.includes('//');
}

function rewriteOne(tag: string, from: string, to: string): string | null {
  const bare = tag.replace(/^#/, '');
  const lower = bare.toLowerCase();
  if (lower === from) return to;
  if (lower.startsWith(`${from}/`)) return to + bare.slice(from.length);
  return null;
}

export interface TagRewrite {
  text: string;
  /** Number of tags changed, inline and in frontmatter. */
  changed: number;
}

/**
 * Renames `from` (and every nested child) to `to` in one note: inline `#tags` outside code, and
 * frontmatter `tags` entries. Both names are given without "#" and compared case-insensitively.
 */
export function rewriteTagInText(text: string, fromTag: string, toTag: string): TagRewrite {
  const from = fromTag.replace(/^#/, '').toLowerCase();
  const to = toTag.replace(/^#/, '');
  let changed = 0;
  let out = text;
  const cache = parseMarkdown(text);
  const edits = cache.tags
    .map((t) => ({ t, next: rewriteOne(t.tag, from, to) }))
    .filter((e): e is { t: (typeof cache.tags)[number]; next: string } => e.next !== null)
    .sort((a, b) => b.t.pos.start - a.t.pos.start);
  for (const e of edits) {
    out = `${out.slice(0, e.t.pos.start)}#${e.next}${out.slice(e.t.pos.end)}`;
    changed++;
  }
  if (splitFrontmatter(out).yaml !== null) {
    const fm = cache.frontmatter ?? {};
    const keys = Object.keys(fm).filter((k) => k.toLowerCase() === 'tags' || k.toLowerCase() === 'tag');
    const needs = keys.some((k) => frontmatterTagList(fm[k]).some((t) => rewriteOne(t, from, to) !== null));
    if (needs) {
      let fmChanged = 0;
      out = updateFrontmatter(out, (data) => {
        for (const k of keys) {
          const v = data[k];
          const list = frontmatterTagList(v);
          const next = list.map((t) => {
            const r = rewriteOne(t, from, to);
            if (r !== null) fmChanged++;
            return r ?? t;
          });
          const deduped = next.filter((t, i) => next.findIndex((u) => u.toLowerCase() === t.toLowerCase()) === i);
          data[k] = Array.isArray(v) ? deduped : typeof v === 'string' && !/[,\s]/.test(v.trim()) ? deduped[0] : deduped;
        }
      });
      changed += fmChanged;
    }
  }
  return { text: out, changed };
}

/** Frontmatter tag values as a list: a YAML list, or a string split on commas and spaces. */
export function frontmatterTagList(v: unknown): string[] {
  if (Array.isArray(v)) return v.map((x) => String(x).trim().replace(/^#/, '')).filter(Boolean);
  if (typeof v === 'string') return v.split(/[,\s]+/).map((x) => x.replace(/^#/, '')).filter(Boolean);
  return [];
}
