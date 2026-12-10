import type { BlockRef, DiagramLinkLocation, FileCache, FootnoteRef, HeadingRef, LinkRef, Pos, SectionRef, SectionType, TagRef, TaskRef } from './types';

/**
 * A note's FileCache in about a sixth of the memory: every number in one byte array and every string
 * concatenated into one string, instead of hundreds of small objects. The numbers are the layout below,
 * stored as unsigned LEB128 varints with each position written as a delta from the previous record's, so
 * most take one or two bytes. The frontmatter stays an object because property readers walk it often.
 * Survives structured clone and IndexedDB; `b.buffer` can be transferred.
 */
export interface PackedCache {
  b: Uint8Array;
  s: string;
  fm?: Record<string, unknown>;
  diagramLinks?: Record<number, DiagramLinkLocation>;
  diagramIncomplete?: true;
}

/** Bump when the layout below changes; persisted packs carry it in their first byte. */
export const PACK_FORMAT = 3;

// Header slots. The layout is shared with `packWrite.ts`, which builds packs.
export const H_FORMAT = 0;
export const H_WORDS = 1;
export const H_CHARS = 2;
export const H_FMPOS = 3; // 1 when frontmatterPos is present, then start, end, line
export const H_COUNTS = 7; // links, embeds, headings, tags, blocks, tasks, sections, footnotes
export const H_STR = 15; // string offset where each group starts, same order
export const HEAD = 23;

export const G_LINKS = 0;
export const G_EMBEDS = 1;
export const G_HEADINGS = 2;
export const G_TAGS = 3;
export const G_BLOCKS = 4;
export const G_TASKS = 5;
export const G_SECTIONS = 6;
export const G_FOOTNOTES = 7;
export const GROUPS = 8;

// Ints per record: three for the position, then the fields named below.
export const SIZE = [10, 10, 5, 4, 4, 6, 5, 4];
// Link: flags, then lengths of path, subpath, display, original, frontmatterKey, type. Optional strings
// store length + 1, with 0 for absent, so no value is negative.
export const L_EMBED = 1;
export const L_MARKDOWN = 2;
export const L_DISPLAY = 4;
export const L_FMKEY = 8;
export const L_TYPE = 16;
/** `original` is not stored because it equals the wikilink rebuilt from the other fields. */
export const L_ORIGINAL_DERIVED = 32;

export const SECTION_TYPES: SectionType[] = [
  'yaml', 'heading', 'paragraph', 'list', 'code', 'callout', 'blockquote', 'table', 'math', 'thematicBreak', 'html', 'footnoteDefinition', 'comment',
];
export const SECTION_CODE = new Map(SECTION_TYPES.map((t, i) => [t, i]));

export function wikiOriginal(l: Pick<LinkRef, 'path' | 'subpath' | 'display' | 'embed'>): string {
  return (l.embed ? '![[' : '[[') + l.path + l.subpath + (l.display !== undefined ? '|' + l.display : '') + ']]';
}

/** True for packs written with the current layout (persisted ones may be older). */
export function isCurrentPack(p: unknown): p is PackedCache {
  const v = p as PackedCache | null;
  return !!v && v.b instanceof Uint8Array && v.b.length >= HEAD && v.b[0] === PACK_FORMAT && typeof v.s === 'string';
}

const unzig = (v: number) => (v & 1 ? -(v + 1) / 2 : v / 2);

function decode(b: Uint8Array): Int32Array {
  let i = 0;
  const get = () => {
    let v = 0;
    let mul = 1;
    for (;;) {
      const x = b[i++];
      v += (x & 0x7f) * mul;
      if (x < 0x80) return v;
      mul *= 128;
    }
  };
  const head: number[] = [];
  for (let h = 0; h < HEAD; h++) head.push(get());
  let len = HEAD;
  for (let g = 0; g < GROUPS; g++) len += head[H_COUNTS + g] * SIZE[g];
  const n = new Int32Array(len);
  n.set(head);
  let k = HEAD;
  for (let g = 0; g < GROUPS; g++) {
    let start = 0;
    let line = 0;
    for (let r = 0; r < head[H_COUNTS + g]; r++, k += SIZE[g]) {
      start = n[k] = start + unzig(get());
      n[k + 1] = start + unzig(get());
      line = n[k + 2] = line + unzig(get());
      for (let f = 3; f < SIZE[g]; f++) n[k + f] = get();
    }
  }
  return n;
}

// Readers often take several fields of one note in a row (a view, the search structure), so the last decode is kept.
let lastPack: PackedCache | null = null;
let lastNums: Int32Array = new Int32Array(0);

export function nums(p: PackedCache): Int32Array {
  if (p !== lastPack) {
    lastNums = decode(p.b);
    lastPack = p;
  }
  return lastNums;
}

export type Nums = Int32Array;

export function groupStart(n: Nums, g: number): number {
  let k = HEAD;
  for (let i = 0; i < g; i++) k += n[H_COUNTS + i] * SIZE[i];
  return k;
}

/** Calls `fn` once per record of group `g` with the record's int offset and its string cursor. */
export function walk(p: PackedCache, g: number, fn: (k: number, read: (len: number) => string, opt: (len1: number) => string | undefined) => void): void {
  const n = nums(p);
  const s = p.s;
  let so = n[H_STR + g];
  const read = (len: number): string => {
    const v = s.slice(so, so + len);
    so += len;
    return v;
  };
  const opt = (len1: number): string | undefined => (len1 ? read(len1 - 1) : undefined);
  const count = n[H_COUNTS + g];
  const size = SIZE[g];
  let k = groupStart(n, g);
  for (let i = 0; i < count; i++, k += size) fn(k, read, opt);
}

const posAt = (n: Nums, k: number): Pos => ({ start: n[k], end: n[k + 1], line: n[k + 2] });

function decodeLinkGroup(p: PackedCache, g: number): LinkRef[] {
  const out: LinkRef[] = [];
  const n = nums(p);
  walk(p, g, (k, read, opt) => {
    const flags = n[k + 3];
    const path = read(n[k + 4]);
    const subpath = read(n[k + 5]);
    const display = opt(n[k + 6]);
    const stored = opt(n[k + 7]);
    const frontmatterKey = opt(n[k + 8]);
    const type = opt(n[k + 9]);
    const embed = (flags & L_EMBED) !== 0;
    // Key order follows the parser (Markdown links carry `display` third, wikilinks append it), so
    // serialized caches are unchanged.
    let ref: LinkRef;
    if (flags & L_MARKDOWN) ref = { path, subpath, display, original: stored!, embed, markdown: true, pos: posAt(n, k) };
    else {
      ref = { path, subpath, original: stored!, embed, markdown: false, pos: posAt(n, k) };
      if (flags & L_DISPLAY) ref.display = display;
      if (flags & L_ORIGINAL_DERIVED) ref.original = wikiOriginal(ref);
    }
    if (flags & L_FMKEY) ref.frontmatterKey = frontmatterKey;
    if (flags & L_TYPE) ref.type = type;
    const location = g === G_LINKS ? p.diagramLinks?.[out.length] : undefined;
    if (location) ref.diagram = location;
    out.push(ref);
  });
  return out;
}

export function decodeLinks(p: PackedCache): LinkRef[] {
  return decodeLinkGroup(p, G_LINKS);
}

export function decodeEmbeds(p: PackedCache): LinkRef[] {
  return decodeLinkGroup(p, G_EMBEDS);
}

export function decodeHeadings(p: PackedCache): HeadingRef[] {
  const out: HeadingRef[] = [];
  walk(p, G_HEADINGS, (k, read) => out.push({ heading: read(nums(p)[k + 4]), level: nums(p)[k + 3], pos: posAt(nums(p), k) }));
  return out;
}

export function decodeTags(p: PackedCache): TagRef[] {
  const out: TagRef[] = [];
  walk(p, G_TAGS, (k, read) => out.push({ tag: read(nums(p)[k + 3]), pos: posAt(nums(p), k) }));
  return out;
}

export function decodeBlocks(p: PackedCache): Record<string, BlockRef> {
  const out: Record<string, BlockRef> = {};
  walk(p, G_BLOCKS, (k, read) => {
    const id = read(nums(p)[k + 3]);
    out[id] = { id, pos: posAt(nums(p), k) };
  });
  return out;
}

export function decodeTasks(p: PackedCache): TaskRef[] {
  const out: TaskRef[] = [];
  walk(p, G_TASKS, (k, read) => {
    const t: TaskRef = { status: read(nums(p)[k + 3]), text: read(nums(p)[k + 4]), pos: posAt(nums(p), k) };
    if (nums(p)[k + 5]) t.parent = nums(p)[k + 5] - 1;
    out.push(t);
  });
  return out;
}

export function decodeSections(p: PackedCache): SectionRef[] {
  const out: SectionRef[] = [];
  walk(p, G_SECTIONS, (k, _read, opt) => {
    const sec: SectionRef = { type: SECTION_TYPES[nums(p)[k + 3]], pos: posAt(nums(p), k) };
    const id = opt(nums(p)[k + 4]);
    if (id !== undefined) sec.id = id;
    out.push(sec);
  });
  return out;
}

export function decodeFootnotes(p: PackedCache): FootnoteRef[] {
  const out: FootnoteRef[] = [];
  walk(p, G_FOOTNOTES, (k, read) => out.push({ id: read(nums(p)[k + 3]), pos: posAt(nums(p), k) }));
  return out;
}

export function packedFrontmatterPos(p: PackedCache): Pos | undefined {
  const n = nums(p);
  return n[H_FMPOS] ? { start: n[H_FMPOS + 1], end: n[H_FMPOS + 2], line: n[H_FMPOS + 3] } : undefined;
}

/** Link targets (`path`) of links then embeds, in order, without building link objects. */
export function linkPaths(p: PackedCache): string[] {
  const out: string[] = [];
  for (const g of [G_LINKS, G_EMBEDS]) {
    walk(p, g, (k, read, opt) => {
      out.push(read(nums(p)[k + 4]));
      read(nums(p)[k + 5]);
      for (let f = 6; f <= 9; f++) opt(nums(p)[k + f]);
    });
  }
  return out;
}

/** Inline tag strings with their "#", in document order. */
export function tagNames(p: PackedCache): string[] {
  const out: string[] = [];
  walk(p, G_TAGS, (k, read) => out.push(read(nums(p)[k + 3])));
  return out;
}

/** A plain FileCache with every field decoded, in the parser's key order. */
export function unpack(p: PackedCache): FileCache {
  const out: FileCache = {
    links: decodeLinks(p), embeds: decodeEmbeds(p), headings: decodeHeadings(p), tags: decodeTags(p), blocks: decodeBlocks(p),
    tasks: decodeTasks(p), sections: decodeSections(p), footnotes: decodeFootnotes(p), wordCount: nums(p)[H_WORDS], charCount: nums(p)[H_CHARS],
  };
  const fmPos = packedFrontmatterPos(p);
  if (fmPos) out.frontmatterPos = fmPos;
  if (p.fm !== undefined) out.frontmatter = p.fm;
  if (p.diagramIncomplete) out.diagramIncomplete = true;
  return out;
}

/**
 * A FileCache whose list fields decode on first read and are then kept. It has the same own enumerable keys,
 * in the same order, as a parsed cache, so spreading, JSON, structured clone and deep equality see the old
 * shape; a caller that reads only `links` or `frontmatter` builds nothing else.
 */
export function lazyCache(p: PackedCache): FileCache {
  let links: LinkRef[] | undefined;
  let embeds: LinkRef[] | undefined;
  let headings: HeadingRef[] | undefined;
  let tags: TagRef[] | undefined;
  let blocks: Record<string, BlockRef> | undefined;
  let tasks: TaskRef[] | undefined;
  let sections: SectionRef[] | undefined;
  let footnotes: FootnoteRef[] | undefined;
  const c: FileCache = {
    get links() { return (links ??= decodeLinks(p)); },
    set links(v) { links = v; },
    get embeds() { return (embeds ??= decodeEmbeds(p)); },
    set embeds(v) { embeds = v; },
    get headings() { return (headings ??= decodeHeadings(p)); },
    set headings(v) { headings = v; },
    get tags() { return (tags ??= decodeTags(p)); },
    set tags(v) { tags = v; },
    get blocks() { return (blocks ??= decodeBlocks(p)); },
    set blocks(v) { blocks = v; },
    get tasks() { return (tasks ??= decodeTasks(p)); },
    set tasks(v) { tasks = v; },
    get sections() { return (sections ??= decodeSections(p)); },
    set sections(v) { sections = v; },
    get footnotes() { return (footnotes ??= decodeFootnotes(p)); },
    set footnotes(v) { footnotes = v; },
    wordCount: nums(p)[H_WORDS],
    charCount: nums(p)[H_CHARS],
  };
  if (nums(p)[H_FMPOS]) c.frontmatterPos = packedFrontmatterPos(p);
  if (p.fm !== undefined) c.frontmatter = p.fm;
  if (p.diagramIncomplete) c.diagramIncomplete = true;
  return c;
}
