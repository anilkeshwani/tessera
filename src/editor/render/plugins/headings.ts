import type MarkdownIt from 'markdown-it';
import type { StateCore, Token } from 'markdown-it';
import { slugify } from '@/editor/syntax/patterns';
import { esc, type RenderEnv } from '../env';

export function inlineText(children: Token[] | null): string {
  let s = '';
  for (const c of children ?? []) {
    if (c.type === 'text' || c.type === 'code_inline' || c.type === 'math_inline') s += c.content;
    else if (c.type === 'wikilink') s += c.meta.link.alias || c.meta.link.path || c.content;
    else if (c.type === 'tag') s += c.content;
    else if (c.type === 'softbreak' || c.type === 'hardbreak') s += ' ';
    else if (c.children) s += inlineText(c.children);
  }
  return s;
}

function headings(state: StateCore): void {
  const env = state.env as RenderEnv;
  const counts = (env.slugCounts ??= new Map());
  const tokens = state.tokens;
  for (let i = 0; i < tokens.length - 1; i++) {
    const t = tokens[i];
    if (t.type !== 'heading_open') continue;
    const inline = tokens[i + 1];
    t.attrSet('data-heading', inline.content);
    const base = slugify(inlineText(inline.children));
    if (!base) continue;
    const n = counts.get(base) ?? 0;
    counts.set(base, n + 1);
    t.attrSet('id', n ? `${base}-${n}` : base);
  }
}

/**
 * Heading ids from slugify (deduplicated per document) and `data-heading` with the raw text.
 * Top-level headings also get a collapse toggle and an anchor link unless the render is static.
 */
export function headingsPlugin(md: MarkdownIt): void {
  md.core.ruler.after('inline', 'heading_ids', headings);
  md.renderer.rules.heading_open = (tokens, idx, options, env: RenderEnv, self) => {
    const t = tokens[idx];
    const html = self.renderToken(tokens, idx, options);
    if (env?.static || t.level !== 0) return html;
    return html + '<span class="md-heading-collapse" data-icon="chevron-down" aria-hidden="true"></span>';
  };
  md.renderer.rules.heading_close = (tokens, idx, options, env: RenderEnv, self) => {
    const id = tokens[idx - 2]?.attrGet('id');
    const anchor = !env?.static && id ? `<a class="md-heading-anchor" href="#${esc(id)}" aria-label="Link to heading" data-icon="link"></a>` : '';
    return anchor + self.renderToken(tokens, idx, options);
  };
}
