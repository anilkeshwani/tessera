import { parseMarkdown } from '@/core/metadata/parse';
import { maskedRanges, overlapsMasked } from '../backlinks/mentions';

export interface FootnoteItem {
  id: string;
  /** Display number: order of first reference. Orphan definitions follow the referenced ones. */
  number: number;
  text: string;
  /** Offsets of every reference in the text. */
  refs: number[];
  /** Offset of the definition, or the inline footnote's own offset. */
  defStart: number | null;
  inline: boolean;
  /** True when a definition exists but nothing references it. */
  orphan: boolean;
  /** True when a reference has no definition. */
  missing: boolean;
}

function squash(s: string): string {
  return s.replace(/\s*\n\s*/g, ' ').replace(/\s+/g, ' ').trim();
}

/** Footnotes of one note in reading order, with definition text and reference positions. */
export function extractFootnotes(text: string): FootnoteItem[] {
  const cache = parseMarkdown(text);
  const defs = new Map<string, { start: number; text: string }>();
  for (const f of cache.footnotes) {
    const raw = text.slice(f.pos.start, f.pos.end);
    defs.set(f.id, { start: f.pos.start, text: squash(raw.replace(/^\s*\[\^[^\]]+\]:/, '')) });
  }
  const masks = maskedRanges(text);
  const refs = new Map<string, number[]>();
  const order: string[] = [];
  const events: { at: number; kind: 'ref' | 'inline'; id: string; text?: string }[] = [];

  for (const m of text.matchAll(/\[\^([^\]\s]+)\]/g)) {
    const at = m.index!;
    const lineStart = text.lastIndexOf('\n', at - 1) + 1;
    const isDef = text[at + m[0].length] === ':' && /^ {0,3}$/.test(text.slice(lineStart, at));
    if (isDef || overlapsMasked(masks, at, at + m[0].length)) continue;
    events.push({ at, kind: 'ref', id: m[1] });
  }
  for (const m of text.matchAll(/\^\[([^\]\n]+)\]/g)) {
    const at = m.index!;
    if (text[at - 1] === '[' || overlapsMasked(masks, at, at + m[0].length)) continue;
    events.push({ at, kind: 'inline', id: '', text: m[1] });
  }
  events.sort((a, b) => a.at - b.at);

  let inlineN = 0;
  const entries: FootnoteItem[] = [];
  for (const ev of events) {
    if (ev.kind === 'inline') {
      inlineN++;
      entries.push({ id: `inline-${inlineN}`, number: 0, text: squash(ev.text ?? ''), refs: [ev.at], defStart: ev.at, inline: true, orphan: false, missing: false });
      continue;
    }
    const list = refs.get(ev.id);
    if (list) list.push(ev.at);
    else {
      refs.set(ev.id, [ev.at]);
      order.push(ev.id);
      const def = defs.get(ev.id);
      entries.push({ id: ev.id, number: 0, text: def?.text ?? '', refs: refs.get(ev.id)!, defStart: def?.start ?? null, inline: false, orphan: false, missing: !def });
    }
  }
  for (const [id, def] of defs) {
    if (!refs.has(id)) entries.push({ id, number: 0, text: def.text, refs: [], defStart: def.start, inline: false, orphan: true, missing: false });
  }
  entries.forEach((e, i) => (e.number = i + 1));
  return entries;
}
