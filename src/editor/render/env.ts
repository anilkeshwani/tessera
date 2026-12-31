import type { Token } from 'markdown-it';

/**
 * Per-render state passed to markdown-it as `env`. Plugins read the first group of fields and
 * write the internal ones while parsing, so one cached markdown-it instance serves every render.
 */
export interface RenderEnv {
  sourcePath?: string;
  /** True when a link path resolves to a file. Absent means every link counts as resolved. */
  resolveLink?: (path: string) => boolean;
  displayLinkTitle?: (link: import('@/editor/syntax/patterns').ParsedWikilink) => string | undefined;
  /** Added to every emitted `data-line`. */
  lineOffset?: number;
  frontmatter?: 'visible' | 'collapsed' | 'hidden' | 'source';
  /** No interactive affordances (copy buttons, collapse toggles, heading anchors). */
  static?: boolean;
  /** Math renders as code, since KaTeX hydrates it from the DOM. */
  noProcessors?: boolean;
  /** Images and embeds render as links. */
  linkEmbeds?: boolean;

  /** Heading slug -> times used, for deduplication. */
  slugCounts?: Map<string, number>;
  footnotes?: FootnoteEnv;
  /** Depth of nested block parses (footnote bodies), which must not see frontmatter. */
  nested?: number;
}

export interface FootnoteItem {
  label?: string;
  /** Parsed children of an inline footnote `^[...]`. */
  inline?: Token[];
  /** Number of references, for back links. */
  count: number;
}

export interface FootnoteEnv {
  defs: Set<string>;
  list: FootnoteItem[];
  /** label -> index into `list`. */
  refs: Map<string, number>;
}

const ESC: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

export function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ESC[c]);
}

export function isLinkResolved(env: RenderEnv | undefined, path: string): boolean {
  if (!path || !env?.resolveLink) return true;
  return env.resolveLink(path);
}

/** Serializes a token's attrs for hand-written renderers, with a leading space. */
export function attrsHtml(token: Token): string {
  if (!token.attrs) return '';
  return token.attrs.map(([k, v]) => ` ${esc(k)}="${esc(v)}"`).join('');
}

/** Whether token `idx` sits in a link label, where another anchor cannot go. */
export function insideLink(tokens: Token[], idx: number): boolean {
  let open = 0;
  for (let i = 0; i < idx; i++) open += tokens[i].type === 'link_open' ? 1 : tokens[i].type === 'link_close' ? -1 : 0;
  return open > 0;
}

export function lineAttr(env: RenderEnv | undefined, line: number): string {
  return String(line + (env?.lineOffset ?? 0));
}
