import { parseMarkdown } from './parse';
import type { LinkRef } from './types';

export interface CanvasEdit {
  ref: LinkRef;
  from: string;
  to: string;
}

/** File cards are indexed with the card's path as `original`; card text links keep their bracket syntax. */
export function isCanvasFileRef(ref: LinkRef): boolean {
  return ref.embed && !ref.markdown && ref.original === ref.path && !ref.original.startsWith('![[');
}

/** The indent the canvas was written with, so a rewrite keeps the file's formatting. */
function detectIndent(text: string): string | number {
  const m = /^\{\r?\n([ \t]+)"/.exec(text);
  if (!m) return text.trimStart().startsWith('{') && !text.includes('\n') ? 0 : '\t';
  return m[1][0] === '\t' ? '\t' : m[1].length;
}

/**
 * Applies link edits to canvas JSON: file card paths are replaced whole and card text links are
 * replaced by their source text. Throws when the text is not a readable canvas.
 */
export function applyCanvasEdits(text: string, edits: CanvasEdit[]): string {
  let data: { nodes?: unknown };
  try {
    data = JSON.parse(text);
  } catch {
    data = {};
  }
  // Throwing lets the rename report the canvas whose links it could not update.
  if (!data || typeof data !== 'object' || !Array.isArray(data.nodes)) throw new Error('Could not update links in a canvas that is not valid JSON Canvas.');
  const files = new Map<string, string>();
  const texts = new Map<string, string>();
  for (const e of edits) (isCanvasFileRef(e.ref) ? files : texts).set(e.from, e.to);
  let changed = false;
  for (const node of data.nodes as Record<string, unknown>[]) {
    if (!node || typeof node !== 'object') continue;
    if (node.type === 'file' && typeof node.file === 'string' && files.has(node.file)) {
      node.file = files.get(node.file);
      changed = true;
    } else if (node.type === 'text' && typeof node.text === 'string') {
      const t = rewriteCardText(node.text, texts);
      if (t !== node.text) {
        node.text = t;
        changed = true;
      }
    }
  }
  if (!changed) return text;
  const out = JSON.stringify(data, null, detectIndent(text));
  return text.endsWith('\n') ? out + '\n' : out;
}

/** Replaces only parsed link spans (not code), in one pass so one edit's output is never edited again. */
function rewriteCardText(text: string, edits: Map<string, string>): string {
  if (!edits.size) return text;
  const card = parseMarkdown(text);
  const spans = [...card.links, ...card.embeds]
    .filter((l) => edits.has(l.original) && text.slice(l.pos.start, l.pos.start + l.original.length) === l.original)
    .sort((a, b) => b.pos.start - a.pos.start);
  let out = text;
  for (const l of spans) out = out.slice(0, l.pos.start) + edits.get(l.original)! + out.slice(l.pos.start + l.original.length);
  return out;
}
