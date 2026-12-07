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
 * replaced by their source text. Returns the input unchanged when it is not a readable canvas.
 */
export function applyCanvasEdits(text: string, edits: CanvasEdit[]): string {
  let data: { nodes?: unknown };
  try {
    data = JSON.parse(text);
  } catch {
    return text;
  }
  if (!data || typeof data !== 'object' || !Array.isArray(data.nodes)) return text;
  const files = new Map<string, string>();
  const texts: CanvasEdit[] = [];
  for (const e of edits) (isCanvasFileRef(e.ref) ? files.set(e.from, e.to) : texts.push(e));
  let changed = false;
  for (const node of data.nodes as Record<string, unknown>[]) {
    if (!node || typeof node !== 'object') continue;
    if (node.type === 'file' && typeof node.file === 'string' && files.has(node.file)) {
      node.file = files.get(node.file);
      changed = true;
    } else if (node.type === 'text' && typeof node.text === 'string') {
      let t = node.text;
      for (const e of texts) t = t.split(e.from).join(e.to);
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
