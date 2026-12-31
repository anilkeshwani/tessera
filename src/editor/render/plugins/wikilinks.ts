import type MarkdownIt from 'markdown-it';
import type { StateCore, StateInline, Token } from 'markdown-it';
import { parseEmbedSize, parseWikilinkInner, wikilinkDisplay, type ParsedWikilink } from '@/editor/syntax/patterns';
import { esc, insideLink, isLinkResolved, type RenderEnv } from '../env';

/** Finds "[[inner]]" starting at `pos`. Wikilinks never span lines or contain "[[" or "]". */
export function scanWikilink(src: string, pos: number, max: number): { inner: string; end: number } | null {
  if (src.charCodeAt(pos) !== 0x5b || src.charCodeAt(pos + 1) !== 0x5b) return null;
  const start = pos + 2;
  for (let i = start; i < max; i++) {
    const c = src.charCodeAt(i);
    if (c === 0x0a) return null;
    if (c === 0x5b && src.charCodeAt(i + 1) === 0x5b) return null;
    if (c === 0x5d) {
      if (i > start && i + 1 < max && src.charCodeAt(i + 1) === 0x5d) return { inner: src.slice(start, i), end: i + 2 };
      return null;
    }
  }
  return null;
}

function wikilinkRule(state: StateInline, silent: boolean): boolean {
  const src = state.src;
  let p = state.pos;
  const embed = src.charCodeAt(p) === 0x21;
  if (embed) p++;
  if (src.charCodeAt(p) !== 0x5b || src.charCodeAt(p + 1) !== 0x5b) return false;
  // A wikilink inside a Markdown link label would nest anchors.
  if (!embed && (state as StateInline & { linkLevel?: number }).linkLevel) return false;
  const m = scanWikilink(src, p, state.posMax);
  if (!m) return false;
  const link = parseWikilinkInner(m.inner);
  if (!link.linktext && !link.subpath) return false;
  if (!silent) {
    const t = state.push(embed ? 'wikiembed' : 'wikilink', '', 0);
    t.content = m.inner;
    t.meta = { link };
  }
  state.pos = m.end;
  return true;
}

export function wikilinkHtml(link: ParsedWikilink, env: RenderEnv | undefined, display?: string): string {
  const resolved = isLinkResolved(env, link.path);
  const href = esc(link.linktext);
  return `<a class="internal-link${resolved ? '' : ' is-unresolved'}" data-href="${href}"${link.alias === undefined && env?.displayLinkTitle ? ' data-title-link="true"' : ''} href="${href}">${esc(display ?? env?.displayLinkTitle?.(link) ?? wikilinkDisplay(link))}</a>`;
}

export function embedHtml(link: ParsedWikilink, env: RenderEnv | undefined, block: boolean): string {
  const tag = block ? 'div' : 'span';
  const resolved = isLinkResolved(env, link.path);
  const alias = link.alias !== undefined ? ` data-alias="${esc(link.alias)}"` : '';
  return `<${tag} class="internal-embed${block ? ' is-block' : ''}${resolved ? '' : ' is-unresolved'}" data-src="${esc(link.linktext)}"${alias}></${tag}>`;
}

function isBlankChild(t: Token): boolean {
  return t.type === 'softbreak' || t.type === 'hardbreak' || (t.type === 'text' && t.content.trim() === '');
}

/** Paragraphs made only of embeds (one per line) render their embeds as blocks, without the `<p>`. */
function blockEmbeds(state: StateCore): void {
  if ((state.env as RenderEnv).linkEmbeds) return;
  const tokens = state.tokens;
  for (let i = 1; i < tokens.length - 1; i++) {
    const t = tokens[i];
    if (t.type !== 'inline' || tokens[i - 1].type !== 'paragraph_open' || !t.children?.length) continue;
    let embeds = 0;
    let ok = true;
    for (const c of t.children) {
      if (c.type === 'wikiembed') embeds++;
      else if (!isBlankChild(c)) { ok = false; break; }
    }
    if (!ok || !embeds) continue;
    t.children = t.children.filter((c) => c.type === 'wikiembed');
    for (const c of t.children) c.meta.block = true;
    tokens[i - 1].hidden = true;
    tokens[i + 1].hidden = true;
  }
}

/** `[[Note]]`, `[[Note|alias]]`, `[[Note#Heading]]`, `[[#^block]]` and `![[embeds]]`. */
export function wikilinksPlugin(md: MarkdownIt): void {
  md.inline.ruler.before('link', 'wikilink', wikilinkRule);
  md.core.ruler.after('inline', 'block_embeds', blockEmbeds);
  md.renderer.rules.wikilink = (tokens, idx, _o, env) => wikilinkHtml(tokens[idx].meta.link, env);
  md.renderer.rules.wikiembed = (tokens, idx, _o, env: RenderEnv) => {
    const link = tokens[idx].meta.link as ParsedWikilink;
    if (!env?.linkEmbeds) return embedHtml(link, env, !!tokens[idx].meta.block);
    const display = wikilinkDisplay(link.alias && parseEmbedSize(link.alias) ? { ...link, alias: undefined } : link);
    return insideLink(tokens, idx) ? esc(display) : wikilinkHtml(link, env, display);
  };
}
