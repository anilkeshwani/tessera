import { applyTagChange } from './tagRewrite';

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

/**
 * Tags that are almost always not meant as tags: only digits, dashes and slashes ("#2024", "#1-5"), or a hex
 * color code ("#a1b2c3", with a digit so that words such as "#bad" and "#face" stay). The pane hides them by default.
 */
export function isJunkTag(tag: string): boolean {
  const t = tag.replace(/^#/, '');
  if (/^[\d\-/._]+$/.test(t)) return true;
  return [3, 4, 6, 8].includes(t.length) && /^[0-9a-f]+$/i.test(t) && /\d/.test(t) && /[a-f]/i.test(t);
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
  const r = applyTagChange(text, { kind: 'rename', from: fromTag, to: toTag });
  return { text: r.text, changed: r.count };
}

/** Frontmatter tag values as a list: a YAML list, or a string split on commas and spaces. */
export function frontmatterTagList(v: unknown): string[] {
  if (Array.isArray(v)) return v.map((x) => String(x).trim().replace(/^#/, '')).filter(Boolean);
  if (typeof v === 'string') return v.split(/[,\s]+/).map((x) => x.replace(/^#/, '')).filter(Boolean);
  return [];
}
