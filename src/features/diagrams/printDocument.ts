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

export function checkedExportSvg(value: unknown, name: string): string {
  const invalid = () => new Error(`Page "${name}" contains unsafe or invalid SVG.`);
  if (typeof value !== 'string') throw invalid();
  const svg = value.trim().replace(/^<\?xml\s+[^<>?]+\?>\s*/i, '');
  if (!/^<svg(?=[\s/>])/.test(svg) || /javascript\s*:/i.test(svg)) throw invalid();

  // Accept the XML form produced by the frame before placing it in an HTML document.
  const tags = /<\/?([a-z][\w-]*)(?:\s+[\w:.-]+\s*=\s*(?:"[^"<]*"|'[^'<]*'))*\s*\/?>/gi;
  const attrs = /\s+([\w:.-]+)\s*=\s*(?:"([^"<]*)"|'([^'<]*)')/g;
  const stack: string[] = [];
  let end = 0;
  for (const match of svg.matchAll(tags)) {
    const [token, tag] = match;
    const gap = svg.slice(end, match.index);
    if (gap.includes('<') || (!stack.length && (gap.trim() || end))) throw invalid();
    end = match.index + token.length;
    if (!exportSvgElements.has(tag.toLowerCase())) throw invalid();
    if (token.startsWith('</')) {
      if (stack.pop() !== tag || !/^<\/[\w-]+\s*>$/.test(token)) throw invalid();
    } else {
      for (const [, attr, double, single] of token.matchAll(attrs)) {
        const raw = double ?? single;
        if (/&(?!(?:#x[\da-f]+|#\d+|amp|quot|apos|lt|gt);)/i.test(raw) ||
            !exportSvgAttributeAllowed(tag.toLowerCase(), attr.toLowerCase(), decodeAttribute(raw))) throw invalid();
      }
      if (!token.endsWith('/>')) stack.push(tag);
    }
  }
  if (!end || stack.length || svg.slice(end).trim()) throw invalid();
  return svg;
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
 * markup (HTML labels in foreignObject, styles), so this rejects what could run or load: script and
 * embedding elements, event handlers, `javascript:`, CSS imports and remote URLs anywhere except as
 * the target of a link. The editable copy in `content` is attribute text and is checked for markup.
 */
export function checkedSvgFile(value: unknown): string {
  const invalid = () => new Error('The export contains unsafe or invalid SVG.');
  if (typeof value !== 'string' || !/^(?:<\?xml[^>]*>\s*)?<svg[\s>]/.test(value)) throw invalid();
  const content = /\scontent="([^"]*)"/.exec(value)?.[1] ?? '';
  if (/[<>]/.test(content)) throw invalid();
  const svg = value.replace(/\scontent="[^"]*"/, '');
  if (/<\s*(?:script|iframe|object|embed|audio|video|meta|link|base|form|animate|set)\b/i.test(svg)) throw invalid();
  if (/\son[a-z]+\s*=/i.test(svg) || /javascript\s*:/i.test(svg) || /@import/i.test(svg)) throw invalid();
  if (/url\(\s*['"]?(?!data:|#)/i.test(svg)) throw invalid();
  if (/\ssrc\s*=\s*["']?(?!data:image\/|#)/i.test(svg)) throw invalid();
  for (const m of svg.matchAll(/<([\w:-]+)\b[^>]*?\s(?:xlink:)?href\s*=\s*"([^"]*)"/gi)) {
    const [, tag, url] = m;
    if (url.startsWith('#') || /^data:image\//i.test(url)) continue;
    if (tag.toLowerCase() === 'a' && /^(?:https?:|mailto:)/i.test(url)) continue;
    throw invalid();
  }
  return value;
}
