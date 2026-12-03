import type MarkdownIt from 'markdown-it';
import type { Delimiter, StateInline } from 'markdown-it';
import { splitHighlightColor } from '@/editor/syntax/patterns';

const EQ = 0x3d;

function tokenize(state: StateInline, silent: boolean): boolean {
  if (silent || state.src.charCodeAt(state.pos) !== EQ) return false;
  const scanned = state.scanDelims(state.pos, true);
  let len = scanned.length;
  if (len < 2) return false;
  if (len % 2) {
    state.push('text', '', 0).content = '=';
    len--;
  }
  for (let i = 0; i < len; i += 2) {
    state.push('text', '', 0).content = '==';
    state.delimiters.push({ marker: EQ, length: 0, token: state.tokens.length - 1, end: -1, open: scanned.can_open, close: scanned.can_close });
  }
  state.pos += scanned.length;
  return true;
}

function postProcess(state: StateInline, delimiters: Delimiter[]): void {
  const lone: number[] = [];
  for (const d of delimiters) {
    if (d.marker !== EQ || d.end === -1) continue;
    const end = delimiters[d.end];
    const open = state.tokens[d.token];
    open.type = 'mark_open';
    open.tag = 'mark';
    open.nesting = 1;
    open.markup = '==';
    open.content = '';
    const close = state.tokens[end.token];
    close.type = 'mark_close';
    close.tag = 'mark';
    close.nesting = -1;
    close.markup = '==';
    close.content = '';
    const before = state.tokens[end.token - 1];
    if (before.type === 'text' && before.content === '=') lone.push(end.token - 1);

    const first = state.tokens[d.token + 1];
    if (first?.type === 'text') {
      const { color, text } = splitHighlightColor(first.content);
      if (color) {
        first.content = text;
        open.attrSet('class', `md-hl-${color}`);
        open.attrSet('data-color', color);
      }
    }
  }
  // An odd "=" next to a closing marker belongs outside the mark.
  while (lone.length) {
    const i = lone.pop()!;
    let j = i + 1;
    while (j < state.tokens.length && state.tokens[j].type === 'mark_close') j++;
    j--;
    if (i !== j) [state.tokens[i], state.tokens[j]] = [state.tokens[j], state.tokens[i]];
  }
}

/** `==highlight==` as `<mark>`, with an optional leading color emoji (`==🔴text==`). */
export function highlightPlugin(md: MarkdownIt): void {
  md.inline.ruler.before('emphasis', 'highlight', tokenize);
  md.inline.ruler2.before('emphasis', 'highlight', (state) => {
    postProcess(state, state.delimiters);
    for (const meta of state.tokens_meta) if (meta?.delimiters) postProcess(state, meta.delimiters);
    return true;
  });
}
