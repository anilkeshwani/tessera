/**
 * Makes text taken from a PDF safe to place inline in a Markdown note. A PDF can carry text the
 * reader never sees (white on white, off-page), so quoted text must not become HTML, an embed, a
 * link, a tag, math, a comment or block structure when the note renders.
 *
 * Angle brackets and ampersands become entities, so no HTML element or entity survives. Every
 * other character with inline meaning in Tessera's Markdown gets a backslash, and so does the
 * scheme separator of a URL, which keeps the linkifier from turning it into a link. Whitespace
 * collapses to single spaces, so the text stays on one line.
 */
export function escapePdfText(raw: string): string {
  const text = raw.replace(/\s+/g, ' ').trim();
  let out = text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/[\\[\]!#|`$%*_~=^{}()@]/g, (c) => `\\${c}`)
    .replace(/:(?=\/\/)/g, '\\:')
    .replace(/\bwww\./gi, (m) => `${m.slice(0, 3)}\\.`);
  // Block syntax only matters at the start of the line: lists, numbered lists, thematic breaks.
  out = out.replace(/^([-+])/, '\\$1').replace(/^(\d+)([.)])/, '$1\\$2');
  return out;
}
