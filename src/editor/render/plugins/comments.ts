import type MarkdownIt from 'markdown-it';
import type { StateBlock, StateInline } from 'markdown-it';

function inlineComment(state: StateInline): boolean {
  const { src, pos } = state;
  if (src.charCodeAt(pos) !== 0x25 || src.charCodeAt(pos + 1) !== 0x25) return false;
  const end = src.indexOf('%%', pos + 2);
  if (end < 0 || end + 2 > state.posMax) return false;
  state.pos = end + 2;
  return true;
}

function blockComment(state: StateBlock, startLine: number, endLine: number, silent: boolean): boolean {
  if (state.sCount[startLine] - state.blkIndent >= 4) return false;
  const src = state.src;
  const pos = state.bMarks[startLine] + state.tShift[startLine];
  const max = state.eMarks[startLine];
  if (src.charCodeAt(pos) !== 0x25 || src.charCodeAt(pos + 1) !== 0x25) return false;
  const close = src.indexOf('%%', pos + 2);

  if (close >= 0 && close + 2 <= max) {
    // "%%x%% more text" is an inline comment inside a paragraph.
    if (src.slice(close + 2, max).trim() !== '') return false;
    if (!silent) state.line = startLine + 1;
    return true;
  }
  if (silent) return true;

  let closeLine = -1;
  if (close >= 0) {
    for (let l = startLine + 1; l < endLine; l++) {
      if (state.eMarks[l] >= close) {
        if (close >= state.bMarks[l]) closeLine = l;
        break;
      }
    }
  }
  if (closeLine < 0) {
    // An unclosed comment hides the rest of the note.
    state.line = endLine;
    return true;
  }
  const rest = src.slice(close + 2, state.eMarks[closeLine]);
  if (rest.trim() === '') {
    state.line = closeLine + 1;
  } else {
    // Text after the closing marker stays visible: restart the line just after "%%".
    const ws = rest.length - rest.trimStart().length;
    state.bMarks[closeLine] = close + 2;
    state.tShift[closeLine] = ws;
    state.sCount[closeLine] = state.blkIndent + Math.min(ws, 3);
    state.line = closeLine;
  }
  return true;
}

/** `%%comments%%`, inline and as blocks. Comments produce no output at all. */
export function commentsPlugin(md: MarkdownIt): void {
  md.block.ruler.before('table', 'comment', blockComment, { alt: ['paragraph', 'reference', 'blockquote', 'list'] });
  md.inline.ruler.before('escape', 'comment', inlineComment);
}
