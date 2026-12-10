import {
  G_BLOCKS, G_EMBEDS, G_FOOTNOTES, G_HEADINGS, G_LINKS, G_SECTIONS, G_TAGS, G_TASKS, GROUPS, H_CHARS, H_COUNTS, H_FMPOS, H_FORMAT, H_STR, H_WORDS, HEAD,
  L_DISPLAY, L_EMBED, L_FMKEY, L_MARKDOWN, L_ORIGINAL_DERIVED, L_TYPE, PACK_FORMAT, SECTION_CODE, SIZE, wikiOriginal, type PackedCache,
} from './packed';
import type { FileCache, LinkRef, Pos } from './types';

// Kept apart from the readers in `packed.ts` because only the parser needs it, and the parser stays out of
// the startup bundle.

export function pack(c: FileCache): PackedCache {
  const blocks = Object.values(c.blocks);
  const counts = [c.links.length, c.embeds.length, c.headings.length, c.tags.length, blocks.length, c.tasks.length, c.sections.length, c.footnotes.length];
  let len = HEAD;
  for (let g = 0; g < GROUPS; g++) len += counts[g] * SIZE[g];
  const n = new Int32Array(len);
  const parts: string[] = [];
  let so = 0;
  const str = (v: string): number => {
    parts.push(v);
    so += v.length;
    return v.length;
  };
  const opt = (v: string | undefined): number => (v === undefined ? 0 : str(v) + 1);
  let k = HEAD;
  const pos = (p: Pos) => {
    n[k++] = p.start;
    n[k++] = p.end;
    n[k++] = p.line;
  };
  n[H_FORMAT] = PACK_FORMAT;
  n[H_WORDS] = c.wordCount;
  n[H_CHARS] = c.charCount;
  if (c.frontmatterPos) {
    n[H_FMPOS] = 1;
    n[H_FMPOS + 1] = c.frontmatterPos.start;
    n[H_FMPOS + 2] = c.frontmatterPos.end;
    n[H_FMPOS + 3] = c.frontmatterPos.line;
  }
  for (let g = 0; g < GROUPS; g++) n[H_COUNTS + g] = counts[g];
  let diagramLinks: PackedCache['diagramLinks'];
  const links = (list: LinkRef[]) => {
    for (let i = 0; i < list.length; i++) {
      const l = list[i];
      pos(l.pos);
      const derived = !l.markdown && l.original === wikiOriginal(l);
      n[k++] = (l.embed ? L_EMBED : 0) | (l.markdown ? L_MARKDOWN : 0) | ('display' in l ? L_DISPLAY : 0) | ('frontmatterKey' in l ? L_FMKEY : 0)
        | ('type' in l ? L_TYPE : 0) | (derived ? L_ORIGINAL_DERIVED : 0);
      n[k++] = str(l.path);
      n[k++] = str(l.subpath);
      n[k++] = 'display' in l ? opt(l.display) : 0;
      n[k++] = derived ? 0 : opt(l.original);
      n[k++] = 'frontmatterKey' in l ? opt(l.frontmatterKey) : 0;
      n[k++] = 'type' in l ? opt(l.type) : 0;
      if (l.diagram && list === c.links) (diagramLinks ??= {})[i] = l.diagram;
    }
  };
  n[H_STR + G_LINKS] = so;
  links(c.links);
  n[H_STR + G_EMBEDS] = so;
  links(c.embeds);
  n[H_STR + G_HEADINGS] = so;
  for (const h of c.headings) (pos(h.pos), (n[k++] = h.level), (n[k++] = str(h.heading)));
  n[H_STR + G_TAGS] = so;
  for (const t of c.tags) (pos(t.pos), (n[k++] = str(t.tag)));
  n[H_STR + G_BLOCKS] = so;
  for (const b of blocks) (pos(b.pos), (n[k++] = str(b.id)));
  n[H_STR + G_TASKS] = so;
  for (const t of c.tasks) (pos(t.pos), (n[k++] = str(t.status)), (n[k++] = str(t.text)), (n[k++] = t.parent === undefined ? 0 : t.parent + 1));
  n[H_STR + G_SECTIONS] = so;
  for (const s of c.sections) (pos(s.pos), (n[k++] = SECTION_CODE.get(s.type) ?? 0), (n[k++] = 'id' in s ? opt(s.id) : 0));
  n[H_STR + G_FOOTNOTES] = so;
  for (const f of c.footnotes) (pos(f.pos), (n[k++] = str(f.id)));
  const out: PackedCache = { b: encode(n), s: parts.join('') };
  if (c.frontmatter !== undefined) out.fm = c.frontmatter;
  if (diagramLinks) out.diagramLinks = diagramLinks;
  if (c.diagramIncomplete) out.diagramIncomplete = true;
  return out;
}

const zig = (v: number) => (v < 0 ? -2 * v - 1 : 2 * v);

/** Positions become zigzag deltas (start and line from the previous record of the group, end from start), then varints. */
function encode(n: Int32Array): Uint8Array {
  const out: number[] = [];
  const put = (v: number) => {
    while (v > 0x7f) {
      out.push((v & 0x7f) | 0x80);
      v = Math.floor(v / 128);
    }
    out.push(v);
  };
  for (let i = 0; i < HEAD; i++) put(n[i]);
  let k = HEAD;
  for (let g = 0; g < GROUPS; g++) {
    let start = 0;
    let line = 0;
    for (let r = 0; r < n[H_COUNTS + g]; r++, k += SIZE[g]) {
      put(zig(n[k] - start));
      put(zig(n[k + 1] - n[k]));
      put(zig(n[k + 2] - line));
      start = n[k];
      line = n[k + 2];
      for (let f = 3; f < SIZE[g]; f++) put(n[k + f]);
    }
  }
  return Uint8Array.from(out);
}
