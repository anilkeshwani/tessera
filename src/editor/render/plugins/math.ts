import type MarkdownIt from 'markdown-it';
import type { StateBlock, StateInline } from 'markdown-it';
import { attrsHtml, esc, type RenderEnv } from '../env';
import { codeBlockHtml } from './fence';

const DOLLAR = 0x24;

function isSpace(c: number): boolean {
  return c === 0x20 || c === 0x09 || c === 0x0a;
}

/** `$tex$` (pandoc rules: no space inside the delimiters, no digit after the closer) and inline `$$tex$$`. */
function mathInline(state: StateInline, silent: boolean): boolean {
  const { src, pos: start } = state;
  const max = state.posMax;
  if (src.charCodeAt(start) !== DOLLAR) return false;
  const display = src.charCodeAt(start + 1) === DOLLAR;
  const open = display ? 2 : 1;
  const first = start + open;
  if (first >= max) return false;
  if (!display && isSpace(src.charCodeAt(first))) return false;
  let i = first;
  let end = -1;
  while (i < max) {
    const c = src.charCodeAt(i);
    if (c === 0x5c) {
      i += 2;
      continue;
    }
    if (c === DOLLAR) {
      if (display) {
        if (src.charCodeAt(i + 1) === DOLLAR && i + 1 < max) {
          end = i;
          break;
        }
      } else {
        const next = src.charCodeAt(i + 1);
        if (!isSpace(src.charCodeAt(i - 1)) && !(next >= 0x30 && next <= 0x39)) {
          end = i;
          break;
        }
      }
    }
    i++;
  }
  if (end <= first) return false;
  if (!silent) {
    const t = state.push('math_inline', '', 0);
    t.content = src.slice(first, end);
    t.meta = { display };
  }
  state.pos = end + open;
  return true;
}

/** `$$` blocks, either on one line (`$$x$$`) or spanning lines until a line ending in `$$`. */
function mathBlock(state: StateBlock, startLine: number, endLine: number, silent: boolean): boolean {
  if (state.sCount[startLine] - state.blkIndent >= 4) return false;
  const src = state.src;
  const pos = state.bMarks[startLine] + state.tShift[startLine];
  const max = state.eMarks[startLine];
  if (src.charCodeAt(pos) !== DOLLAR || src.charCodeAt(pos + 1) !== DOLLAR) return false;
  const firstRest = src.slice(pos + 2, max).trimEnd();
  let content: string;
  let next: number;
  if (firstRest.endsWith('$$') && firstRest.length >= 2) {
    content = firstRest.slice(0, -2);
    next = startLine + 1;
  } else {
    const lines = [firstRest];
    let found = -1;
    for (let l = startLine + 1; l < endLine; l++) {
      if (state.sCount[l] < state.blkIndent && !state.isEmpty(l)) break;
      const text = src.slice(state.bMarks[l] + state.tShift[l], state.eMarks[l]).trimEnd();
      if (text.endsWith('$$')) {
        lines.push(text.slice(0, -2));
        found = l;
        break;
      }
      lines.push(src.slice(state.bMarks[l] + Math.min(state.tShift[l], state.blkIndent), state.eMarks[l]));
    }
    if (found < 0) return false;
    content = lines.join('\n');
    next = found + 1;
  }
  if (silent) return true;
  const t = state.push('math_block', 'div', 0);
  t.block = true;
  t.content = content.trim();
  t.map = [startLine, next];
  t.markup = '$$';
  state.line = next;
  return true;
}

export function mathPlugin(md: MarkdownIt): void {
  md.inline.ruler.before('escape', 'math_inline', mathInline);
  md.block.ruler.before('fence', 'math_block', mathBlock, { alt: ['paragraph', 'reference', 'blockquote', 'list'] });
  md.renderer.rules.math_inline = (tokens, idx, _o, env: RenderEnv) => {
    const t = tokens[idx];
    if (env?.noProcessors) return `<code>${esc(t.content)}</code>`;
    const cls = t.meta?.display ? 'md-math md-math-display' : 'md-math';
    return `<span class="${cls}" data-tex="${esc(t.content)}">${esc(t.content)}</span>`;
  };
  md.renderer.rules.math_block = (tokens, idx, _o, env: RenderEnv) => {
    const t = tokens[idx];
    if (env?.noProcessors) return codeBlockHtml(t.content, 'latex', env, attrsHtml(t));
    return `<div class="md-math md-math-block" data-tex="${esc(t.content)}"${attrsHtml(t)}>${esc(t.content)}</div>\n`;
  };
}
