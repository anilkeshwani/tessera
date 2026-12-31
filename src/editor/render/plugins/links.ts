import type MarkdownIt from 'markdown-it';
import type { StateCore, Token } from 'markdown-it';
import { isExternalUrl, parseWikilinkInner, splitImageAlt } from '@/editor/syntax/patterns';
import { esc, insideLink, isLinkResolved, type RenderEnv } from '../env';

function safeDecode(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

/** Turns a Markdown link destination ("My%20note.md#H") into link text ("My note.md#H"). */
export function hrefToLinktext(href: string): string {
  const hash = href.indexOf('#');
  if (hash < 0) return safeDecode(href);
  return safeDecode(href.slice(0, hash)) + '#' + safeDecode(href.slice(hash + 1));
}

const YOUTUBE_RE = /^https?:\/\/(?:www\.|m\.)?(?:youtube\.com\/watch\?(?:.*&)?v=|youtu\.be\/)([\w-]{6,})/;

function processLink(t: Token, env: RenderEnv): void {
  const href = t.attrGet('href') ?? '';
  if (isExternalUrl(href)) {
    t.attrJoin('class', 'external-link');
    t.attrSet('target', '_blank');
    t.attrSet('rel', 'noopener noreferrer');
    return;
  }
  const linktext = hrefToLinktext(href);
  const { path } = parseWikilinkInner(linktext);
  t.attrJoin('class', isLinkResolved(env, path) ? 'internal-link' : 'internal-link is-unresolved');
  t.attrSet('data-href', linktext);
}

function processImage(t: Token, TokenCtor: StateCore['Token'], env: RenderEnv): void {
  const src = t.attrGet('src') ?? '';
  const { alt, size } = splitImageAlt(t.content);
  if (!isExternalUrl(src) && !src.startsWith('data:')) {
    const linktext = hrefToLinktext(src);
    const parsed = parseWikilinkInner(linktext);
    t.type = 'wikiembed';
    t.meta = { link: { ...parsed, alias: size ? `${size.width}${size.height ? 'x' + size.height : ''}` : alt || undefined } };
    return;
  }
  if (env.linkEmbeds) return;
  const yt = YOUTUBE_RE.exec(src);
  if (yt) {
    t.type = 'video_embed';
    t.meta = { src: `https://www.youtube.com/embed/${yt[1]}`, size };
    return;
  }
  if (size) {
    if (size.width) t.attrSet('width', String(size.width));
    if (size.height) t.attrSet('height', String(size.height));
    const text = new TokenCtor('text', '', 0);
    text.content = alt;
    t.children = alt ? [text] : [];
  }
}

function walk(state: StateCore): void {
  const env = state.env as RenderEnv;
  for (const block of state.tokens) {
    if (block.type !== 'inline' || !block.children) continue;
    for (const t of block.children) {
      if (t.type === 'link_open') processLink(t, env);
      else if (t.type === 'image') processImage(t, state.Token, env);
    }
  }
}

/**
 * Classifies Markdown links: URLs become external links that open in a new window, everything
 * else is an internal link with `data-href`. Images get sizes from "alt|100x200"; images with
 * vault paths become embeds.
 */
export function linksPlugin(md: MarkdownIt): void {
  // Fuzzy links would turn "Note.md" into a URL (".md" is a TLD).
  md.linkify.set({ fuzzyLink: false });
  md.core.ruler.after('linkify', 'md_links', walk);
  const image = md.renderer.rules.image!;
  md.renderer.rules.image = (tokens, idx, options, env: RenderEnv, self) => {
    if (!env?.linkEmbeds) return image(tokens, idx, options, env, self);
    const t = tokens[idx];
    const src = t.attrGet('src') ?? '';
    const external = isExternalUrl(src);
    const label = esc(splitImageAlt(t.content).alt || (external ? src : 'image'));
    if (!external || insideLink(tokens, idx)) return label;
    return `<a class="external-link" href="${esc(src)}">${label}</a>`;
  };
  md.renderer.rules.video_embed = (tokens, idx) => {
    const { src, size } = tokens[idx].meta as { src: string; size: { width?: number; height?: number } | null };
    const w = size?.width ? ` width="${size.width}"` : '';
    const h = size?.height ? ` height="${size.height}"` : '';
    return `<iframe class="md-video-embed" src="${esc(src)}"${w}${h} allow="fullscreen; picture-in-picture" allowfullscreen></iframe>`;
  };
}
