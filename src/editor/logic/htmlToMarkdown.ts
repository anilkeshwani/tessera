import { normalize, serializeTable, type Align } from './tableModel';

interface Ctx {
  bold: boolean;
  italic: boolean;
  strike: boolean;
  mark: boolean;
  link: boolean;
  cell: boolean;
}

const ROOT: Ctx = { bold: false, italic: false, strike: false, mark: false, link: false, cell: false };

// Private-use sentinels stand in for <br> (BR) and a paragraph break (PB) until a block is finished.
const BR = '';
const PB = '';
const EDGE_WS = /^[ ]*/;
const EDGE_WS_END = /[ ]*$/;

const SKIP = new Set([
  'script', 'style', 'meta', 'head', 'title', 'link', 'noscript', 'template', 'svg', 'iframe',
  'button', 'select', 'textarea', 'object', 'embed', 'audio', 'video', 'canvas', 'input',
]);

const BLOCK = new Set([
  'p', 'div', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'ul', 'ol', 'li', 'blockquote', 'pre', 'table',
  'hr', 'section', 'article', 'header', 'footer', 'main', 'nav', 'aside', 'figure', 'figcaption',
  'details', 'summary', 'dl', 'dt', 'dd', 'address', 'form', 'fieldset', 'center', 'body', 'html',
  'thead', 'tbody', 'tfoot', 'tr', 'td', 'th', 'caption',
]);

const tagOf = (el: Element) => el.tagName.toLowerCase();

function styleValue(el: Element, prop: string): string | null {
  const style = el.getAttribute('style');
  if (!style) return null;
  const m = new RegExp(`(?:^|;)\\s*${prop}\\s*:\\s*([^;]+)`, 'i').exec(style);
  return m ? m[1].trim().toLowerCase() : null;
}

function isHidden(el: Element): boolean {
  if (el.hasAttribute('hidden')) return true;
  const style = el.getAttribute('style') ?? '';
  return /display\s*:\s*none/i.test(style) || /mso-list\s*:\s*Ignore/i.test(style);
}

function isBold(el: Element, tag: string): boolean {
  const w = styleValue(el, 'font-weight');
  if (w !== null) {
    if (w === 'bold' || w === 'bolder') return true;
    const n = parseInt(w, 10);
    return !Number.isNaN(n) && n >= 600;
  }
  return tag === 'b' || tag === 'strong';
}

function isItalic(el: Element, tag: string): boolean {
  const s = styleValue(el, 'font-style');
  if (s !== null) return s === 'italic' || s === 'oblique';
  return tag === 'em' || tag === 'i';
}

function isStrike(el: Element, tag: string): boolean {
  if (tag === 's' || tag === 'del' || tag === 'strike') return true;
  const d = (styleValue(el, 'text-decoration') ?? '') + ' ' + (styleValue(el, 'text-decoration-line') ?? '');
  return d.includes('line-through');
}

function hasBlockDescendant(el: Element): boolean {
  for (const child of Array.from(el.children)) {
    const tag = tagOf(child);
    if (SKIP.has(tag)) continue;
    if (BLOCK.has(tag) || hasBlockDescendant(child)) return true;
  }
  return false;
}

function escapeText(t: string, link: boolean): string {
  const isAlnum = (c: string | undefined) => c !== undefined && /[\p{L}\p{N}]/u.test(c);
  return t.replace(/[\\*`_<&~=[\]]/g, (ch, i: number) => {
    const next = t[i + 1];
    const prev = t[i - 1];
    switch (ch) {
      case '\\':
        return next === undefined || /[!-/:-@[-`{-~]/.test(next) ? '\\\\' : ch;
      case '*':
      case '`':
        return '\\' + ch;
      case '_':
        return isAlnum(prev) && isAlnum(next) ? ch : '\\_';
      case '<':
        return next !== undefined && /[A-Za-z/!?]/.test(next) ? '\\<' : ch;
      case '&':
        return /^&(#\w+|\w+);/.test(t.slice(i)) ? '\\&' : ch;
      case '~':
        return prev === '~' || next === '~' ? '\\~' : ch;
      case '=':
        return prev === '=' || next === '=' ? '\\=' : ch;
      case '[':
        return link || /^\[[^[\]]*\][([]/.test(t.slice(i)) ? '\\[' : ch;
      default:
        return link || (/\[[^[\]]*$/.test(t.slice(0, i)) && (next === '(' || next === '[')) ? '\\]' : ch;
    }
  });
}

function lineStartEscape(line: string): string {
  return line
    .replace(/^(\s*)(#{1,6})(?=\s|$)/, '$1\\$2')
    .replace(/^(\s*)>/, '$1\\>')
    .replace(/^(\s*)([-+])(?=\s|$)/, '$1\\$2')
    .replace(/^(\s*)-(?=-*\s*$)/, '$1\\-')
    .replace(/^(\s*\d{1,9})([.)])(?=\s|$)/, '$1\\$2');
}

function encodeUrl(url: string): string {
  return url
    .replace(/\s/g, (c) => encodeURIComponent(c))
    .replace(/\(/g, '%28')
    .replace(/\)/g, '%29')
    .replace(/</g, '%3C')
    .replace(/>/g, '%3E');
}

function isUnsafeUrl(url: string, allowImageData: boolean): boolean {
  // Browsers ignore whitespace and control characters inside the scheme.
  const scheme = url.replace(/[\u0000- ]/g, '').toLowerCase();
  if (/^(javascript|vbscript):/.test(scheme)) return true;
  return scheme.startsWith('data:') && !(allowImageData && scheme.startsWith('data:image/'));
}

function join(out: string, piece: string): string {
  if (!piece) return out;
  let p = piece;
  if (p[0] === ' ' && /[ ]$/.test(out)) p = p.replace(/^ +/, '');
  if (p[0] === BR || p[0] === PB) out = out.replace(/ +$/, '');
  return out + p;
}

// Moves edge whitespace outside the markers so `<b>foo </b>bar` gives `**foo** bar`.
function wrapTrim(inner: string, open: string, close: string): string {
  const lead = EDGE_WS.exec(inner)![0];
  const rest = inner.slice(lead.length);
  const trail = EDGE_WS_END.exec(rest)![0];
  const core = rest.slice(0, rest.length - trail.length);
  return core === '' ? inner : lead + open + core + close + trail;
}

function inlineOf(parent: Node, ctx: Ctx): string {
  let out = '';
  for (const n of Array.from(parent.childNodes)) out = appendInline(out, n, ctx);
  return out;
}

function codeSpan(raw: string): string {
  const text = raw.replace(/[\s ]+/g, ' ').trim();
  if (text === '') return '';
  const longest = Math.max(0, ...(text.match(/`+/g) ?? []).map((r) => r.length));
  const fence = '`'.repeat(longest + 1);
  const pad = text.startsWith('`') || text.endsWith('`') ? ' ' : '';
  return fence + pad + text + pad + fence;
}

function appendInline(out: string, node: Node, ctx: Ctx): string {
  if (node.nodeType === 3) {
    const raw = ((node as Text).data ?? '')
      .replace(/[]/g, '')
      .replace(/ /g, ' ')
      .replace(/[ \t\n\r\f]+/g, ' ');
    return join(out, escapeText(raw, ctx.link));
  }
  if (node.nodeType !== 1) return out;
  const el = node as Element;
  const tag = tagOf(el);
  if (SKIP.has(tag) || isHidden(el)) return out;

  if (tag === 'br') return out.replace(/ +$/, '') + BR;
  if (tag === 'img') return join(out, imageMarkdown(el));
  if (tag === 'code') return join(out, codeSpan(el.textContent ?? ''));
  if (BLOCK.has(tag)) return join(join(out, ' '), inlineOf(el, ctx)) + ' ';

  let inner: string;
  if (tag === 'a') {
    inner = linkMarkdown(el, ctx);
  } else {
    const bold = isBold(el, tag) && !ctx.bold;
    const italic = isItalic(el, tag) && !ctx.italic;
    const strike = isStrike(el, tag) && !ctx.strike;
    const mark = tag === 'mark' && !ctx.mark;
    inner = inlineOf(el, {
      ...ctx,
      bold: ctx.bold || bold,
      italic: ctx.italic || italic,
      strike: ctx.strike || strike,
      mark: ctx.mark || mark,
    });
    if (italic) inner = wrapTrim(inner, '*', '*');
    if (bold) inner = wrapTrim(inner, '**', '**');
    if (strike) inner = wrapTrim(inner, '~~', '~~');
    if (mark) inner = wrapTrim(inner, '==', '==');
  }
  return join(out, inner);
}

function imageMarkdown(el: Element): string {
  const src = (el.getAttribute('src') ?? '').trim();
  if (!src || isUnsafeUrl(src, true)) return '';
  const alt = (el.getAttribute('alt') ?? '').replace(/\s+/g, ' ').trim().replace(/[[\]]/g, '\\$&');
  return `![${alt}](${encodeUrl(src)})`;
}

function linkMarkdown(el: Element, ctx: Ctx): string {
  const inner = inlineOf(el, { ...ctx, link: true });
  const href = (el.getAttribute('href') ?? '').trim();
  if (!href || isUnsafeUrl(href, false)) return inner;
  const text = (el.textContent ?? '').replace(/[\s ]+/g, ' ').trim();
  if (text === '' && inner.replace(/[ ]/g, '') === '') return '';
  const bare = href.replace(/^mailto:/i, '');
  if ((text === href || text === bare) && !/[\s<>]/.test(href)) return text;
  return wrapTrim(inner, '[', `](${encodeUrl(href)})`);
}

function normalizeBreaks(s: string): string {
  return s.replace(/[ ]*[][ ]*/g, (run) => {
    const count = (run.match(/[]/g) ?? []).length;
    return run.includes(PB) || count >= 2 ? PB : BR;
  });
}

function toParagraphs(buf: string, cell: boolean): string[] {
  const s = normalizeBreaks(buf).replace(EDGE_WS, '').replace(EDGE_WS_END, '');
  if (s === '') return [];
  if (cell) return [s.replace(/[]/g, '<br>')];
  return s
    .split(PB)
    .map((p) => p.split(BR).join('\\\n').split('\n').map(lineStartEscape).join('\n'))
    .filter((p) => p !== '');
}

function toLine(buf: string): string {
  return buf.replace(/[]+/g, ' ').replace(/ {2,}/g, ' ').trim();
}

function blocksOf(parent: Node, ctx: Ctx): string[] {
  const blocks: string[] = [];
  let buf = '';
  const flush = () => {
    blocks.push(...toParagraphs(buf, ctx.cell));
    buf = '';
  };
  for (const n of Array.from(parent.childNodes)) {
    if (n.nodeType === 1) {
      const el = n as Element;
      const tag = tagOf(el);
      if (SKIP.has(tag) || isHidden(el)) continue;
      // A link wrapping blocks stays inline so the link survives; other inline wrappers are transparent.
      if (BLOCK.has(tag) || (tag !== 'a' && hasBlockDescendant(el))) {
        flush();
        blocks.push(...renderBlock(el, tag, ctx));
        continue;
      }
    }
    buf = appendInline(buf, n, ctx);
  }
  flush();
  return blocks.filter((b) => b !== '');
}

function renderBlock(el: Element, tag: string, ctx: Ctx): string[] {
  if (/^h[1-6]$/.test(tag)) {
    // Headings are bold already, so strong markers inside them would be noise.
    const line = toLine(inlineOf(el, { ...ctx, bold: true }));
    return line ? ['#'.repeat(Number(tag[1])) + ' ' + line] : [];
  }
  switch (tag) {
    case 'hr':
      return ctx.cell ? [] : ['---'];
    case 'pre':
      return renderPre(el, ctx);
    case 'ul':
    case 'ol': {
      const list = renderList(el, ctx);
      return list ? [list] : [];
    }
    case 'blockquote': {
      const inner = blocksOf(el, ctx);
      if (inner.length === 0) return [];
      return [inner.join('\n\n').split('\n').map((l) => (l ? '> ' + l : '>')).join('\n')];
    }
    case 'table': {
      const table = renderTable(el, ctx);
      return table ? [table] : [];
    }
    default:
      return blocksOf(el, ctx);
  }
}

function preText(node: Node): string {
  if (node.nodeType === 3) return (node as Text).data;
  if (node.nodeType !== 1) return '';
  const el = node as Element;
  const tag = tagOf(el);
  if (tag === 'br') return '\n';
  if (SKIP.has(tag)) return '';
  return Array.from(el.childNodes).map(preText).join('');
}

function renderPre(el: Element, ctx: Ctx): string[] {
  const text = preText(el).replace(/ /g, ' ').replace(/\r\n?/g, '\n').replace(/\n$/, '');
  if (text.trim() === '') return [];
  if (ctx.cell) return [codeSpan(text)];
  const code = Array.from(el.children).find((c) => tagOf(c) === 'code');
  const sources = [el.getAttribute('class'), code?.getAttribute('class'), el.parentElement?.getAttribute('class')];
  let lang = '';
  for (const cls of sources) {
    const m = /(?:^|\s)(?:language|lang)-([\w+#.-]+)/.exec(cls ?? '') ?? /(?:^|\s)highlight-source-([\w+#.-]+)/.exec(cls ?? '');
    if (m) {
      lang = m[1];
      break;
    }
  }
  const longest = Math.max(0, ...(text.match(/`+/g) ?? []).map((r) => r.length));
  const fence = '`'.repeat(Math.max(3, longest + 1));
  return [`${fence}${lang}\n${text}\n${fence}`];
}

function findCheckbox(el: Element): Element | null {
  for (const child of Array.from(el.children)) {
    const tag = tagOf(child);
    if (tag === 'ul' || tag === 'ol') continue;
    if (tag === 'input' && child.getAttribute('type')?.toLowerCase() === 'checkbox') return child;
    const nested = findCheckbox(child);
    if (nested) return nested;
  }
  return null;
}

interface ListItem {
  marker: string;
  blocks: string[];
}

// Continuation lines indent 2 spaces under bullets and 4 under ordered markers (or the marker width if wider).
function renderList(el: Element, ctx: Ctx): string {
  const ordered = tagOf(el) === 'ol';
  const start = parseInt(el.getAttribute('start') ?? '', 10);
  let n = Number.isNaN(start) ? 1 : start;
  const items: ListItem[] = [];
  for (const child of Array.from(el.children)) {
    const tag = tagOf(child);
    if (tag === 'ul' || tag === 'ol') {
      const nested = renderList(child, ctx);
      if (!nested) continue;
      if (items.length === 0) items.push({ marker: ordered ? `${n++}. ` : '- ', blocks: [] });
      items[items.length - 1].blocks.push(nested);
    } else if (tag === 'li') {
      const checkbox = findCheckbox(child);
      const blocks = blocksOf(child, ctx);
      if (blocks.length === 0 && !checkbox) continue;
      const number = n++;
      const marker = checkbox
        ? checkbox.hasAttribute('checked') || (checkbox as HTMLInputElement).checked
          ? '- [x] '
          : '- [ ] '
        : ordered
          ? `${number}. `
          : '- ';
      items.push({ marker, blocks });
    }
  }
  const isListBlock = (b: string) => /^(?:[-+*]|\d+[.)])(?:\s|$)/.test(b);
  return items
    .map(({ marker, blocks }) => {
      const indent = ' '.repeat(ordered ? Math.max(4, marker.length) : 2);
      let body = '';
      blocks.forEach((b, i) => {
        body += i === 0 ? b : (isListBlock(b) ? '\n' : '\n\n') + b;
      });
      const lines = body.split('\n');
      return marker + lines[0] + lines.slice(1).map((l) => (l ? indent + l : l)).map((l) => '\n' + l).join('');
    })
    .join('\n');
}

function cellAlign(cell: Element | undefined): Align {
  if (!cell) return null;
  const v = (cell.getAttribute('align') ?? styleValue(cell, 'text-align') ?? '').toLowerCase();
  return v === 'left' || v === 'center' || v === 'right' ? v : null;
}

function renderTable(table: Element, ctx: Ctx): string {
  if (ctx.cell) return toLine(inlineOf(table, ctx));
  const trs: Element[] = [];
  for (const child of Array.from(table.children)) {
    const tag = tagOf(child);
    if (tag === 'tr') trs.push(child);
    else if (tag === 'thead' || tag === 'tbody' || tag === 'tfoot') {
      trs.push(...Array.from(child.children).filter((c) => tagOf(c) === 'tr'));
    }
  }
  const cellCtx = { ...ctx, cell: true };
  const grid: string[][] = [];
  const headCells: (Element | undefined)[] = [];
  trs.forEach((tr, r) => {
    const row: string[] = [];
    for (const cell of Array.from(tr.children)) {
      const tag = tagOf(cell);
      if (tag !== 'td' && tag !== 'th') continue;
      const text = blocksOf(cell, cellCtx).join('<br>').replace(/\s*\n\s*/g, '<br>').replace(/\|/g, '\\|');
      if (r === 0) headCells[row.length] = cell;
      row.push(text);
      const span = parseInt(cell.getAttribute('colspan') ?? '1', 10);
      for (let i = 1; i < Math.min(span, 100); i++) row.push('');
    }
    if (row.length > 0) grid.push(row);
  });
  if (grid.length === 0) return '';
  const cols = Math.max(...grid.map((r) => r.length));
  const [header, ...rows] = grid;
  return serializeTable(
    normalize({
      header: header.concat(Array(cols - header.length).fill('')),
      aligns: Array.from({ length: cols }, (_, i) => cellAlign(headCells[i])),
      rows,
      prefix: '',
    }),
  );
}

export function htmlToMarkdown(html: string, parser: DOMParser = new DOMParser()): string {
  const doc = parser.parseFromString(html, 'text/html');
  return blocksOf(doc.body, ROOT).join('\n\n').trim();
}
