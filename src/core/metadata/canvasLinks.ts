import { parseMarkdown } from './parse';
import type { FileCache, LinkRef } from './types';

/** Marks a text sent to the parser as canvas JSON, so the worker protocol stays a plain string list. */
export const CANVAS_MARKER = '\u0000tessera-canvas\u0000';
/** Canvases longer than this many UTF-16 units are indexed as having no links. */
export const MAX_CANVAS_CHARS = 4 * 1024 * 1024;
const MAX_CANVAS_NODES = 20_000;

export function isCanvasPath(path: string): boolean {
  return path.toLowerCase().endsWith('.canvas');
}

function emptyCache(): FileCache {
  return { links: [], embeds: [], headings: [], tags: [], blocks: {}, tasks: [], sections: [], footnotes: [], wordCount: 0, charCount: 0 };
}

/**
 * Collects the links of a JSON Canvas file: wikilinks and Markdown links in text cards, and file
 * cards as embeds. Positions are zeroed because they cannot point into the JSON text; malformed or
 * oversized canvases give an empty cache.
 */
export function parseCanvas(text: string): FileCache {
  const out = emptyCache();
  if (text.length > MAX_CANVAS_CHARS) return out;
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return out;
  }
  const nodes = (data as { nodes?: unknown })?.nodes;
  if (!Array.isArray(nodes)) return out;
  const zero = { start: 0, end: 0, line: 0 };
  for (const node of nodes.slice(0, MAX_CANVAS_NODES)) {
    if (!node || typeof node !== 'object') continue;
    const n = node as { type?: unknown; text?: unknown; file?: unknown; subpath?: unknown };
    if (n.type === 'text' && typeof n.text === 'string') {
      const card = parseMarkdown(n.text);
      for (const l of card.links) out.links.push({ ...l, pos: zero });
      for (const e of card.embeds) out.embeds.push({ ...e, pos: zero });
      out.wordCount += card.wordCount;
      out.charCount += card.charCount;
    } else if (n.type === 'file' && typeof n.file === 'string' && n.file) {
      const subpath = typeof n.subpath === 'string' ? n.subpath : '';
      const ref: LinkRef = { path: n.file, subpath, original: n.file, embed: true, markdown: false, pos: zero };
      out.embeds.push(ref);
    }
  }
  return out;
}

/** Parses a text from the index queue, which is Markdown unless it carries `CANVAS_MARKER`. */
export function parseSource(text: string): FileCache {
  return text.startsWith(CANVAS_MARKER) ? parseCanvas(text.slice(CANVAS_MARKER.length)) : parseMarkdown(text);
}
