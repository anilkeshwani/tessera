import { escapePdfText } from './escape';
import { pdfWikilink } from './links';

/** The sidecar format is documented in docs/PDF.md; bump the version only for incompatible changes. */
export const FORMAT_VERSION = 1;

export type AnnotationType = 'highlight' | 'underline' | 'strike' | 'area';
export const ANNOTATION_TYPES: AnnotationType[] = ['highlight', 'underline', 'strike', 'area'];
export const COLORS = ['yellow', 'green', 'blue', 'pink', 'purple', 'red'] as const;
export type AnnotationColor = (typeof COLORS)[number];

/** `[x1, y1, x2, y2]` in PDF points, origin at the bottom left of the unrotated page, x1 < x2 and y1 < y2. */
export type Rect = [number, number, number, number];

export interface Quote {
  exact: string;
  prefix: string;
  suffix: string;
}

export interface PdfAnnotation {
  id: string;
  type: AnnotationType;
  color: AnnotationColor;
  /** One-based. */
  page: number;
  rects: Rect[];
  quote?: Quote;
  chars?: [number, number];
  /** Markdown note; "" for none. */
  note: string;
  created: string;
  modified: string;
  /** Fields this version does not know, kept so a newer Tessera's data survives a round trip. */
  extra?: Record<string, unknown>;
}

export interface Tombstone {
  id: string;
  deleted: string;
}

export interface Sidecar {
  fingerprint?: string;
  annotations: PdfAnnotation[];
  deleted: Tombstone[];
  /** Frontmatter lines Tessera does not own (tags, aliases), verbatim. */
  frontmatterExtra: string[];
  /** Text the user wrote before the first annotation. */
  preamble: string;
  /** Blocks whose data line did not parse, kept verbatim at the end so nothing typed by hand is lost. */
  unparsed: string[];
  /** True when the text held conflict markers that were merged away. */
  hadConflict?: boolean;
}

export const emptySidecar = (): Sidecar => ({ annotations: [], deleted: [], frontmatterExtra: [], preamble: '', unparsed: [] });

/** `Papers/Paper.pdf` keeps its annotations in `Papers/Paper.annotations.md`. */
export function sidecarPathFor(pdfPath: string): string {
  return pdfPath.replace(/\.pdf$/i, '') + '.annotations.md';
}

export function newAnnotationId(): string {
  const bytes = new Uint8Array(6);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => (b % 36).toString(36)).join('');
}

const MARKER = /^<!-- tessera-annotation (\{.*\}) -->\s*$/;
const TOMBSTONE = /^<!-- tessera-annotation-deleted (\{.*\}) -->\s*$/;
const PAGE_HEADING = /^## Page \d+\s*$/;
const OWNED_KEYS = /^(annotation-target|pdf-fingerprint|tessera-annotations)\s*:/;
const ANNOTATION_ID = /^[\w-]{1,64}$/;
const KNOWN = new Set(['id', 'type', 'color', 'page', 'rects', 'quote', 'chars', 'created', 'modified']);

const isRect = (r: unknown): r is Rect => Array.isArray(r) && r.length === 4 && r.every((n) => typeof n === 'number' && Number.isFinite(n));

function toAnnotation(data: unknown, note: string): PdfAnnotation | null {
  if (!data || typeof data !== 'object') return null;
  const d = data as Record<string, unknown>;
  // The id goes into link subpaths, so it must be one the link parser reads back unchanged.
  if (typeof d.id !== 'string' || !ANNOTATION_ID.test(d.id)) return null;
  const page = Number(d.page);
  if (!Number.isInteger(page) || page < 1) return null;
  const rects = Array.isArray(d.rects) ? d.rects.filter(isRect).map((r) => [...r] as Rect) : [];
  const type = ANNOTATION_TYPES.includes(d.type as AnnotationType) ? (d.type as AnnotationType) : 'highlight';
  const color = (COLORS as readonly string[]).includes(d.color as string) ? (d.color as AnnotationColor) : 'yellow';
  const q = d.quote as Record<string, unknown> | undefined;
  const quote = q && typeof q.exact === 'string' ? { exact: q.exact, prefix: typeof q.prefix === 'string' ? q.prefix : '', suffix: typeof q.suffix === 'string' ? q.suffix : '' } : undefined;
  const c = d.chars;
  const chars = Array.isArray(c) && c.length === 2 && c.every((n) => Number.isInteger(n)) && c[1] > c[0] ? ([c[0], c[1]] as [number, number]) : undefined;
  const created = typeof d.created === 'string' ? d.created : '';
  const modified = typeof d.modified === 'string' ? d.modified : created;
  const extra: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(d)) if (!KNOWN.has(k)) extra[k] = v;
  const a: PdfAnnotation = { id: d.id, type, color, page, rects, note, created, modified };
  if (quote) a.quote = quote;
  if (chars) a.chars = chars;
  if (Object.keys(extra).length) a.extra = extra;
  return a;
}

/** One line of JSON that cannot end the HTML comment it sits in. */
function dataLine(a: PdfAnnotation): string {
  const d: Record<string, unknown> = { id: a.id, type: a.type, color: a.color, page: a.page };
  if (a.quote) d.quote = a.quote;
  if (a.chars) d.chars = a.chars;
  d.rects = a.rects.map((r) => r.map((n) => Math.round(n * 100) / 100));
  d.created = a.created;
  d.modified = a.modified;
  if (a.extra) for (const [k, v] of Object.entries(a.extra)) if (!(k in d)) d[k] = v;
  return JSON.stringify(d).replace(/-->/g, '--\\u003e');
}

/** Splits text that holds `<<<<<<<` / `=======` / `>>>>>>>` blocks into the two versions. */
function splitConflict(text: string): [string, string] | null {
  if (!/^<{7}( |$)/m.test(text)) return null;
  const ours: string[] = [];
  const theirs: string[] = [];
  let state: 'both' | 'ours' | 'base' | 'theirs' = 'both';
  for (const line of text.split('\n')) {
    if (/^<{7}( |$)/.test(line)) state = 'ours';
    else if (/^\|{7}( |$)/.test(line) && state === 'ours') state = 'base';
    else if (/^={7}\s*$/.test(line) && (state === 'ours' || state === 'base')) state = 'theirs';
    else if (/^>{7}( |$)/.test(line) && state === 'theirs') state = 'both';
    else if (state === 'both') {
      ours.push(line);
      theirs.push(line);
    } else if (state === 'ours') ours.push(line);
    else if (state === 'theirs') theirs.push(line);
  }
  return [ours.join('\n'), theirs.join('\n')];
}

function splitFrontmatter(text: string): { fm: string[]; body: string } {
  const m = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(text);
  if (!m) return { fm: [], body: text };
  return { fm: m[1].split(/\r?\n/), body: text.slice(m[0].length) };
}

/** Reads a sidecar. Never throws: whatever does not parse is kept in `unparsed` or `preamble`. */
export function parseSidecar(text: string): Sidecar {
  const conflict = splitConflict(text);
  if (conflict) {
    const merged = mergeSidecars(parseSidecar(conflict[0]), parseSidecar(conflict[1]));
    merged.hadConflict = true;
    return merged;
  }
  const out = emptySidecar();
  const { fm, body } = splitFrontmatter(text.replace(/\r\n/g, '\n'));
  for (const line of fm) {
    const fp = /^pdf-fingerprint\s*:\s*["']?([^"'\s]*)["']?\s*$/.exec(line);
    if (fp?.[1]) out.fingerprint = fp[1];
  }
  out.frontmatterExtra = dropOwnedContinuations(fm);

  // A note that merely shares the name keeps its whole body, verbatim, ahead of any annotations.
  if (!isSidecarText(text)) {
    out.preamble = body.replace(/^\n+|\s+$/g, '');
    return out;
  }

  const lines = body.split('\n');
  const preamble: string[] = [];
  let i = 0;
  while (i < lines.length && !MARKER.test(lines[i]) && !TOMBSTONE.test(lines[i]) && !PAGE_HEADING.test(lines[i])) preamble.push(lines[i++]);
  out.preamble = preamble.join('\n').trim();

  while (i < lines.length) {
    const line = lines[i];
    const tomb = TOMBSTONE.exec(line);
    if (tomb) {
      try {
        const d = JSON.parse(tomb[1]) as Partial<Tombstone>;
        if (typeof d.id === 'string' && typeof d.deleted === 'string') out.deleted.push({ id: d.id, deleted: d.deleted });
      } catch {
        out.unparsed.push(line);
      }
      i++;
      continue;
    }
    const marker = MARKER.exec(line);
    if (!marker) {
      // Page headings are regenerated. Anything else between blocks is kept as written.
      if (PAGE_HEADING.test(line)) {
        i++;
        continue;
      }
      const chunk: string[] = [];
      while (i < lines.length && !MARKER.test(lines[i]) && !TOMBSTONE.test(lines[i]) && !PAGE_HEADING.test(lines[i])) chunk.push(lines[i++]);
      const kept = chunk.join('\n').replace(/^\n+|\s+$/g, '');
      if (kept.trim()) out.unparsed.push(kept);
      continue;
    }
    const block: string[] = [];
    i++;
    while (i < lines.length && !MARKER.test(lines[i]) && !TOMBSTONE.test(lines[i]) && !PAGE_HEADING.test(lines[i])) block.push(lines[i++]);
    // Only lines in the forms Tessera writes are generated; everything after them is the note.
    let g = 0;
    while (g < block.length && isGeneratedLine(block[g])) g++;
    const note = block.slice(g).join('\n').replace(/^\n+|\s+$/g, '').trim();
    let data: unknown = null;
    try {
      data = JSON.parse(marker[1]);
    } catch {
      data = null;
    }
    const a = toAnnotation(data, note);
    if (a && !out.annotations.some((x) => x.id === a.id)) out.annotations.push(a);
    else out.unparsed.push([line, ...block].join('\n').trim());
  }
  return out;
}

/** True for text Tessera wrote: the format key in frontmatter, or an annotation or tombstone line. */
export function isSidecarText(text: string): boolean {
  const { fm, body } = splitFrontmatter(text.replace(/\r\n/g, '\n'));
  if (fm.some((l) => /^tessera-annotations\s*:/.test(l))) return true;
  return body.split('\n').some((l) => MARKER.test(l) || TOMBSTONE.test(l));
}

/** The quote line, the area embed and the back link that `generatedLines` writes. */
function isGeneratedLine(line: string): boolean {
  const l = line.trim();
  if (!l) return false;
  if (/^> .*\[\[[^\]]*#[^\]]*annotation=[\w-]+(\|[^\]]*)?\]\]$/.test(l)) return true;
  if (/^!\[\[[^\]]*#[^\]]*rect=[^\]]*\]\]$/.test(l)) return true;
  return /^\[\[[^\]]*#[^\]]*annotation=[\w-]+(\|[^\]]*)?\]\]$/.test(l);
}

/** Frontmatter lines Tessera does not own. Indented lines under an owned key belong to that key. */
function dropOwnedContinuations(fm: string[]): string[] {
  const out: string[] = [];
  let owned = false;
  for (const line of fm) {
    if (/^\s+\S/.test(line) || /^\s*-\s/.test(line)) {
      if (!owned) out.push(line);
      continue;
    }
    owned = OWNED_KEYS.test(line);
    if (!owned) out.push(line);
  }
  return out;
}

const byPosition = (a: PdfAnnotation, b: PdfAnnotation): number => {
  if (a.page !== b.page) return a.page - b.page;
  // Top of the page first: larger y is higher in PDF space.
  const ay = a.rects.length ? Math.max(...a.rects.map((r) => r[3])) : 0;
  const by = b.rects.length ? Math.max(...b.rects.map((r) => r[3])) : 0;
  if (Math.abs(ay - by) > 2) return by - ay;
  const ax = a.rects.length ? Math.min(...a.rects.map((r) => r[0])) : 0;
  const bx = b.rects.length ? Math.min(...b.rects.map((r) => r[0])) : 0;
  if (Math.abs(ax - bx) > 0.5) return ax - bx;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
};

export function sortAnnotations(list: PdfAnnotation[]): PdfAnnotation[] {
  return [...list].sort(byPosition);
}

/** The visible lines under an annotation's data line. Rewritten on every save. */
export function generatedLines(pdfPath: string, a: PdfAnnotation): string[] {
  const link = pdfWikilink(pdfPath, { page: a.page, annotation: a.id }, { alias: `p. ${a.page}` });
  if (a.type === 'area') {
    const r = a.rects[0];
    if (!r) return [link];
    return [pdfWikilink(pdfPath, { page: a.page, rect: r }, { embed: true }), link];
  }
  return [quoteLine(a.quote?.exact ?? '', link)];
}

/** A quote from the PDF with its back link. The quote is untrusted text, so it is escaped. */
export function quoteLine(exact: string, link: string): string {
  return `> ${escapePdfText(exact)} ${link}`;
}

const yamlString = (s: string): string => JSON.stringify(s);

export function serializeSidecar(pdfPath: string, s: Sidecar): string {
  const out: string[] = ['---', `annotation-target: ${yamlString(`[[${pdfPath}]]`)}`];
  if (s.fingerprint) out.push(`pdf-fingerprint: ${s.fingerprint}`);
  out.push(`tessera-annotations: ${FORMAT_VERSION}`);
  out.push(...s.frontmatterExtra.filter((l) => l.trim()));
  out.push('---', '');
  if (s.preamble.trim()) out.push(s.preamble.trim(), '');
  let page = 0;
  for (const a of sortAnnotations(s.annotations)) {
    if (a.page !== page) {
      page = a.page;
      out.push(`## Page ${page}`, '');
    }
    out.push(`<!-- tessera-annotation ${dataLine(a)} -->`, ...generatedLines(pdfPath, a), '');
    if (a.note.trim()) out.push(a.note.trim(), '');
  }
  for (const u of s.unparsed) out.push(u, '');
  for (const t of [...s.deleted].sort((a, b) => (a.id < b.id ? -1 : 1))) out.push(`<!-- tessera-annotation-deleted ${JSON.stringify(t).replace(/-->/g, '--\\u003e')} -->`);
  while (out.length && out[out.length - 1] === '') out.pop();
  return out.join('\n') + '\n';
}

const later = (a: string, b: string): boolean => a > b;

/**
 * Merges two copies of a sidecar by annotation id. For an id on both sides the later `modified`
 * wins; a tombstone removes an annotation it postdates. With `base`, an annotation that one side
 * removed without a tombstone and the other left as it was in `base` stays removed.
 */
export function mergeSidecars(a: Sidecar, b: Sidecar, base?: Sidecar): Sidecar {
  const deleted = new Map<string, Tombstone>();
  for (const t of [...a.deleted, ...b.deleted]) {
    const cur = deleted.get(t.id);
    if (!cur || later(t.deleted, cur.deleted)) deleted.set(t.id, t);
  }
  const aMap = new Map(a.annotations.map((x) => [x.id, x]));
  const bMap = new Map(b.annotations.map((x) => [x.id, x]));
  const baseMap = new Map((base?.annotations ?? []).map((x) => [x.id, x]));
  const same = (x: PdfAnnotation, y: PdfAnnotation | undefined) => !!y && JSON.stringify(x) === JSON.stringify(y);
  const merged: PdfAnnotation[] = [];
  for (const id of new Set([...aMap.keys(), ...bMap.keys()])) {
    const x = aMap.get(id);
    const y = bMap.get(id);
    let pick: PdfAnnotation;
    if (x && y) pick = later(y.modified, x.modified) ? y : later(x.modified, y.modified) ? x : JSON.stringify(x) >= JSON.stringify(y) ? x : y;
    else {
      const only = (x ?? y)!;
      // Removed on the other side, which had it unchanged in base: a deletion without a tombstone.
      if (baseMap.has(id) && same(only, baseMap.get(id))) continue;
      pick = only;
    }
    const t = deleted.get(id);
    if (t && !later(pick.modified, t.deleted)) continue;
    merged.push(pick);
  }
  const preamble = a.preamble.trim() === b.preamble.trim() || !b.preamble.trim() ? a.preamble : !a.preamble.trim() ? b.preamble : `${a.preamble.trim()}\n\n${b.preamble.trim()}`;
  const extra = [...a.frontmatterExtra];
  for (const l of b.frontmatterExtra) if (!extra.includes(l)) extra.push(l);
  const unparsed = [...a.unparsed];
  for (const u of b.unparsed) if (!unparsed.includes(u)) unparsed.push(u);
  return {
    fingerprint: a.fingerprint ?? b.fingerprint,
    annotations: sortAnnotations(merged),
    deleted: [...deleted.values()],
    frontmatterExtra: extra,
    preamble,
    unparsed,
  };
}

/** Removes an annotation and records a tombstone so a merge with an older copy does not bring it back. */
export function deleteAnnotation(s: Sidecar, id: string, now = new Date().toISOString()): Sidecar {
  return { ...s, annotations: s.annotations.filter((a) => a.id !== id), deleted: [...s.deleted.filter((t) => t.id !== id), { id, deleted: now }] };
}

/** Replaces or adds an annotation; an id that comes back clears its tombstone. */
export function upsertAnnotation(s: Sidecar, a: PdfAnnotation): Sidecar {
  const list = s.annotations.filter((x) => x.id !== a.id);
  list.push(a);
  return { ...s, annotations: sortAnnotations(list), deleted: s.deleted.filter((t) => t.id !== a.id) };
}
