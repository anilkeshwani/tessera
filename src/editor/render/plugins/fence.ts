import type MarkdownIt from 'markdown-it';
import { attrsHtml, esc, type RenderEnv } from '../env';
import { canDetectCode, codeInfoTag } from '../../code/languages';

/** Diagram languages other apps render that Tessera shows as code, with a note saying so. */
export const UNSUPPORTED_DIAGRAMS = new Set(['plantuml', 'puml', 'dot', 'graphviz', 'd2', 'tikz', 'vega', 'vega-lite', 'wavedrom', 'nomnoml', 'abc']);

/** Code block markup shared by fences, indented code and frontmatter shown as source. */
export function codeBlockHtml(code: string, lang: string, env: RenderEnv | undefined, extra = ''): string {
  const copy = env?.static ? '' : '<button type="button" class="md-copy-code" aria-label="Copy code" data-icon="copy"></button>';
  const l = esc(lang);
  const codeClass = lang ? ` class="language-${l}"` : '';
  const note = UNSUPPORTED_DIAGRAMS.has(lang.toLowerCase()) ? '<span class="md-code-note">Diagram type not supported</span>' : '';
  return `<div class="md-code-block" data-lang="${l}"${extra}><div class="md-code-header">${note}<span class="md-code-lang">${l}</span>${copy}</div><pre class="md-code-pre"><code${codeClass}>${esc(code)}</code></pre></div>\n`;
}

function stripFinalNewline(s: string): string {
  return s.endsWith('\n') ? s.slice(0, -1) : s;
}

/** Fenced and indented code as `div.md-code-block[data-lang]`; hydration adds highlighting and processors. */
export function fencePlugin(md: MarkdownIt): void {
  md.renderer.rules.fence = (tokens, idx, _o, env: RenderEnv) => {
    const t = tokens[idx];
    const lang = codeInfoTag(md.utils.unescapeAll(t.info));
    return codeBlockHtml(stripFinalNewline(t.content), lang, env, (canDetectCode(lang) ? ' data-fenced="true"' : '') + attrsHtml(t));
  };
  md.renderer.rules.code_block = (tokens, idx, _o, env: RenderEnv) => {
    const t = tokens[idx];
    return codeBlockHtml(stripFinalNewline(t.content), '', env, attrsHtml(t));
  };
}
