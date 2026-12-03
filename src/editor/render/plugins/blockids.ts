import type MarkdownIt from 'markdown-it';
import type { StateCore, Token } from 'markdown-it';
import { BLOCK_ID_RE } from '@/editor/syntax/patterns';

function setId(t: Token, id: string): void {
  t.attrSet('id', '^' + id);
  t.attrSet('data-block-id', id);
}

/** Index of the block token that ends right before `idx`, at the same level. */
function previousBlock(tokens: Token[], idx: number): number {
  const prev = tokens[idx - 1];
  if (!prev) return -1;
  if (prev.nesting === 0) return prev.block ? idx - 1 : -1;
  if (prev.nesting === 1) return -1;
  for (let k = idx - 2; k >= 0; k--) {
    if (tokens[k].nesting === 1 && tokens[k].level === prev.level) return k;
  }
  return -1;
}

/**
 * Block ids: " ^id" at the end of a paragraph or list item is hidden and becomes the block's id.
 * A paragraph holding only "^id" names the block before it (tables, quotes, lists).
 */
function blockIds(state: StateCore): void {
  const tokens = state.tokens;
  for (let i = 1; i < tokens.length; i++) {
    const t = tokens[i];
    if (t.type !== 'inline') continue;
    // Tasks put a checkbox token between the paragraph and its inline content.
    const pIdx = tokens[i - 1].type === 'task_checkbox' ? i - 2 : i - 1;
    if (tokens[pIdx]?.type !== 'paragraph_open') continue;
    const m = BLOCK_ID_RE.exec(t.content);
    if (!m) continue;
    const id = m[1];
    if (t.content.trim() === '^' + id && pIdx === i - 1) {
      const target = previousBlock(tokens, i - 1);
      if (target >= 0) setId(tokens[target], id);
      tokens.splice(i - 1, 3);
      i -= 2;
      continue;
    }
    t.content = t.content.slice(0, m.index).trimEnd();
    const li = tokens[pIdx - 1];
    setId(li?.type === 'list_item_open' ? li : tokens[pIdx], id);
  }
}

export function blockIdsPlugin(md: MarkdownIt): void {
  md.core.ruler.before('inline', 'block_ids', blockIds);
}
