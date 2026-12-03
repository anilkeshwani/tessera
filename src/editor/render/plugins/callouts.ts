import type MarkdownIt from 'markdown-it';
import type { StateCore, Token } from 'markdown-it';
import { CALLOUT_HEADER_RE, CALLOUT_ICONS, parseCalloutHeader, type CalloutInfo } from '@/editor/syntax/patterns';
import { attrsHtml, esc, lineAttr } from '../env';

/** Rewrites blockquotes whose first line is `[!type]` into callout tokens. Runs before inline parsing. */
function callouts(state: StateCore): void {
  const tokens = state.tokens;
  for (let i = 0; i < tokens.length; i++) {
    const open = tokens[i];
    if (open.type !== 'blockquote_open') continue;
    const para = tokens[i + 1];
    const inline = tokens[i + 2];
    if (para?.type !== 'paragraph_open' || inline?.type !== 'inline') continue;
    const nl = inline.content.indexOf('\n');
    const first = nl < 0 ? inline.content : inline.content.slice(0, nl);
    const info = parseCalloutHeader(first);
    if (!info) continue;

    let j = i + 1;
    for (let depth = 1; j < tokens.length; j++) {
      if (tokens[j].type === 'blockquote_open') depth++;
      else if (tokens[j].type === 'blockquote_close' && --depth === 0) break;
    }
    const close = tokens[j];
    open.type = 'callout_open';
    open.tag = 'div';
    open.meta = { callout: info };
    close.type = 'callout_close';
    close.tag = 'div';

    const T = state.Token;
    const make = (type: string, nesting: 1 | 0 | -1, level: number): Token => {
      const t = new T(type, 'div', nesting);
      t.level = level;
      t.block = nesting !== 0;
      t.meta = { callout: info };
      return t;
    };
    const lvl = open.level + 1;
    const titleOpen = make('callout_title_open', 1, lvl);
    const titleInline = new T('inline', '', 0);
    titleInline.level = lvl + 1;
    titleInline.content = (CALLOUT_HEADER_RE.exec(first.trim())?.[3] ?? '').trim() || info.title;
    titleInline.children = [];
    if (open.map) titleInline.map = [open.map[0], open.map[0] + 1];
    const titleClose = make('callout_title_close', -1, lvl);
    const contentOpen = make('callout_content_open', 1, lvl);
    const contentClose = make('callout_content_close', -1, lvl);

    let removed = 0;
    const rest = nl < 0 ? '' : inline.content.slice(nl + 1);
    if (rest.trim() === '') {
      tokens.splice(i + 1, 3);
      removed = 3;
    } else {
      inline.content = rest;
      if (para.map) para.map = [para.map[0] + 1, para.map[1]];
      if (inline.map) inline.map = [inline.map[0] + 1, inline.map[1]];
    }
    tokens.splice(j - removed, 0, contentClose);
    tokens.splice(i + 1, 0, titleOpen, titleInline, titleClose, contentOpen);
  }
}

export function calloutsPlugin(md: MarkdownIt): void {
  md.core.ruler.before('inline', 'callouts', callouts);
  const r = md.renderer.rules;
  r.callout_open = (tokens, idx, _o, env) => {
    const t = tokens[idx];
    const c = t.meta.callout as CalloutInfo;
    const cls = 'callout md-callout' + (c.fold ? ' is-collapsible' : '') + (c.fold === '-' ? ' is-collapsed' : '');
    const line = t.map ? ` data-line="${lineAttr(env, t.map[0])}"` : '';
    return `<div class="${cls}" data-callout="${esc(c.rawType)}" data-callout-type="${c.type}" data-callout-fold="${c.fold}"${line}${attrsHtml(t)}>\n`;
  };
  r.callout_close = () => '</div>\n';
  r.callout_title_open = (tokens, idx) => {
    const c = tokens[idx].meta.callout as CalloutInfo;
    return `<div class="md-callout-title"><span class="md-callout-icon" data-icon="${CALLOUT_ICONS[c.type] ?? 'pencil'}"></span><div class="md-callout-title-inner">`;
  };
  r.callout_title_close = (tokens, idx) => {
    const c = tokens[idx].meta.callout as CalloutInfo;
    return `</div>${c.fold ? '<span class="md-callout-fold" data-icon="chevron-down"></span>' : ''}</div>\n`;
  };
  r.callout_content_open = () => '<div class="md-callout-content">\n';
  r.callout_content_close = () => '</div>\n';
}
