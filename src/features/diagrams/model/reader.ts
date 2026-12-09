import { inflateRaw, InflateLimitError } from './inflate';
import { attr, parseXml, serialize, XmlError, type XmlElement, type XmlNode } from './xml';

export const DEFAULT_LIMITS = { maxText: 4 * 1024 * 1024, maxInflated: 16 * 1024 * 1024, maxCells: 20000 };

export interface DiagramReadError {
  error: 'too-large' | 'too-many-cells' | 'inflated-too-large' | 'parse';
  message: string;
}

export interface DiagramDoc {
  pages: DiagramPage[];
  ambiguous: boolean;
  root: 'mxfile' | 'mxGraphModel';
}

export interface DiagramPage {
  id: string | undefined;
  name: string;
  index: number;
  compressed: boolean;
  settings: Record<string, string>;
  cells: DiagramCell[];
  ambiguous: boolean;
  payloadStart: number;
  payloadEnd: number;
}

export interface DiagramCell {
  id: string;
  parentId: string | undefined;
  index: number;
  kind: 'vertex' | 'edge' | 'other';
  isLayer: boolean;
  labelRaw: string;
  labelText: string;
  wrapperName: string | undefined;
  attrs: Record<string, string>;
  wrapperChildrenXml: string;
  style: string;
  styleTokens: string[];
  styleMap: Record<string, string | true>;
  styleAmbiguous: boolean;
  geometry: DiagramGeometry | null;
  sourceId: string | undefined;
  targetId: string | undefined;
  visible: boolean;
  collapsed: boolean;
  connectable: boolean;
  link: string | undefined;
  /** UTF-16 offsets of the raw link value in the XML parsed for this page. */
  linkSpan: { start: number; end: number; quote: '"' | "'" } | undefined;
}

interface Point {
  x: number;
  y: number;
}

interface Bounds extends Point {
  width: number;
  height: number;
}

export interface DiagramGeometry extends Bounds {
  relative: boolean;
  offset: Point | null;
  points: Point[];
  sourcePoint: Point | null;
  targetPoint: Point | null;
  alternateBounds: Bounds | null;
}

function decodePage(payload: string, budget: number): { xml: string; byteLength: number } {
  const base64 = atob(payload);
  const compressed = new Uint8Array(base64.length);
  for (let i = 0; i < base64.length; i++) compressed[i] = base64.charCodeAt(i);
  const inflated = inflateRaw(compressed, budget);
  const encoded = new TextDecoder('utf-8', { fatal: true }).decode(inflated);
  return { xml: decodeURIComponent(encoded), byteLength: inflated.length };
}

export function decodePagePayload(payload: string, budget: number): string {
  return decodePage(payload, budget).xml;
}

function isElement(node: XmlNode): node is XmlElement {
  return 'name' in node;
}

function childElement(el: XmlElement, name: string): XmlElement | undefined {
  return el.children.find((child): child is XmlElement => isElement(child) && child.name === name);
}

function attributes(el: XmlElement): Record<string, string> {
  return Object.fromEntries(el.attrs.map(({ name, value }) => [name, value]));
}

const htmlEntities: Readonly<Record<string, string>> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0',
  copy: '©', reg: '®', trade: '™', ndash: '\u2013', mdash: '\u2014', hellip: '…',
  lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', bull: '•', middot: '·',
  times: '×', divide: '÷', deg: '°', euro: '€', pound: '£', cent: '¢', yen: '¥',
};

function htmlLabelText(html: string): string {
  return html
    .replace(/<(?:!--[\s\S]*?-->|(\/?[a-z][\w:-]*)(?=[\s/>])(?:[^<>"']|"[^"]*"|'[^']*')*>)/gi, (_match, tag: string | undefined) => {
      const name = tag?.toLowerCase();
      return name === 'br' || name === '/div' || name === '/p' ? '\n' : '';
    })
    .replace(/&(#(?:[0-9]+|x[0-9a-f]+)|[a-z]+);/gi, (match, name: string) => {
      if (name[0] !== '#') return Object.hasOwn(htmlEntities, name) ? htmlEntities[name] : match;
      const hex = name[1].toLowerCase() === 'x';
      const code = Number.parseInt(name.slice(hex ? 2 : 1), hex ? 16 : 10);
      return code === 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)
        ? '\ufffd'
        : String.fromCodePoint(code);
    })
    .replace(/[^\S\n]*\n(?:[^\S\n]*\n)*[^\S\n]*/g, '\n')
    .trim();
}

function readStyle(style: string): Pick<DiagramCell, 'styleTokens' | 'styleMap' | 'styleAmbiguous'> {
  const styleTokens = style === '' ? [] : style.split(';');
  while (styleTokens.length > 1 && styleTokens[styleTokens.length - 1] === '') styleTokens.pop();
  const styleMap: Record<string, string | true> = Object.create(null);
  let styleAmbiguous = false;
  for (const token of styleTokens) {
    if (token === '') continue;
    const equals = token.indexOf('=');
    const key = equals === -1 ? token : token.slice(0, equals);
    if (Object.hasOwn(styleMap, key)) styleAmbiguous = true;
    styleMap[key] = equals === -1 ? true : token.slice(equals + 1);
  }
  return { styleTokens, styleMap, styleAmbiguous };
}

function numberAttr(el: XmlElement, name: string): number {
  const value = Number(attr(el, name));
  return Number.isFinite(value) ? value : 0;
}

function point(el: XmlElement): Point {
  return { x: numberAttr(el, 'x'), y: numberAttr(el, 'y') };
}

function bounds(el: XmlElement): Bounds {
  return { ...point(el), width: numberAttr(el, 'width'), height: numberAttr(el, 'height') };
}

function readGeometry(cell: XmlElement): DiagramGeometry | null {
  const el = childElement(cell, 'mxGeometry');
  if (!el) return null;
  const geometry: DiagramGeometry = {
    ...bounds(el), relative: attr(el, 'relative') === '1',
    offset: null, points: [], sourcePoint: null, targetPoint: null, alternateBounds: null,
  };

  for (const child of el.children) {
    if (!isElement(child)) continue;
    const role = attr(child, 'as');
    if (child.name === 'mxPoint' && (role === 'offset' || role === 'sourcePoint' || role === 'targetPoint')) {
      geometry[role] = point(child);
    } else if (child.name === 'Array' && role === 'points') {
      for (const entry of child.children) {
        if (isElement(entry) && entry.name === 'mxPoint') geometry.points.push(point(entry));
      }
    } else if (child.name === 'mxRectangle' && role === 'alternateBounds') {
      geometry.alternateBounds = bounds(child);
    }
  }
  return geometry;
}

function readCell(el: XmlElement, wrapper: XmlElement | undefined, siblingCounts: Map<string | undefined, number>): DiagramCell {
  const id = attr(wrapper ?? el, 'id');
  if (!id) throw new XmlError('Missing cell id', (wrapper ?? el).start);
  const parentId = attr(el, 'parent');
  const index = siblingCounts.get(parentId) ?? 0;
  siblingCounts.set(parentId, index + 1);

  const labelRaw = (wrapper ? attr(wrapper, 'label') : attr(el, 'value')) ?? '';
  const style = attr(el, 'style') ?? '';
  const { styleTokens, styleMap, styleAmbiguous } = readStyle(style);
  const link = wrapper?.attrs.find((attribute) => attribute.name === 'link');

  return {
    id, parentId, index,
    kind: attr(el, 'vertex') === '1' ? 'vertex' : attr(el, 'edge') === '1' ? 'edge' : 'other',
    isLayer: false,
    labelRaw, labelText: styleMap.html === '1' ? htmlLabelText(labelRaw) : labelRaw,
    wrapperName: wrapper?.name,
    attrs: wrapper ? attributes(wrapper) : {},
    // Indentation between child elements is formatting: the engine drops it in compressed pages.
    wrapperChildrenXml: wrapper?.children.filter((node) => node !== el && !('text' in node && !node.text.trim())).map(serialize).join('') ?? '',
    style, styleTokens, styleMap, styleAmbiguous,
    geometry: readGeometry(el),
    sourceId: attr(el, 'source'), targetId: attr(el, 'target'),
    visible: attr(el, 'visible') !== '0', collapsed: attr(el, 'collapsed') === '1',
    connectable: attr(el, 'connectable') !== '0',
    link: link?.value,
    linkSpan: link && { start: link.valueStart, end: link.valueEnd, quote: link.quote },
  };
}

class CellLimitError extends Error {}

function readModel(model: XmlElement, cellBudget: number): Pick<DiagramPage, 'settings' | 'cells' | 'ambiguous'> {
  if (model.name !== 'mxGraphModel') throw new XmlError('Expected mxGraphModel', model.start);
  const root = childElement(model, 'root');
  if (!root) throw new XmlError('Missing graph root', model.start);
  const cells: DiagramCell[] = [];
  const siblingCounts = new Map<string | undefined, number>();
  const ids = new Set<string>();
  let ambiguous = false;
  let rootId: string | undefined;

  for (const node of root.children) {
    if (!isElement(node)) continue;
    const wrapper = node.name === 'mxCell' ? undefined : node;
    const el = wrapper ? childElement(wrapper, 'mxCell') : node;
    if (!el) continue;
    if (cells.length >= cellBudget) throw new CellLimitError('Diagram exceeds the cell limit');
    const cell = readCell(el, wrapper, siblingCounts);
    if (cell.parentId === undefined) rootId ??= cell.id;
    if (ids.has(cell.id)) ambiguous = true;
    ids.add(cell.id);
    cells.push(cell);
  }

  if (rootId !== undefined) {
    for (const cell of cells) {
      if (cell.parentId !== rootId) continue;
      cell.isLayer = true;
      cell.kind = 'other';
    }
  }
  return { settings: attributes(model), cells, ambiguous };
}

function readPage(diagram: XmlElement, budget: number): { model: XmlElement; compressed: boolean; byteLength: number } {
  let inline: XmlElement | undefined;
  const text: string[] = [];
  for (const child of diagram.children) {
    if (!isElement(child)) {
      text.push(child.text);
      continue;
    }
    if (inline || child.name !== 'mxGraphModel') throw new XmlError('Unexpected diagram payload element', child.start);
    inline = child;
  }
  const payload = text.join('');
  if (inline) {
    if (/[^ \t\r\n]/.test(payload)) throw new XmlError('Unexpected text around inline diagram', diagram.innerStart);
    return { model: inline, compressed: false, byteLength: 0 };
  }
  const { xml, byteLength } = decodePage(payload, budget);
  return { model: parseXml(xml), compressed: true, byteLength };
}

export function readDiagram(text: string, limits: Partial<typeof DEFAULT_LIMITS> = DEFAULT_LIMITS): DiagramDoc | DiagramReadError {
  try {
    const { maxText = DEFAULT_LIMITS.maxText, maxCells = DEFAULT_LIMITS.maxCells, maxInflated = DEFAULT_LIMITS.maxInflated } = limits;
    if (text.length > maxText) return { error: 'too-large', message: `Diagram exceeds ${maxText} characters` };

    const root = parseXml(text);
    if (root.name === 'mxGraphModel') {
      const page: DiagramPage = {
        id: undefined, name: 'Page-1', index: 0, compressed: false,
        ...readModel(root, maxCells), payloadStart: root.start, payloadEnd: root.end,
      };
      return { root: root.name, pages: [page], ambiguous: page.ambiguous };
    }
    if (root.name !== 'mxfile') throw new XmlError('Expected mxfile or mxGraphModel', root.start);

    const pages: DiagramPage[] = [];
    const ids = new Set<string>();
    let ambiguous = false;
    let ambiguousPageIds = false;
    let inflatedBudget = maxInflated;
    let cellBudget = maxCells;
    for (const diagram of root.children) {
      if (!isElement(diagram) || diagram.name !== 'diagram') continue;
      const index = pages.length;
      const id = attr(diagram, 'id');
      if (!id || ids.has(id)) ambiguousPageIds = true;
      if (id) ids.add(id);

      const { model, compressed, byteLength } = readPage(diagram, inflatedBudget);
      inflatedBudget -= byteLength;
      const graph = readModel(model, cellBudget);
      cellBudget -= graph.cells.length;
      ambiguous ||= graph.ambiguous;
      pages.push({
        id, name: attr(diagram, 'name') ?? `Page-${index + 1}`, index, compressed,
        ...graph, payloadStart: diagram.innerStart, payloadEnd: diagram.innerEnd,
      });
    }
    return { root: root.name, pages, ambiguous: ambiguous || (pages.length > 1 && ambiguousPageIds) };
  } catch (err) {
    const error = err instanceof InflateLimitError ? 'inflated-too-large' : err instanceof CellLimitError ? 'too-many-cells' : 'parse';
    return { error, message: err instanceof Error ? err.message : String(err) };
  }
}
