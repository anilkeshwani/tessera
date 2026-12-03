import type MarkdownIt from 'markdown-it';
import type { StateInline } from 'markdown-it';
import { TAG_RE, isValidTagBody } from '@/editor/syntax/patterns';
import { esc } from '../env';

const TAG_STICKY = new RegExp(TAG_RE.source.replace(/^\^/, ''), 'uy');
/** A tag must start the text or follow whitespace or opening punctuation, so "a#b" and "x/#y" are not tags. */
const PREV_OK = /[\s([{"'*_~>,;:!?]/u;

function tagRule(state: StateInline, silent: boolean): boolean {
  const pos = state.pos;
  const src = state.src;
  if (src.charCodeAt(pos) !== 0x23) return false;
  if ((state as StateInline & { linkLevel?: number }).linkLevel) return false;
  if (pos > 0 && !PREV_OK.test(src[pos - 1])) return false;
  TAG_STICKY.lastIndex = pos;
  const m = TAG_STICKY.exec(src);
  if (!m) return false;
  let end = Math.min(pos + m[0].length, state.posMax);
  let body = src.slice(pos + 1, end);
  // A trailing slash belongs to the sentence, not the tag.
  while (body.endsWith('/')) { body = body.slice(0, -1); end--; }
  if (!isValidTagBody(body)) return false;
  if (!silent) {
    const t = state.push('tag', '', 0);
    t.content = '#' + body;
  }
  state.pos = end;
  return true;
}

export function tagHtml(tag: string): string {
  const t = esc(tag);
  return `<a class="tag" href="${t}" data-tag="${t}">${t}</a>`;
}

/** Inline `#tag` and `#nested/tag`. Code spans, code blocks and link labels never contain tags. */
export function tagsPlugin(md: MarkdownIt): void {
  md.inline.ruler.before('link', 'tag', tagRule);
  md.renderer.rules.tag = (tokens, idx) => tagHtml(tokens[idx].content);
}
