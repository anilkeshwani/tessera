import type { ExportsApi, ImageExportOptions, PrintPage } from '../protocolAreas';
import { buildExportHtml, exportSvgAttributeAllowed, exportSvgElements, exportWebLink } from '../printDocument';
import { ctx, selectPageFor } from './ctx';
import { safeLink } from './sanitize';

/* eslint-disable @typescript-eslint/no-explicit-any */
declare const Editor: any, Graph: any, mxConstants: any;

type Theme = 'light' | 'dark';
type DrawingOptions = { selection: boolean; theme: Theme; scale: number; border: number; background: boolean; shadow?: boolean };

function options(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Export options are invalid.');
  return value as Record<string, unknown>;
}

function flag(value: unknown, name: string, fallback?: boolean): boolean {
  if (value === undefined && fallback !== undefined) return fallback;
  if (typeof value !== 'boolean') throw new Error(`${name} is invalid.`);
  return value;
}

function numberOption(value: unknown, name: string, min: number, max: number, fallback?: number): number {
  if (value === undefined && fallback !== undefined) return fallback;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
    throw new Error(`${name} is out of range.`);
  }
  return value;
}

function theme(value: unknown): Theme {
  if (value !== 'light' && value !== 'dark') throw new Error('Export theme is invalid.');
  return value;
}

function currentTheme(): Theme {
  return Editor.isDarkMode() ? 'dark' : 'light';
}

function withPage<T>(index: number | undefined, run: () => T): T {
  const { graph, ui } = ctx;
  if (index === undefined || !ui.pages?.length || ui.pages[index] === ui.currentPage) return run();
  const selection = graph.getSelectionCells();
  const restore = selectPageFor(index);
  try {
    return run();
  } finally {
    restore();
    graph.setSelectionCells(selection);
  }
}

function pageBackground(mode: Theme): string {
  const bg = ctx.graph.background;
  if (typeof bg === 'string' && bg !== 'none' && Graph.isSafeCssColor(bg)) return bg;
  return mode === 'dark' ? '#121212' : '#ffffff';
}

function visible(cell: any): boolean {
  const { model, view } = ctx.graph;
  if (!view.getState(cell)) return false;
  for (let parent = cell; parent; parent = model.getParent(parent)) {
    if (!model.isVisible(parent)) return false;
  }
  return true;
}

function webLink(value: string | null | undefined): string | null {
  const href = safeLink(value);
  return href && exportWebLink(href) ? href : null;
}

function stripSvg(root: SVGSVGElement): void {
  for (const node of [root, ...root.querySelectorAll('*')]) {
    const tag = node.localName.toLowerCase();
    if (!exportSvgElements.has(tag) || node.prefix) {
      node.remove();
      continue;
    }
    for (const attr of Array.from(node.attributes)) {
      const name = attr.name.toLowerCase();
      if (!exportSvgAttributeAllowed(tag, name, attr.value) ||
          (tag === 'a' && (name === 'href' || name === 'xlink:href') && !webLink(attr.value))) {
        node.removeAttributeNode(attr);
      }
    }
    for (const child of Array.from(node.childNodes)) {
      if (child.nodeType !== Node.ELEMENT_NODE && child.nodeType !== Node.TEXT_NODE) node.removeChild(child);
    }
  }
}

function applyAdaptiveColors(root: SVGSVGElement): void {
  const { graph } = ctx;
  const frameStyle = document.documentElement.style;
  const colors = [
    [Graph.svgBackgroundVar, graph.shapeBackgroundColor],
    [Graph.svgForegroundVar, graph.shapeForegroundColor],
    [Editor.darkColorVar, frameStyle.getPropertyValue(Editor.darkColorVar)],
    [Editor.lightColorVar, frameStyle.getPropertyValue(Editor.lightColorVar)],
  ];
  // The stock stylesheet pulls these colors from the frame. Exported SVG needs its own values.
  for (const [name, color] of colors) {
    if (typeof name === 'string' && /^--[\w-]+$/.test(name) && typeof color === 'string' && CSS.supports('color', color)) {
      root.style.setProperty(name, color);
    }
  }
}

function drawing(opts: DrawingOptions) {
  const { graph } = ctx;
  const cells: any[] | undefined = opts.selection ? graph.getSelectionCells().filter(visible) : undefined;
  if (cells && !cells.length) throw new Error('Select a shape to export.');
  const bg = opts.background ? pageBackground(opts.theme) : null;
  const root = graph.getSvg(bg, opts.scale, opts.border, !cells, null, !cells, true,
    null, null, opts.shadow, false, opts.theme, undefined, cells) as SVGSVGElement & { diagramOrigin?: { x: number; y: number } };
  const width = Number.parseFloat(root.getAttribute('width') ?? '');
  const height = Number.parseFloat(root.getAttribute('height') ?? '');
  if (!(width > 0 && height > 0 && Number.isFinite(width + height))) throw new Error('The diagram has an invalid size.');
  applyAdaptiveColors(root);
  stripSvg(root);
  root.setAttribute('viewBox', `0 0 ${width} ${height}`);
  return { root, width, height, cells };
}

function printLinks(image: ReturnType<typeof drawing>, scale: number): PrintPage['links'] {
  const { graph } = ctx;
  const { model, view } = graph;
  const { root, width, height, cells } = image;
  const origin = root.diagramOrigin;
  if (!origin) return [];
  const links: PrintPage['links'] = [];
  const visited = new Set();
  const visit = (cell: any) => {
    if (visited.has(cell)) return;
    visited.add(cell);
    const state = view.getState(cell);
    const href = state && visible(cell) ? webLink(graph.getLinkForCell(cell, true)) : null;
    if (href) {
      const x = (state.x / view.scale - view.translate.x) * scale + origin.x;
      const y = (state.y / view.scale - view.translate.y) * scale + origin.y;
      const w = state.width / view.scale * scale;
      const h = state.height / view.scale * scale;
      if (x >= -1 && y >= -1 && w >= 0 && h >= 0 && x + w <= width + 1 && y + h <= height + 1) {
        links.push({ x, y, width: w, height: h, href });
      }
    }
    for (let i = 0; i < model.getChildCount(cell); i++) visit(model.getChildAt(cell, i));
  };
  for (const cell of cells ?? [view.currentRoot ?? model.getRoot()]) visit(cell);
  return links;
}

function svgText(root: SVGSVGElement): string {
  return new XMLSerializer().serializeToString(root);
}

function readPages(scope: 'all' | 'page' | 'selection', opts: DrawingOptions, links: boolean): PrintPage[] {
  const indexes = scope === 'all' && ctx.ui.pages?.length
    ? ctx.ui.pages.map((_: unknown, i: number) => i) as number[]
    : [undefined];
  return indexes.map((index) => withPage(index, () => {
    const image = drawing(opts);
    return {
      name: String(ctx.ui.currentPage?.getName() ?? 'Page 1'),
      svg: svgText(image.root),
      width: image.width,
      height: image.height,
      links: links ? printLinks(image, opts.scale) : [],
    };
  }));
}

async function exportImage(input: ImageExportOptions): Promise<string> {
  const o = options(input);
  const format = o.format;
  if (format !== 'png' && format !== 'jpeg' && format !== 'webp') throw new Error('Image format is invalid.');
  const quality = numberOption(o.quality, 'Image quality', 0, 1, 0.92);
  const pageCount = ctx.ui.pages?.length || 1;
  const page = o.page === undefined ? undefined : numberOption(o.page, 'Page', 0, pageCount - 1);
  if (page !== undefined && !Number.isInteger(page)) throw new Error('Page is invalid.');
  const opts = {
    selection: flag(o.selection, 'Selection', false),
    theme: o.theme === undefined || o.theme === 'auto' ? currentTheme() : theme(o.theme),
    scale: numberOption(o.scale, 'Scale', 0.1, 10, 1),
    border: numberOption(o.border, 'Border', 0, 1000, 10),
    background: !flag(o.transparent, 'Transparent background', false) || format === 'jpeg',
    shadow: flag(o.shadow, 'Shadow', false),
  };
  const embed = flag(o.embed, 'Editable image', false) && format === 'png';
  flag(o.allPages, 'All pages', false);
  flag(o.fonts, 'Fonts', false);
  if (opts.selection && page !== undefined && ctx.ui.pages?.[page] !== ctx.ui.currentPage) {
    throw new Error('Select shapes on the current page to export.');
  }

  return withPage(page, () => {
    const { root, width, height } = drawing({ ...opts, border: Math.round(opts.border * opts.scale) });
    const xml = embed ? ctx.ui.getFileData(true, null, null, null, !opts.selection, false, null, true, null, false) : '';
    const type = `image/${format}`;
    // The snapshot holds only inline resources, so it rasterizes through an <img> without loading anything.
    const svg = new XMLSerializer().serializeToString(root);
    return new Promise<string>((resolve, reject) => {
      const image = new Image();
      image.onerror = () => reject(new Error('Could not render the diagram image.'));
      image.onload = () => {
        try {
          const canvas = document.createElement('canvas');
          canvas.width = Math.max(1, Math.round(width));
          canvas.height = Math.max(1, Math.round(height));
          if (canvas.width * canvas.height > 16_000 * 16_000) throw new Error('The image is too large. Lower the scale.');
          const context = canvas.getContext('2d');
          if (!context) throw new Error('Could not open the image canvas.');
          if (format === 'jpeg') {
            context.fillStyle = '#ffffff';
            context.fillRect(0, 0, canvas.width, canvas.height);
          }
          context.drawImage(image, 0, 0, canvas.width, canvas.height);
          let data = canvas.toDataURL(type, quality);
          if (!data.startsWith(`data:${type};base64,`)) throw new Error(`This browser could not encode ${format.toUpperCase()}.`);
          if (embed) data = Editor.writeGraphModelToPng(data, 'tEXt', 'mxfile', encodeURIComponent(xml));
          resolve(data);
        } catch (error) {
          reject(error);
        }
      };
      image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
    });
  });
}

export const exportsApi: ExportsApi = {
  exportImage,
  exportHtml(input) {
    const o = options(input);
    const selection = flag(o.selection, 'Selection', false);
    return buildExportHtml(readPages(selection ? 'selection' : 'all', {
      selection, theme: theme(o.theme), scale: 1, border: 10, background: true,
    }, false));
  },
  printPages(input) {
    const o = options(input);
    const scope = o.scope;
    if (scope !== 'all' && scope !== 'page' && scope !== 'selection') throw new Error('Print scope is invalid.');
    const fit = flag(o.fit, 'Fit');
    const scale = numberOption(o.scale, 'Scale', 0.1, 10, 1);
    const background = flag(o.background, 'Background');
    const mode = theme(o.theme);
    const format = ctx.graph.pageFormat ?? mxConstants.PAGE_FORMAT_A4_PORTRAIT;
    // Stock paper dimensions use 100 units per inch. CSS uses 96.
    const paper = {
      width: numberOption(format.width, 'Paper width', 1, 100_000) * 0.96,
      height: numberOption(format.height, 'Paper height', 1, 100_000) * 0.96,
    };
    return {
      paper,
      pages: readPages(scope, { selection: scope === 'selection', background, theme: mode, scale: fit ? 1 : scale, border: 0 }, true),
    };
  },
  async clipboardData(kind) {
    const { graph } = ctx;
    const selection = !graph.isSelectionEmpty();
    switch (kind) {
      case 'png': return exportImage({ format: 'png', selection, border: 10, scale: 1 });
      case 'svg': return svgText(drawing({ selection, theme: currentTheme(), scale: 1, border: 10, background: true }).root);
      case 'text': {
        const selected = new Set(graph.getSelectionCells());
        if (!selected.size) return '';
        const { model } = graph;
        return (model.getDescendants(model.root) as unknown[])
          .filter((cell) => selected.has(cell))
          .map((cell) => graph.getIndexableText([cell]))
          .join('\n');
      }
      default: throw new Error('Clipboard format is invalid.');
    }
  },
};
