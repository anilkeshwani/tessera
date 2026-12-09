import { MAX_LIBRARY_BYTES, MAX_LIBRARY_ENTRIES, parseLibraryFile, serializeLibraryFile } from '../libraries';
import { decodePagePayload } from '../model/reader';
import type { LibraryEntry } from '../protocol';
import type { LibrariesApi } from '../protocolAreas';
import { ctx } from './ctx';
import { safeLink, sanitizeLabelHtml } from './sanitize';

const MAX_CELLS = 20_000;
const MAX_COORD = 1_000_000;
const NUMERIC_GEOMETRY = ['x', 'y', 'width', 'height'];
const REFERENCES = ['parent', 'source', 'target'];
const imageData = /^data:image\/(png|jpe?g|gif|webp|bmp|svg\+xml)(?:;base64)?,([A-Za-z0-9+/]+={0,2})$/i;
const unsafeCss = /url\s*\(|expression\s*\(|@import|javascript:|vbscript:|[<>\\\u0000-\u001f]/i;
const plainTitle = (text: string) => text.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 250);
const dimension = (value: unknown) => typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= MAX_COORD;
const reservedId = (id: string) => id in Object.prototype;

function parseXml(text: string): Element {
  if (/<!DOCTYPE|<!ENTITY/i.test(text)) throw new Error('XML declarations for entities are unsupported.');
  const doc = new DOMParser().parseFromString(text, 'application/xml');
  if (doc.getElementsByTagName('parsererror').length) throw new Error('Invalid diagram XML.');
  return doc.documentElement;
}

function decodeXml(text: string, budget: number): string {
  if (text.length > budget) throw new Error('The diagram is too large.');
  return text.startsWith('<') ? text : decodePagePayload(text, budget);
}

function localImage(data: string): string | null {
  const match = imageData.exec(data);
  if (!match || match[2].length % 4 === 1) return null;
  if (match[1].toLowerCase() === 'svg+xml') {
    try {
      const xml = new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(atob(match[2]), (c) => c.charCodeAt(0)));
      if (/<\?(?!xml\s)/i.test(xml)) return null;
      const svg = parseXml(xml);
      if (svg.localName !== 'svg' || ![svg, ...Array.from(svg.querySelectorAll('*'))].every((node) => {
        if (/^(?:script|style|foreignobject|animate\w*|set|discard|iframe|object|embed|link)$/i.test(node.localName)) return false;
        return Array.from(node.attributes).every(({ localName, value }) => {
          if (/^on/i.test(localName) || /^(?:base|src)$/i.test(localName)) return false;
          if (/^href$/i.test(localName)) return /^#[\w:.-]+$/.test(value);
          return !unsafeCss.test(value) || /^url\(#[\w:.-]+\)$/.test(value);
        });
      })) return null;
    } catch {
      return null;
    }
  }
  // The stock cell-style syntax uses a semicolon as a separator.
  return `data:image/${match[1]},${match[2]}`;
}

function safeStyle(style: string): string {
  return style.split(';').filter((part) => {
    const equal = part.indexOf('=');
    if (equal < 0) return /^[\w.-]*$/.test(part) && !reservedId(part);
    const key = part.slice(0, equal);
    const value = part.slice(equal + 1);
    if (!/^[\w.-]+$/.test(key) || reservedId(key) || unsafeCss.test(value)) return false;
    if (/image$/i.test(key)) return value === 'none' || !!localImage(value);
    if (key === 'shape' && value.startsWith('stencil(')) {
      if (!value.endsWith(')')) return false;
      try {
        const stencil = decodePagePayload(value.slice(8, -1), 256 * 1024);
        const shape = parseXml(stencil);
        return shape.localName === 'shape' && !shape.textContent?.trim() &&
          !/<(?:image|include-shape|script|eval)\b|\b(?:src|href)\s*=|(?:https?:)?\/\//i.test(stencil);
      } catch {
        return false;
      }
    }
    return !/^(?:https?:|data:|blob:|file:|\/\/)/i.test(value.trim());
  }).join(';');
}

function cleanGeometry(cell: Element): void {
  const children = Array.from(cell.children);
  if (children.length > 1 || (children[0] && children[0].nodeName !== 'mxGeometry')) throw new Error('Invalid cell geometry.');
  const validate = (node: Element, depth: number): void => {
    const name = node.nodeName;
    const as = node.getAttribute('as') ?? '';
    if (depth > 2 ||
        (name === 'mxGeometry' ? as !== 'geometry' :
          name === 'Array' ? as !== 'points' :
          name === 'mxRectangle' ? as !== 'alternateBounds' :
          name === 'mxPoint' ? !['', 'sourcePoint', 'targetPoint', 'offset'].includes(as) : true)) {
      throw new Error('Invalid cell geometry.');
    }
    for (const attr of Array.from(node.attributes)) {
      if (NUMERIC_GEOMETRY.includes(attr.name) && (!Number.isFinite(Number(attr.value)) || Math.abs(Number(attr.value)) > MAX_COORD)) {
        throw new Error('Invalid cell coordinates.');
      }
      if (![...NUMERIC_GEOMETRY, 'as', 'relative'].includes(attr.name)) node.removeAttributeNode(attr);
    }
    for (const child of Array.from(node.children)) validate(child, depth + 1);
  };
  if (children[0]) validate(children[0], 0);
}

function safeModel(model: Element): Element {
  const root = model.firstElementChild;
  if (model.nodeName !== 'mxGraphModel' || root?.nodeName !== 'root' || model.children.length !== 1 ||
      root.children.length < 2 || root.children.length > MAX_CELLS) {
    throw new Error('Expected a draw.io graph model.');
  }

  const parents = new Map<string, string | null>();
  const cells: Element[] = [];
  for (const entry of Array.from(root.children)) {
    const wrapped = entry.nodeName !== 'mxCell';
    const cell = wrapped ? Array.from(entry.children).find((child) => child.nodeName === 'mxCell') : entry;
    const id = entry.getAttribute('id');
    if (!cell || !id || reservedId(id) || parents.has(id)) throw new Error('Invalid cell ID.');
    parents.set(id, cell.getAttribute('parent'));
    cells.push(cell);
    cleanGeometry(cell);
    for (const attr of Array.from(cell.attributes)) {
      if (!['id', 'value', 'style', 'vertex', 'edge', 'connectable', 'visible', 'collapsed', ...REFERENCES].includes(attr.name)) {
        cell.removeAttributeNode(attr);
      }
    }
    if (wrapped) {
      const wrapper = model.ownerDocument.createElement('object');
      for (const { name, value } of Array.from(entry.attributes)) {
        if (name.startsWith('xmlns') || /^on/i.test(name) || name.includes(':') || reservedId(name) || name === 'as') continue;
        const clean = name === 'label' || name === 'tooltip' ? sanitizeLabelHtml(value) : name === 'link' ? safeLink(value) : value;
        if (clean !== null) wrapper.setAttribute(name, clean);
      }
      cell.removeAttribute('id');
      wrapper.appendChild(cell);
      entry.replaceWith(wrapper);
    }
    const style = cell.getAttribute('style');
    if (style !== null) cell.setAttribute('style', safeStyle(style));
    const label = cell.getAttribute('value');
    if (label !== null) cell.setAttribute('value', sanitizeLabelHtml(label));
  }

  // The codec expects an acyclic tree and resolves cell references by ID.
  let roots = 0;
  const depths = new Map<string, number>();
  for (const [id, parent] of parents) {
    if (parent === null) roots++;
    if (depths.has(id)) continue;
    const chain = new Set<string>();
    let current: string | null = id;
    while (current !== null && !depths.has(current)) {
      if (chain.has(current) || !parents.has(current) || chain.size >= 100) throw new Error('Invalid cell hierarchy.');
      chain.add(current);
      current = parents.get(current)!;
    }
    let depth = current === null ? 0 : depths.get(current)!;
    if (depth + chain.size > 100) throw new Error('Invalid cell hierarchy.');
    for (const ancestor of [...chain].reverse()) depths.set(ancestor, ++depth);
  }
  if (roots !== 1 || cells.some((cell) => REFERENCES.some((attr) => {
    const id = cell.getAttribute(attr);
    return id !== null && !parents.has(id);
  }))) throw new Error('Invalid cell references.');

  for (const attr of Array.from(model.attributes)) model.removeAttributeNode(attr);
  for (const attr of Array.from(root.attributes)) root.removeAttributeNode(attr);
  return model;
}

function entryId(xml: string, index: number): string {
  let hash = 2166136261;
  for (let i = 0; i < xml.length; i++) hash = Math.imul(hash ^ xml.charCodeAt(i), 16777619);
  return `custom:${(hash >>> 0).toString(36)}:${index}`;
}

function entryFromCells(cells: any[], title: string, index: number): LibraryEntry | null {
  return entryFromModel(ctx.graph.encodeCells(cells), title, index);
}

function entryFromModel(node: Element, title: string, index: number, width?: unknown, height?: unknown): LibraryEntry | null {
  const { graph } = ctx;
  const { mxCodec, mxGraphModel, mxUtils } = window as any;
  const modelNode = safeModel(node);
  const model = new mxGraphModel();
  new mxCodec(modelNode.ownerDocument).decode(modelNode, model);
  const parent = model.getChildAt(model.getRoot(), 0);
  const cells = model.getChildCells(parent);
  if (!cells.length) return null;
  const bounds = !dimension(width) || !dimension(height) ? graph.getBoundingBoxFromGeometry(cells, true) : null;
  const w = dimension(width) ? width : bounds?.width;
  const h = dimension(height) ? height : bounds?.height;
  const xml: string = mxUtils.getXml(modelNode);
  return {
    id: entryId(xml, index), title, tags: '', xml,
    width: dimension(w) ? w : 0, height: dimension(h) ? h : 0,
    edge: cells.length === 1 && model.isEdge(cells[0]),
  };
}

export const librariesApi: LibrariesApi = {
  entriesFromSelection(grouped) {
    if (typeof grouped !== 'boolean') throw new Error('Choose whether to group the selection.');
    const { graph } = ctx;
    const selected = graph.model.getTopmostCells(graph.getSelectionCells()).slice(0, MAX_LIBRARY_ENTRIES);
    if (!selected.length) return [];
    const groups: any[][] = grouped ? [selected] : selected.map((cell: any) => [cell]);
    return groups.flatMap((cells, index) => {
      const title = cells.length === 1 ? plainTitle(String(graph.convertValueToString(cells[0]) ?? '')) : 'Selection';
      try {
        const entry = entryFromCells(cells, title || 'Shape', index);
        return entry ? [entry] : [];
      } catch {
        return [];
      }
    });
  },

  parseLibrary(text) {
    const entries = parseLibraryFile(text);
    let remaining = MAX_LIBRARY_BYTES;
    return entries.flatMap((value, index) => {
      if (!value || typeof value !== 'object' || remaining <= 0) return [];
      const { xml, data, title, w, h, aspect } = value as Record<string, unknown>;
      const name = typeof title === 'string' ? title.trim().slice(0, 250) : '';
      try {
        if (typeof data === 'string') {
          const image = localImage(data);
          if (!image || !dimension(w) || !dimension(h) || !w || !h) return [];
          const style = `shape=image;verticalLabelPosition=bottom;verticalAlign=top;imageAspect=0;${aspect === 'fixed' ? 'aspect=fixed;' : ''}image=${image};`;
          const cell = ctx.graph.createVertex(null, null, '', 0, 0, w, h, style);
          const entry = entryFromCells([cell], name, index);
          return entry ? [entry] : [];
        }
        if (typeof xml !== 'string') return [];
        const decoded = decodeXml(xml.trim(), remaining);
        remaining -= new TextEncoder().encode(decoded).length;
        if (remaining < 0) return [];
        const entry = entryFromModel(parseXml(decoded), name, index, w, h);
        return entry ? [entry] : [];
      } catch {
        return [];
      }
    });
  },

  serializeLibrary(entries) {
    if (!Array.isArray(entries) || entries.length > MAX_LIBRARY_ENTRIES) throw new Error('Invalid shape library entries.');
    let remaining = MAX_LIBRARY_BYTES;
    return serializeLibraryFile(entries.map((entry, index) => {
      if (!entry || typeof entry.xml !== 'string' || typeof entry.title !== 'string' ||
          !dimension(entry.width) || !dimension(entry.height) || entry.xml.length > remaining) {
        throw new Error('Invalid shape library entry.');
      }
      remaining -= new TextEncoder().encode(entry.xml).length;
      if (remaining < 0) throw new Error('The shape library exceeds 20 MB.');
      const clean = entryFromModel(parseXml(entry.xml), entry.title.trim().slice(0, 250), index, entry.width, entry.height);
      if (!clean) throw new Error('A library entry has no shapes.');
      return clean;
    }));
  },

  diagramShapes(limit) {
    if (!Number.isInteger(limit) || limit < 0 || limit > MAX_LIBRARY_ENTRIES) throw new Error('Invalid shape limit.');
    const { graph } = ctx;
    const { model } = graph;
    const styles = new Set<string>();
    const entries: LibraryEntry[] = [];
    const visit = (parent: any) => {
      for (let i = 0; i < model.getChildCount(parent) && entries.length < limit; i++) {
        const cell = model.getChildAt(parent, i);
        const style = model.getStyle(cell) ?? '';
        if (model.isVertex(cell) && !model.isEdge(parent) && !graph.isTableRow(cell) && !graph.isTableCell(cell) && !styles.has(style)) {
          styles.add(style);
          try {
            const node: Element = graph.encodeCells([cell]);
            for (const label of Array.from(node.querySelectorAll('[label], mxCell[value]'))) {
              if (label.hasAttribute('label')) label.setAttribute('label', '');
              if (label.nodeName === 'mxCell' && label.hasAttribute('value')) label.setAttribute('value', '');
            }
            const shape = graph.getCellStyle(cell).shape;
            const title = typeof shape === 'string' && /^[\w.-]+$/.test(shape) ? shape.split('.').at(-1)! : 'Shape';
            const entry = entryFromModel(node, title, entries.length);
            if (entry) entries.push(entry);
          } catch {
            // A shape the library cannot decode does not prevent browsing the rest of the page.
          }
        }
        visit(cell);
      }
    };
    visit(model.getRoot());
    return entries;
  },

  templatePreview(xml, size, dark) {
    if (typeof xml !== 'string' || xml.length > MAX_LIBRARY_BYTES || new TextEncoder().encode(xml).length > MAX_LIBRARY_BYTES ||
        !Number.isInteger(size) || size < 1 || size > 2048 ||
        typeof dark !== 'boolean') throw new Error('Invalid template preview request.');
    const file = parseXml(xml);
    const page = file.nodeName === 'mxfile' ? Array.from(file.children).find((node) => node.nodeName === 'diagram') : null;
    const node = page ? page.firstElementChild ?? parseXml(decodeXml((page.textContent ?? '').trim(), MAX_LIBRARY_BYTES)) : file;
    const background = node.getAttribute('background');
    const bg = background && /^(?:#[\da-f]{3,8}|light-dark\(\s*#[\da-f]{3,8}\s*,\s*#[\da-f]{3,8}\s*\))$/i.test(background) ? background : null;
    const model = safeModel(node);
    const { Graph, Editor, mxCodec, mxUtils } = window as any;
    const previous = Editor.darkMode;
    const div = document.createElement('div');
    div.style.cssText = 'position:absolute;left:-9999px;top:0;width:1px;height:1px;overflow:hidden;visibility:hidden';
    document.body.appendChild(div);
    let graph;
    try {
      Editor.darkMode = dark;
      graph = new Graph(div, null, null, ctx.graph.getStylesheet());
      graph.setEnabled(false);
      new mxCodec(model.ownerDocument).decode(model, graph.getModel());
      const svg: SVGSVGElement = graph.getSvg(bg, 1, 6, false, null, true, true, null, null, false, false,
        dark ? 'dark' : 'light', null, null, null, true);
      const vars = document.documentElement.style;
      for (const name of ['--ge-dark-color', '--ge-light-color']) {
        const value = vars.getPropertyValue(name);
        if (value) svg.style.setProperty(name, value);
      }
      const width = Number.parseFloat(svg.getAttribute('width') ?? '') || 1;
      const height = Number.parseFloat(svg.getAttribute('height') ?? '') || 1;
      svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
      svg.setAttribute('width', String(size));
      svg.setAttribute('height', String(size));
      svg.setAttribute('preserveAspectRatio', 'xMidYMid meet');
      return mxUtils.getXml(svg);
    } finally {
      graph?.destroy();
      div.remove();
      Editor.darkMode = previous;
    }
  },
};
