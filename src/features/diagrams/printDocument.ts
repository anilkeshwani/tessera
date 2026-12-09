import type { PrintPage } from './protocolAreas';

type Paper = { width: number; height: number };
type PrintLayout = { paper: Paper; landscape: boolean; fit: boolean; margins: number };

const CSP = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; font-src data:">`;
const HEAD = `<!doctype html><html lang="en"><head><meta charset="utf-8">${CSP}`;
const END = '</body></html>';
const EXPORT_HEAD = `${HEAD}<title>Diagram</title></head><body>`;

export const exportSvgElements = new Set((
  'svg g defs desc title symbol use image switch path rect circle ellipse line polyline polygon text tspan textpath ' +
  'lineargradient radialgradient stop pattern marker clippath mask filter feblend fecolormatrix fecomponenttransfer ' +
  'fefunca fefuncb fefuncg fefuncr fecomposite feconvolvematrix fediffuselighting fedisplacementmap fedistantlight ' +
  'fedropshadow feflood fegaussianblur feimage femerge femergenode femorphology feoffset fepointlight ' +
  'fespecularlighting fespotlight fetile feturbulence foreignobject ' +
  'a div span p br b strong i em u s strike font small big sub sup pre code blockquote ol ul li table caption ' +
  'colgroup col thead tbody tfoot tr th td hr img h1 h2 h3 h4 h5 h6'
).split(' '));

export function escapeExportHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

export function exportWebLink(href: string): boolean {
  try {
    return ['http:', 'https:', 'mailto:'].includes(new URL(href).protocol);
  } catch {
    return false;
  }
}

export function exportSvgAttributeAllowed(tag: string, name: string, value: string): boolean {
  if (name === 'xmlns' || name === 'xmlns:xlink') {
    return value === (name === 'xmlns:xlink' ? 'http://www.w3.org/1999/xlink' : tag === 'svg' ?
      'http://www.w3.org/2000/svg' : 'http://www.w3.org/1999/xhtml');
  }
  if (name.startsWith('on') || /javascript\s*:/i.test(value.replace(/[\t\r\n]/g, ''))) return false;
  if (name === 'href' || name === 'xlink:href' || name === 'src') {
    if (tag === 'a') return name !== 'src' && exportWebLink(value);
    if (tag === 'use') return name !== 'src' && /^#[\w.-]+$/.test(value);
    return ['image', 'img', 'feimage'].includes(tag)
      && /^data:image\/(?:png|jpe?g|gif|webp|bmp|svg\+xml)[;,]/i.test(value);
  }
  if (name === 'requiredfeatures' || name === 'requiredextensions') {
    return value === 'http://www.w3.org/TR/SVG11/feature#Extensibility';
  }
  if (name.includes(':') && name !== 'xml:space' && name !== 'xml:lang') return false;
  if (/^(?:srcset|srcdoc|attributionsrc|action|formaction|background|poster|data|ping|cite|longdesc|target|download)$/.test(name)) return false;
  const paint = value.replace(/url\(\s*(['"]?)#[\w.-]+\1\s*\)/gi, '');
  if (/url\s*\(|(?:https?:)?\/\/|(?:image(?:-set)?|expression|src)\s*\(/i.test(paint)) return false;
  return !/\\|\/\*/.test(paint) && (name !== 'style' || !/[@<>]/.test(paint));
}

function decodeAttribute(value: string): string {
  return value.replace(/&(#x[\da-f]+|#\d+|amp|quot|apos|lt|gt);/gi, (_, entity: string) => {
    if (entity[0] !== '#') return ({ amp: '&', quot: '"', apos: "'", lt: '<', gt: '>' })[entity] ?? '&';
    const code = /^#x/i.test(entity) ? Number.parseInt(entity.slice(2), 16) : Number(entity.slice(1));
    return code <= 0x10ffff ? String.fromCodePoint(code) : '\uFFFD';
  });
}

/** `<use>` may add this many rendered elements beyond the markup's own before a page is refused. */
export const MAX_USE_EXPANSION = 50_000;
const VOID_TAGS = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr']);

/**
 * How many elements a browser draws for this markup once every `<use>` is expanded: references
 * times fan-out, so nested reuse that doubles at each level counts in full. A reference cycle is
 * Infinity. The scan is tolerant of HTML around the SVG, so the print window can run it too.
 */
export function svgUseExpansion(markup: string): number {
  const children: number[][] = [[]];
  const target: (string | null)[] = [null];
  const ids = new Map<string, number>();
  const open: { tag: string; index: number }[] = [{ tag: '', index: 0 }];
  for (const [, closing, rawTag, attrs] of markup.matchAll(/<(\/?)([A-Za-z][\w:.-]*)((?:[^>"']|"[^"]*"|'[^']*')*)>/g)) {
    const tag = rawTag.toLowerCase();
    if (closing) {
      const at = open.findLastIndex((entry) => entry.tag === tag);
      if (at > 0) open.length = at;
      continue;
    }
    const index = children.length;
    children.push([]);
    children[open[open.length - 1].index].push(index);
    let href: string | null = null;
    for (const [, name, double, single] of attrs.matchAll(/([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
      const value = double ?? single;
      if (name === 'id' && !ids.has(value)) ids.set(value, index);
      if ((name === 'href' || name === 'xlink:href') && value.startsWith('#')) href = value.slice(1);
    }
    target.push(tag.replace(/^.*:/, '') === 'use' ? href : null);
    if (!attrs.trimEnd().endsWith('/') && !VOID_TAGS.has(tag)) open.push({ tag, index });
  }
  const cost = new Map<number, number>();
  const busy = new Set<number>();
  const LIMIT = 1e9;
  const visit = (index: number, depth: number): number => {
    const known = cost.get(index);
    if (known !== undefined) return known;
    if (busy.has(index) || depth > 10_000) return Infinity;
    busy.add(index);
    const ref = target[index];
    const to = ref === null ? undefined : ids.get(ref);
    let total = 1;
    for (const next of to === undefined ? children[index] : [...children[index], to]) {
      total += visit(next, depth + 1);
      if (!Number.isFinite(total)) return Infinity;
      total = Math.min(LIMIT, total);
    }
    busy.delete(index);
    cost.set(index, total);
    return total;
  };
  const total = visit(0, 0);
  return Number.isFinite(total) ? total - 1 : Infinity;
}

/** True when `<use>` makes the markup draw more than MAX_USE_EXPANSION elements beyond its own. */
export function useExpansionTooLarge(markup: string): boolean {
  const own = markup.match(/<[A-Za-z]/g)?.length ?? 0;
  return svgUseExpansion(markup) - own > MAX_USE_EXPANSION;
}

const CSS_DATA_URL = /url\(\s*(['"]?)data:(?:image\/(?:png|jpe?g|gif|webp|bmp)|font\/[\w.+-]+|application\/(?:x-)?font-[\w.+-]+)[;,][^'"()\s]*\1\s*\)/gi;

/** A `<style>` element in a file export: plain rules, `@font-face` and `@media`, data URL fonts and images. */
function cssAllowed(css: string): boolean {
  const rest = css.replace(CSS_DATA_URL, '');
  if (/[\\<]|\/\*|\/\/|url\s*\(|(?:image(?:-set)?|expression|src|element|cross-fade|paint)\s*\(|javascript\s*:/i.test(rest)) return false;
  for (const [rule] of rest.matchAll(/@[\w-]+/g)) if (!/^@(?:font-face|media|supports)$/i.test(rule)) return false;
  return true;
}

function fileAttributeAllowed(tag: string, name: string, value: string, root: boolean): boolean {
  if (name === 'content') return root;
  if (name === 'target') return tag === 'a' && /^_(?:blank|self|parent|top)$/.test(value);
  // Shape links to notes ([[Note]], vault paths) stay in the file as relative links, which load nothing.
  if (tag === 'a' && (name === 'href' || name === 'xlink:href') && !/^\s*(?:[a-z][\w+.-]*:|\/\/|\\)/i.test(value) && !/[\\\0-\x1f]/.test(value)) return true;
  return exportSvgAttributeAllowed(tag, name, value);
}

/**
 * Checks one SVG document against the element and attribute allowlist with a strict XML scan. A
 * file export (`file`) may also carry the engine's prolog, the editable copy in the root's
 * `content`, link targets and `<style>` with plain CSS.
 */
function scanSvg(value: unknown, file: boolean, invalid: () => Error): string {
  if (typeof value !== 'string') throw invalid();
  let svg = value.trim().replace(/^<\?xml\s+[^<>?]+\?>\s*/i, '');
  if (file) svg = svg.replace(/^<!DOCTYPE\s+svg\s+PUBLIC\s+"[^"<>[\]]*"\s+"[^"<>[\]]*"\s*>\s*/, '');
  if (!/^<svg(?=[\s/>])/.test(svg)) throw invalid();
  if (!file && /javascript\s*:/i.test(svg)) throw invalid();

  // Accept the XML form produced by the frame before placing it in an HTML document.
  const tags = /<\/?([a-z][\w-]*)(?:\s+[\w:.-]+\s*=\s*(?:"[^"<]*"|'[^'<]*'))*\s*\/?>/gi;
  const attrs = /\s+([\w:.-]+)\s*=\s*(?:"([^"<]*)"|'([^'<]*)')/g;
  const stack: string[] = [];
  let end = 0;
  for (let match = tags.exec(svg); match; match = tags.exec(svg)) {
    const [token, tag] = match;
    const name = tag.toLowerCase();
    const gap = svg.slice(end, match.index);
    if (gap.includes('<') || (!stack.length && (gap.trim() || end))) throw invalid();
    end = match.index + token.length;
    if (!exportSvgElements.has(name) && !(file && name === 'style')) throw invalid();
    if (token.startsWith('</')) {
      if (stack.pop() !== tag || !/^<\/[\w-]+\s*>$/.test(token)) throw invalid();
      continue;
    }
    const seen = new Set<string>();
    for (const [, attr, double, single] of token.matchAll(attrs)) {
      const raw = double ?? single;
      const key = attr.toLowerCase();
      if (seen.has(key)) throw invalid();
      seen.add(key);
      if (/&(?!(?:#x[\da-f]+|#\d+|amp|quot|apos|lt|gt);)/i.test(raw)) throw invalid();
      const decoded = decodeAttribute(raw);
      const allowed = file ? fileAttributeAllowed(name, key, decoded, end === token.length) : exportSvgAttributeAllowed(name, key, decoded);
      if (!allowed) throw invalid();
    }
    if (token.endsWith('/>')) continue;
    if (name === 'style') {
      const close = svg.indexOf('</style>', end);
      if (close < 0) throw invalid();
      const css = svg.slice(end, close).replace(/^\s*<!\[CDATA\[([\s\S]*)\]\]>\s*$/, '$1');
      if (!cssAllowed(decodeAttribute(css))) throw invalid();
      end = close + '</style>'.length;
      tags.lastIndex = end;
      continue;
    }
    stack.push(tag);
  }
  if (!end || stack.length || svg.slice(end).trim()) throw invalid();
  if (useExpansionTooLarge(svg)) throw invalid();
  return svg;
}

export function checkedExportSvg(value: unknown, name: string): string {
  return scanSvg(value, false, () => new Error(`Page "${name}" contains unsafe or invalid SVG.`));
}

export function buildExportHtml(pages: Pick<PrintPage, 'name' | 'svg'>[]): string {
  const sections = pages.map(({ name, svg }) => `<section><h2>${escapeExportHtml(name)}</h2>${svg}</section>`);
  return EXPORT_HEAD + sections.join('') + END;
}

export function checkedExportHtml(html: unknown): string {
  if (typeof html !== 'string' || !html.startsWith(EXPORT_HEAD) || !html.endsWith(END)) {
    throw new Error('The HTML export is invalid.');
  }
  const body = html.slice(EXPORT_HEAD.length, -END.length);
  if (!body) throw new Error('The HTML export contains no pages.');
  let end = 0;
  for (const section of body.matchAll(/<section><h2>([^<>]*)<\/h2>([\s\S]*?)<\/section>/g)) {
    if (section.index !== end) break;
    checkedExportSvg(section[2], decodeAttribute(section[1]));
    end += section[0].length;
  }
  if (end !== body.length) throw new Error('The HTML export is invalid.');
  return html;
}

function dimension(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 && value <= 10_000_000;
}

function orientedPaper(paper: Paper, landscape: boolean): Paper {
  if (!dimension(paper?.width) || !dimension(paper?.height) || typeof landscape !== 'boolean') {
    throw new Error('The paper size is invalid.');
  }
  const short = Math.min(paper.width, paper.height);
  const long = Math.max(paper.width, paper.height);
  return landscape ? { width: long, height: short } : { width: short, height: long };
}

export function paperInches(paper: Paper, landscape: boolean): Paper {
  const { width, height } = orientedPaper(paper, landscape);
  return { width: width / 96, height: height / 96 };
}

export function preparePrint(pages: PrintPage[], opts: PrintLayout) {
  if (!opts || typeof opts !== 'object') throw new Error('The print layout is invalid.');
  const paper = orientedPaper(opts.paper, opts.landscape);
  const { fit, margins } = opts;
  const area = { width: paper.width - 2 * margins, height: paper.height - 2 * margins };
  if (typeof fit !== 'boolean' || typeof margins !== 'number' || !Number.isFinite(margins) ||
      margins < 0 || !dimension(area.width) || !dimension(area.height)) {
    throw new Error('The print layout is invalid.');
  }
  if (!Array.isArray(pages) || !pages.length) throw new Error('There are no pages to print.');
  const sheets = Array.from(pages, (page, index) => {
    const name = typeof page?.name === 'string' ? page.name : `Page ${index + 1}`;
    if (typeof page?.name !== 'string' || !dimension(page.width) || !dimension(page.height)) {
      throw new Error(`Page "${name}" has invalid dimensions or name.`);
    }
    const svg = checkedExportSvg(page.svg, name);
    const scale = fit ? Math.min(area.width / page.width, area.height / page.height) : 1;
    const width = page.width * scale;
    const height = page.height * scale;
    if (!dimension(width) || !dimension(height)) throw new Error(`Page "${name}" has invalid scaled dimensions.`);
    return { name, svg, width, height };
  });
  return { paper, area, margins, sheets };
}

export function buildPrintHtml(pages: PrintPage[], opts: PrintLayout): string {
  const { paper, area, margins, sheets } = preparePrint(pages, opts);
  const style = `@page { size: ${paper.width}px ${paper.height}px; margin: 0 }
body { margin: 0 }
.sheet { box-sizing: border-box; width: ${paper.width}px; height: ${paper.height}px; padding: ${margins}px; break-after: page; print-color-adjust: exact }
.sheet:last-child { break-after: auto }
.print-area { display: grid; grid-template: minmax(0, 1fr) / minmax(0, 1fr); place-items: safe center; overflow: hidden; width: ${area.width}px; height: ${area.height}px }
.art > svg { display: block; width: 100%; height: 100% }`;
  const body = sheets.map(({ name, svg, width, height }) => (
    `<section class="sheet" aria-label="${escapeExportHtml(name)}"><div class="print-area">` +
    `<div class="art" style="width:${width}px;height:${height}px">${svg}</div></div></section>`
  )).join('');
  return `${HEAD}<title>Diagram print</title><style>${style}</style></head><body>${body}${END}`;
}

/**
 * Checks an SVG file export from the frame before it is written. The file keeps the engine's own
 * markup (HTML labels in foreignObject, styles), so it gets the same strict scan as print pages
 * with the additions a file needs; nothing in it may run or load.
 */
export function checkedSvgFile(value: unknown): string {
  scanSvg(value, true, () => new Error('The export contains unsafe or invalid SVG.'));
  return value as string;
}
