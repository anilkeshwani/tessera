import type MarkdownIt from 'markdown-it';
import type { StateBlock, StateCore, StateInline, Token } from 'markdown-it';
import type { FootnoteEnv, RenderEnv } from '../env';

function fnEnv(env: RenderEnv): FootnoteEnv {
  return (env.footnotes ??= { defs: new Set(), list: [], refs: new Map() });
}

/** Lines that would start a new block end a footnote definition's lazy continuation. */
const BLOCK_START = /^\s*(?:\[\^|#{1,6}\s|[-*+]\s|\d+[.)]\s|>|```|~~~|\$\$|%%)/;

/** `[^label]: text`, continued by lines indented at least two spaces (blank lines allowed between). */
function footnoteDef(state: StateBlock, startLine: number, endLine: number, silent: boolean): boolean {
  if (state.sCount[startLine] - state.blkIndent >= 4) return false;
  const src = state.src;
  const start = state.bMarks[startLine] + state.tShift[startLine];
  const max = state.eMarks[startLine];
  if (src.charCodeAt(start) !== 0x5b || src.charCodeAt(start + 1) !== 0x5e) return false;
  let pos = start + 2;
  for (; pos < max; pos++) {
    const c = src.charCodeAt(pos);
    if (c === 0x20 || c === 0x09) return false;
    if (c === 0x5d) break;
  }
  if (pos === start + 2 || pos >= max || src.charCodeAt(pos + 1) !== 0x3a) return false;
  if (silent) return true;

  const label = src.slice(start + 2, pos);
  const lines = [src.slice(pos + 2, max).replace(/^[ \t]+/, '')];
  let last = startLine;
  for (let l = startLine + 1; l < endLine; l++) {
    if (state.isEmpty(l)) continue;
    const indented = state.sCount[l] - state.blkIndent >= 2;
    const lazy = l === last + 1 && !BLOCK_START.test(src.slice(state.bMarks[l], state.eMarks[l]));
    if (!indented && !lazy) break;
    for (let k = last + 1; k <= l; k++) {
      lines.push(src.slice(state.bMarks[k] + Math.min(state.tShift[k], state.blkIndent), state.eMarks[k]).replace(/^(?: {1,4}|\t)/, ''));
    }
    last = l;
  }

  const fn = fnEnv(state.env);
  const open = state.push('footnote_def_open', '', 1);
  open.meta = { label, duplicate: fn.defs.has(label) };
  open.map = [startLine, last + 1];
  fn.defs.add(label);
  const inner: Token[] = [];
  const env = state.env as RenderEnv;
  env.nested = (env.nested ?? 0) + 1;
  state.md.block.parse(lines.join('\n'), state.md, env, inner);
  env.nested--;
  for (const t of inner) {
    t.level += state.level;
    if (t.map) t.map = [t.map[0] + startLine, t.map[1] + startLine];
    state.tokens.push(t);
  }
  state.push('footnote_def_close', '', -1);
  state.line = last + 1;
  return true;
}

function footnoteRef(state: StateInline, silent: boolean): boolean {
  const { src, pos } = state;
  if (src.charCodeAt(pos) !== 0x5b || src.charCodeAt(pos + 1) !== 0x5e) return false;
  const fn = (state.env as RenderEnv).footnotes;
  if (!fn) return false;
  let end = pos + 2;
  for (; end < state.posMax; end++) {
    const c = src.charCodeAt(end);
    if (c === 0x20 || c === 0x0a || c === 0x09) return false;
    if (c === 0x5d) break;
  }
  if (end >= state.posMax || end === pos + 2) return false;
  const label = src.slice(pos + 2, end);
  if (!fn.defs.has(label)) return false;
  if (!silent) {
    let id = fn.refs.get(label);
    if (id === undefined) {
      id = fn.list.length;
      fn.list.push({ label, count: 0 });
      fn.refs.set(label, id);
    }
    const t = state.push('footnote_ref', '', 0);
    t.meta = { id, sub: fn.list[id].count++, label };
  }
  state.pos = end + 1;
  return true;
}

function inlineFootnote(state: StateInline, silent: boolean): boolean {
  const { src, pos } = state;
  if (src.charCodeAt(pos) !== 0x5e || src.charCodeAt(pos + 1) !== 0x5b) return false;
  const end = state.md.helpers.parseLinkLabel(state, pos + 1);
  if (end < 0) return false;
  if (!silent) {
    const fn = fnEnv(state.env);
    const children: Token[] = [];
    state.md.inline.parse(src.slice(pos + 2, end), state.md, state.env, children);
    const id = fn.list.length;
    fn.list.push({ inline: children, count: 1 });
    const t = state.push('footnote_ref', '', 0);
    t.meta = { id, sub: 0 };
  }
  state.pos = end + 1;
  return true;
}

/** Moves definitions out of the flow and appends a numbered list of the referenced ones. */
function footnoteTail(state: StateCore): void {
  const defs = new Map<string, { tokens: Token[]; level: number }>();
  const out: Token[] = [];
  let cur: Token[] | null = null;
  let curLabel = '';
  let curLevel = 0;
  let skip = false;
  for (const t of state.tokens) {
    if (t.type === 'footnote_def_open') {
      cur = [];
      curLabel = t.meta.label;
      curLevel = t.level + 1;
      skip = t.meta.duplicate;
      continue;
    }
    if (t.type === 'footnote_def_close') {
      if (cur && !skip) defs.set(curLabel, { tokens: cur, level: curLevel });
      cur = null;
      continue;
    }
    if (cur) cur.push(t);
    else out.push(t);
  }
  const fn = (state.env as RenderEnv).footnotes;
  if (fn?.list.length) {
    const T = state.Token;
    const push = (type: string, nesting: 1 | 0 | -1, level: number, meta?: unknown): Token => {
      const t = new T(type, '', nesting);
      t.level = level;
      t.block = true;
      if (meta) t.meta = meta;
      out.push(t);
      return t;
    };
    push('footnote_block_open', 1, 0);
    fn.list.forEach((item, id) => {
      push('footnote_open', 1, 1, { id });
      let body: Token[];
      if (item.inline) {
        const p = new T('paragraph_open', 'p', 1);
        const inline = new T('inline', '', 0);
        inline.children = item.inline;
        const pc = new T('paragraph_close', 'p', -1);
        body = [p, inline, pc];
        for (const t of body) { t.level = 2; t.block = true; }
      } else {
        const def = defs.get(item.label ?? '');
        body = def?.tokens ?? [];
        const delta = 2 - (def?.level ?? 2);
        for (const t of body) t.level += delta;
      }
      const anchor = new T('footnote_anchor', '', 0);
      anchor.meta = { id, count: item.count };
      const lastIdx = body.length - 1;
      if (lastIdx >= 0 && body[lastIdx].type === 'paragraph_close') body.splice(lastIdx, 0, anchor);
      else body.push(anchor);
      out.push(...body);
      push('footnote_close', -1, 1);
    });
    push('footnote_block_close', -1, 0);
  }
  state.tokens.length = 0;
  for (const t of out) state.tokens.push(t);
}

/** Footnote references `[^id]`, definitions `[^id]: text` and inline footnotes `^[text]`. */
export function footnotesPlugin(md: MarkdownIt): void {
  md.block.ruler.before('reference', 'footnote_def', footnoteDef, { alt: ['paragraph', 'reference'] });
  md.inline.ruler.before('link', 'footnote_ref', footnoteRef);
  md.inline.ruler.after('footnote_ref', 'footnote_inline', inlineFootnote);
  md.core.ruler.after('inline', 'footnote_tail', footnoteTail);

  const r = md.renderer.rules;
  r.footnote_ref = (tokens, idx) => {
    const { id, sub } = tokens[idx].meta as { id: number; sub: number };
    const n = id + 1;
    return `<sup class="md-footnote-ref" data-footnote="${n}"><a href="#fn-${n}" id="fnref-${n}-${sub}">${n}</a></sup>`;
  };
  r.footnote_block_open = () => '<section class="md-footnotes"><hr class="md-footnotes-sep"><ol class="md-footnotes-list">\n';
  r.footnote_block_close = () => '</ol></section>\n';
  r.footnote_open = (tokens, idx) => `<li id="fn-${tokens[idx].meta.id + 1}" class="md-footnote">`;
  r.footnote_close = () => '</li>\n';
  r.footnote_anchor = (tokens, idx) => {
    const { id, count } = tokens[idx].meta as { id: number; count: number };
    let s = '';
    for (let k = 0; k < count; k++) s += ` <a href="#fnref-${id + 1}-${k}" class="md-footnote-backref" aria-label="Back to reference">↩︎</a>`;
    return s;
  };
}
