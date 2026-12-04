import { splitFrontmatter, updateFrontmatter } from '@/core/frontmatter';
import { parseMarkdown } from '@/core/metadata/parse';

/**
 * Tag edits in one note. Inline tags come from the same parser the index uses, so a tag in code,
 * inline code, a URL, a link target or a heading anchor is never touched, and the preview counts
 * match what the tags pane shows. Frontmatter `tags` (string, flow list or block list, with or
 * without "#") change item by item through the surgical frontmatter writer.
 *
 * Matching is case-insensitive and covers nested children: renaming "work" also renames
 * "work/meeting". The new name keeps the casing the user typed; children keep their own suffix.
 */
export type TagChange = { kind: 'rename'; from: string; to: string } | { kind: 'delete'; tag: string };

export interface TagEditResult {
  text: string;
  /** Tags changed, inline and in frontmatter. */
  count: number;
}

const bare = (t: string) => t.trim().replace(/^#/, '');

/** New bare name for `tag` under `change`: undefined when untouched, null when deleted. */
export function mapTag(tag: string, change: TagChange): string | null | undefined {
  const name = bare(tag);
  const lower = name.toLowerCase();
  const target = bare(change.kind === 'rename' ? change.from : change.tag).toLowerCase();
  if (lower !== target && !lower.startsWith(target + '/')) return undefined;
  if (change.kind === 'delete') return null;
  return bare(change.to) + name.slice(target.length);
}

/** Rewrites a frontmatter `tags` string ("a, b" or "a b"), keeping its separators where it can. */
function rewriteTagString(v: string, change: TagChange): { value: string; count: number } {
  let count = 0;
  const tokens = v.split(/([,\s]+)/);
  const kept: string[] = [];
  let removed = false;
  for (let i = 0; i < tokens.length; i += 2) {
    const tok = tokens[i];
    if (!tok) continue;
    const hash = tok.startsWith('#');
    const m = mapTag(tok, change);
    if (m === undefined) kept.push(tok);
    else {
      count++;
      if (m === null) removed = true;
      else kept.push((hash ? '#' : '') + m);
    }
  }
  if (!count) return { value: v, count };
  const lowerSeen = new Set<string>();
  const deduped = kept.filter((t) => {
    const l = bare(t).toLowerCase();
    if (lowerSeen.has(l)) return false;
    lowerSeen.add(l);
    return true;
  });
  if (!removed && deduped.length === kept.length) {
    // Same tokens in the same places: swap them in without touching separators.
    let j = 0;
    return { value: tokens.map((t, i) => (i % 2 === 0 && t ? kept[j++] : t)).join(''), count };
  }
  const sep = v.includes(',') ? ', ' : ' ';
  return { value: deduped.join(sep), count };
}

/** Rewrites a frontmatter `tags` list item by item. Items that end up equal to another are dropped. */
function rewriteTagList(list: unknown[], change: TagChange): { value: unknown[]; count: number } {
  let count = 0;
  const out: { v: unknown; changed: boolean }[] = [];
  for (const item of list) {
    if (typeof item !== 'string' && typeof item !== 'number') {
      out.push({ v: item, changed: false });
      continue;
    }
    const s = String(item);
    const m = mapTag(s, change);
    if (m === undefined) out.push({ v: item, changed: false });
    else {
      count++;
      if (m !== null) out.push({ v: (s.trim().startsWith('#') ? '#' : '') + m, changed: true });
    }
  }
  if (!count) return { value: list, count };
  const key = (v: unknown) => (typeof v === 'string' || typeof v === 'number' ? bare(String(v)).toLowerCase() : null);
  // A renamed item that now equals another item is a merge: keep the other one.
  const value = out
    .filter((e, i) => {
      if (!e.changed) return true;
      const k = key(e.v);
      return !out.some((o, j) => j !== i && key(o.v) === k && (!o.changed || j < i));
    })
    .map((e) => e.v);
  return { value, count };
}

export function applyTagChange(text: string, change: TagChange): TagEditResult {
  const cache = parseMarkdown(text);
  const edits: { start: number; end: number; text: string }[] = [];
  for (const t of cache.tags) {
    const m = mapTag(t.tag, change);
    if (m === undefined) continue;
    let { start, end } = t.pos;
    if (m === null) {
      // Take one neighboring space with the tag so no double space is left behind.
      if (start > 0 && (text[start - 1] === ' ' || text[start - 1] === '\t')) start--;
      else if (text[end] === ' ' || text[end] === '\t') end++;
    }
    edits.push({ start, end, text: m === null ? '' : '#' + m });
  }
  let out = text;
  for (const e of edits.sort((a, b) => b.start - a.start)) out = out.slice(0, e.start) + e.text + out.slice(e.end);
  let count = edits.length;

  const fm = cache.frontmatter;
  if (fm && 'tags' in fm && splitFrontmatter(out).yaml !== null) {
    const v = fm.tags;
    const r = Array.isArray(v) ? rewriteTagList(v, change) : typeof v === 'string' ? rewriteTagString(v, change) : null;
    if (r && r.count) {
      out = updateFrontmatter(out, (data) => {
        data.tags = r.value;
      });
      count += r.count;
    }
  }
  return { text: out, count };
}

/** Every tag a note uses (inline and frontmatter), lowercased with "#", including ancestors of nested tags. */
export function noteTagKeys(text: string): Set<string> {
  const cache = parseMarkdown(text);
  const out = new Set<string>();
  const add = (t: string) => {
    const parts = bare(t).toLowerCase().split('/');
    for (let i = 1; i <= parts.length; i++) if (parts[i - 1]) out.add('#' + parts.slice(0, i).join('/'));
  };
  for (const t of cache.tags) add(t.tag);
  const v = cache.frontmatter?.tags;
  if (Array.isArray(v)) for (const x of v) add(String(x));
  else if (typeof v === 'string') for (const x of v.split(/[,\s]+/)) if (x) add(x);
  return out;
}
