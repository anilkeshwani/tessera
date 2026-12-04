import MarkdownIt from 'markdown-it';
import { sanitizeToFragment } from '../render/sanitize';
import { mathPlugin } from '../render/plugins/math';
import { wikilinksPlugin } from '../render/plugins/wikilinks';
import { tagsPlugin } from '../render/plugins/tags';
import { highlightPlugin } from '../render/plugins/highlight';
import { linksPlugin } from '../render/plugins/links';
import { esc } from '../render/env';

function cellLines(text: string): string[] {
  const parts: string[] = [];
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '\\') { i++; continue; }
    if (text[i] === '`') {
      const run = /^`+/.exec(text.slice(i))![0];
      const re = /`+/g; re.lastIndex = i + run.length;
      for (let match = re.exec(text); match; match = re.exec(text)) if (match[0].length === run.length) { i = match.index + run.length - 1; break; }
    } else if (text[i] === '<') {
      const br = /^<br\s*\/?>/i.exec(text.slice(i));
      if (br) { parts.push(text.slice(start, i), br[0]); i += br[0].length - 1; start = i + 1; }
    }
  }
  parts.push(text.slice(start)); return parts;
}

export function cellRenderer(footnoteNumber: (label: string) => number | undefined = () => undefined): (text: string) => string {
  const md = new MarkdownIt({ html: false, linkify: true }).use(mathPlugin).use(wikilinksPlugin).use(linksPlugin).use(tagsPlugin).use(highlightPlugin);
  md.inline.ruler.before('text', 'cell_control', (state, silent) => {
    const rest = state.src.slice(state.pos);
    const task = /^\[([ xX])\](?!\()/.exec(rest);
    const foot = /^\[\^([^\]\s]+)\]/.exec(rest);
    const br = /^<br\s*\/?>/i.exec(rest);
    if (!task && !foot && !br) return false;
    const m = (task ?? foot ?? br)!;
    if (!silent) {
      const token = state.push('cell_control', '', 0);
      token.content = task ? `<input type="checkbox" class="lp-cell-task" aria-label="Toggle task" data-task-offset="${state.pos + (state.env.offset ?? 0)}"${task[1] !== ' ' ? ' checked' : ''}>`
        : foot ? `<sup><a class="lp-cell-footnote" data-footnote-label="${esc(foot[1])}" href="#fn-${footnoteNumber(foot[1]) ?? esc(foot[1])}">${footnoteNumber(foot[1]) ?? esc(foot[1])}</a></sup>` : '<br>';
    }
    state.pos += m[0].length;
    return true;
  });
  md.renderer.rules.cell_control = (tokens, i) => tokens[i].content;
  const code = md.renderer.rules.code_inline!;
  md.renderer.rules.code_inline = (tokens, i, options, env, self) => {
    tokens[i].content = tokens[i].content.replace(/\\\|/g, '|');
    return code(tokens, i, options, env, self);
  };
  return (text) => {
    // Breaks outside code spans define portable list lines without enabling arbitrary HTML.
    const parts = cellLines(text);
    let offset = 0, html = '', list = '';
    for (const part of parts) {
      if (/^<br\s*\/?>$/i.test(part)) { offset += part.length; if (!list) html += '<br>'; continue; }
      const item = /^\s*(- |(\d+)\. )/.exec(part);
      const kind = item ? item[2] ? 'ol' : 'ul' : '';
      if (kind !== list) { if (list) html += `</${list}>`; if (kind) html += `<${kind}${item?.[2] ? ` start="${item[2]}"` : ''}>`; list = kind; }
      const content = item ? part.slice(item[0].length) : part;
      html += (kind ? '<li>' : '') + md.renderInline(content, { offset: offset + (item?.[0].length ?? 0) }) + (kind ? '</li>' : '');
      offset += part.length;
    }
    if (list) html += `</${list}>`;
    const box = document.createElement('div'); box.append(sanitizeToFragment(html)); return box.innerHTML;
  };
}

export function renderCellHtml(text: string): string { return cellRenderer()(text); }
