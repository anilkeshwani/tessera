/**
 * The frame side of the diagram editor. It creates the draw.io editor (graph, model, undo, pages,
 * codecs, export) with its own menus, toolbars and panels hidden, and answers calls from the view
 * over a MessageChannel. Pointer-driven work (dragging, guides, handles, the label editor) stays in
 * here; everything the user picks from a panel arrives as a call.
 */
import { labelMatches, replaceLabels } from './findReplace';
import { eventToSequenceString } from '@/core/keybindings/keys';
import { diagramPageModel, diagramXml, importForeign, loadExtensions, parseMermaid } from './extensions';
import { mermaidInput } from './mermaidInput';
import type { BridgeApi, Call, ExportOptions, FrameEvents, FrameFont, FrameTheme, LayerInfo, LayoutKind, LibraryEntry, LibraryPalette, Mark, PageInfo, RevealResult, SelectionInfo } from '../protocol';
import { sanitizeLabelHtml, safeLink } from './sanitize';
import { ctx, emit, flushQueue, selectPageFor } from './ctx';
import { toggleFontFlag } from './fontFlags';
import { installInflateLimit, setInflateLimit } from './inflateLimit';
import { compression, reapplyGridColor } from './document';
import { areaApis } from './areas';

/* The engine is untyped global script. */
/* eslint-disable @typescript-eslint/no-explicit-any */
declare const EditorUi: any, Editor: any, Graph: any, mxUtils: any, mxEvent: any, mxConstants: any, mxCodec: any, mxGraphModel: any,
  mxCell: any, mxGeometry: any, mxRectangle: any, mxPoint: any, mxOutline: any, mxResources: any, mxEventObject: any, mxClient: any,
  Sidebar: any, SelectPage: any, mxStencilRegistry: any, mxGraphHandler: any, mxCellRenderer: any, mxSvgCanvas2D: any, HoverIcons: any,
  mxCellHighlight: any, mxCellOverlay: any, mxImage: any, mxVertexHandler: any, mxEdgeHandler: any, mxCircleLayout: any;

const g = window as any;

// ---------------------------------------------------------------- engine hardening

// Labels and links are untrusted. The engine sanitizes HTML labels with DOMPurify; the hooks
// below add a second pass and keep every link inside the app.
function harden(): void {
  const sanitize = Graph.sanitizeHtml;
  Graph.sanitizeHtml = (value: string, editing?: boolean) => sanitizeLabelHtml(sanitize.call(Graph, value, editing));
  Graph.prototype.openLink = function (href: string, target: string) {
    const link = safeLink(href);
    if (link) emit('link', { href: link, newTab: target === '_blank' });
    return window;
  };
  // The engine strips `javascript:` from a cell's link, which leaves a relative-looking path that
  // would pass as a vault file. A link the app would refuse is no link at all for the engine.
  const getLinkForCell = Graph.prototype.getLinkForCell;
  Graph.prototype.getLinkForCell = function (cell: unknown, raw?: boolean) {
    const link = getLinkForCell.call(this, cell, true);
    if (link != null && !safeLink(link)) return null;
    return raw ? link : getLinkForCell.call(this, cell, raw);
  };
    EditorUi.prototype.openLink = function (href: string, target: string) {
    return Graph.prototype.openLink.call(this.editor.graph, href, target);
  };
  // No logging, telemetry, update checks or service calls leave the frame.
  for (const name of ['logEvent', 'logError', 'startUiLog', 'sendReport', 'checkForUpdates']) if (typeof EditorUi[name] === 'function') EditorUi[name] = () => {};
  if (g.App) g.App.pingVersion = () => {};
  if (typeof EditorUi.prototype.isOffline === 'function') EditorUi.prototype.isOffline = () => true;
  // The app draws its own page tabs. The engine's tab bar would also add a link to the upstream
  // repository and load its logo, so it is never built.
  EditorUi.prototype.isTabContainerVisible = () => false;
  EditorUi.prototype.isTabContainerAlwaysShown = () => false;
  EditorUi.enableDrafts = false;
  Editor.enableRealtime = false;
  Editor.enableServiceWorker = false;
  Editor.enableWebFonts = false;
  if (mxStencilRegistry) mxStencilRegistry.allowEval = false;
  // Plugins and remote libraries are never loaded.
  g.ALLOW_CUSTOM_PLUGINS = false;
  // Blocks navigation of this frame by script: the frame only ever shows the editor.
  window.addEventListener('beforeunload', (e) => e.preventDefault());
  document.addEventListener('click', (e) => {
    const a = (e.target as Element | null)?.closest?.('a[href]');
    if (!a) return;
    let href = a.getAttribute('href') ?? '';
    // The link hint under a selected shape shows the link after the engine's own clean-up, which
    // turns `javascript:x` into the relative-looking `x`. The cell's stored link is what gets checked.
    const cell = a.closest('.geHint') ? ctx.graph?.getSelectionCell?.() : null;
    if (cell) href = ctx.graph.getLinkForCell(cell) ?? '';
    if (href.startsWith('javascript:') || !href.startsWith('#')) {
      e.preventDefault();
      if (a.closest('.geDialog')) return;
      // Handled here alone: the engine's own anchor handler would pass on the cleaned-up href.
      e.stopImmediatePropagation();
      const link = safeLink(href);
      if (link) emit('link', { href: link, newTab: true });
    }
  }, true);
  document.addEventListener('submit', (e) => e.preventDefault(), true);
}

// ---------------------------------------------------------------- editor

let ui: any;
let graph: any;
let compressed = false;
// Properties' "Compressed" switch: every page saves in one form from then on.
compression.get = () => compressed;
compression.set = (on) => {
  compressed = on;
  compressedPages = new Set();
};
let compressedPages = new Set<string>();
let claimed = new Set<string>();
let pendingChord = false;
let outline: any = null;

function createEditor(): void {
  // The stock sidebar builds every palette on start; the library reads them on demand instead.
  const init = Sidebar.prototype.init;
  Sidebar.prototype.init = function () {};
  ui = new EditorUi(new Editor(false, null, null, null, true), document.body);
  Sidebar.prototype.init = init;
  graph = ui.editor.graph;
  ctx.ui = ui;
  ctx.graph = graph;
  // Stock enables page setup, guides, style copying, the source editor and more only for an open
  // stock file or its embed mode. Tessera owns the file, so the diagram is active whenever editable.
  ui.isDiagramActive = () => graph.isEnabled();
  ui.loadGliffy = (success: () => void, error: (reason: unknown) => void) => {
    void loadExtensions(ui, 'gliffy').then(success).catch(error);
  };
  g.__dg = { ui, graph };
  ui.hsplitPosition = 0;
  ui.formatWidth = 0;
  ui.refresh?.();
  graph.setTooltips(true);
  // The editor's own context menu is replaced by the app's.
  graph.popupMenuHandler.isPopupTrigger = () => false;
  graph.container.addEventListener('contextmenu', (e: MouseEvent) => {
    e.preventDefault();
    const cell = graph.getCellAt(...toGraph(e.clientX, e.clientY));
    if (cell && !graph.isCellSelected(cell)) graph.setSelectionCell(cell);
    emit('contextmenu', { x: e.clientX, y: e.clientY, target: !cell ? 'canvas' : graph.model.isEdge(cell) ? 'edge' : 'cell' });
  });

  graph.model.addListener(mxEvent.CHANGE, (_sender: unknown, evt: any) => {
    if (ctx.loading) return;
    const edit = evt.getProperty('edit');
    const changes: any[] = edit?.changes ?? [];
    // Switching pages swaps the model root but changes nothing in the file.
    if (changes.length === 0 || changes.every((c) => c instanceof SelectPage && !(c instanceof g.ChangePage))) {
      emitPages();
      emitLayers();
      return;
    }
    // The undo manager records the edit after this event, so the history flags are read later.
    queueMicrotask(() => emitChanged());
    emitPages();
    emitLayers();
  });
  ui.editor.undoManager.addListener(mxEvent.UNDO, () => emitChanged());
  ui.editor.undoManager.addListener(mxEvent.REDO, () => emitChanged());
  graph.getSelectionModel().addListener(mxEvent.CHANGE, () => scheduleSelection());
  graph.view.addListener(mxEvent.SCALE, emitView);
  graph.view.addListener(mxEvent.TRANSLATE, emitView);
  graph.view.addListener(mxEvent.SCALE_AND_TRANSLATE, emitView);
  graph.container.addEventListener('scroll', emitView, { passive: true });
  graph.addListener(mxEvent.EDITING_STARTED, () => emit('editing', { active: true }));
  graph.addListener(mxEvent.EDITING_STOPPED, () => emit('editing', { active: false }));
  // The engine's own keys for these open Tessera's dialogs.
  for (const [stock, name] of [['editStyle', 'edit-style'], ['editConnectionPoints', 'edit-connection-points']] as const) {
    const a = ui.actions.get(stock);
    if (a) a.funct = () => emit('dialog', { name });
  }
  ui.addListener('pageSelected', () => {
    emitPages();
    emitLayers();
    emitChanged(false);
  });
  graph.container.addEventListener('pointerdown', () => emit('pointer', { down: true }));
  window.addEventListener('pointerup', () => emit('pointer', { down: false }));
  // Moving the selection or resizing does not change it, but the quick actions follow its bounds.
  graph.view.addListener(mxEvent.REPAINT ?? 'repaint', () => scheduleSelection());
  window.addEventListener('keydown', onKeyDown, true);
}

const toGraph = (clientX: number, clientY: number): [number, number] => {
  const r = graph.container.getBoundingClientRect();
  return [clientX - r.left + graph.container.scrollLeft, clientY - r.top + graph.container.scrollTop];
};

function pageEmpty(): boolean {
  const model = graph.model;
  const root = model.getRoot();
  for (let i = 0; i < model.getChildCount(root); i++) if (model.getChildCount(model.getChildAt(root, i)) > 0) return false;
  return true;
}

function emitChanged(edit = true): void {
  const um = ui.editor.undoManager;
  emit('changed', { undo: um.canUndo(), redo: um.canRedo(), empty: pageEmpty(), edit });
}

// Reading scrollLeft right after the engine rescales forces a layout of every shape, several times
// per wheel step, so the view goes out once per frame, after the browser has laid it out anyway.
let viewFrame = 0;
function emitView(): void {
  if (!viewFrame) viewFrame = requestAnimationFrame(() => ((viewFrame = 0), emitViewNow()));
}

function emitViewNow(): void {
  const v = graph.view;
  emit('view', { scale: v.scale, tx: v.translate.x, ty: v.translate.y, sx: graph.container.scrollLeft, sy: graph.container.scrollTop });
  scheduleSelection();
}

let selTimer: number | undefined;
function scheduleSelection(): void {
  if (selTimer !== undefined) return;
  selTimer = requestAnimationFrame(() => {
    selTimer = undefined;
    emit('selection', selectionInfo());
  });
}

const parseStyle = (style: string | null | undefined): Record<string, string> => {
  const out: Record<string, string> = {};
  for (const part of (style ?? '').split(';')) {
    if (!part) continue;
    const i = part.indexOf('=');
    if (i < 0) out.shape ??= part;
    else out[part.slice(0, i)] = part.slice(i + 1);
  }
  return out;
};

function selectionInfo(): SelectionInfo {
  const cells: any[] = graph.getSelectionCells();
  const model = graph.model;
  const vertices = cells.filter((c) => model.isVertex(c));
  const edges = cells.filter((c) => model.isEdge(c));
  const first = cells[0];
  const styles = cells.slice(0, 200).map((c) => graph.getCurrentCellStyle(c) as Record<string, unknown>);
  const style: Record<string, string> = {};
  const mixed: string[] = [];
  if (styles[0]) {
    for (const [k, v] of Object.entries(styles[0])) if (v != null && typeof v !== 'object') style[k] = String(v);
    for (const k of Object.keys(style)) if (styles.some((s) => String(s[k] ?? '') !== style[k])) mixed.push(k);
  }
  let bounds: SelectionInfo['bounds'] = null;
  if (cells.length) {
    const b = graph.getBoundingBox(cells);
    if (b) {
      const r = graph.container.getBoundingClientRect();
      bounds = { x: b.x - graph.container.scrollLeft + r.left, y: b.y - graph.container.scrollTop + r.top, width: b.width, height: b.height };
    }
  }
  const raw = first ? parseStyle(model.getStyle(first)) : {};
  return {
    count: cells.length,
    vertices: vertices.length,
    edges: edges.length,
    ids: cells.slice(0, 50).map((c) => String(c.id)),
    style,
    mixed,
    shape: first ? (raw.shape ?? (style.shape as string | undefined) ?? null) : null,
    label: first ? String(graph.convertValueToString(first) ?? '') : '',
    link: first ? graph.getLinkForCell(first) : null,
    bounds,
    containers: cells.length > 0 && cells.every((c) => graph.isContainer?.(c) || graph.isSwimlane(c)),
    tables: cells.length > 0 && cells.every((c) => graph.isTable?.(c)),
    inTable: cells.length > 0 && cells.every((c) => graph.isTableCell?.(c) || graph.isTableRow?.(c)),
    text: cells.length > 0 && cells.every((c) => raw.text !== undefined || style.shape === 'text' || (graph.getCurrentCellStyle(c).text != null)),
    image: cells.length > 0 && cells.every((c) => graph.getCurrentCellStyle(c).shape === 'image'),
    locked: cells.length > 0 && cells.every((c) => graph.isCellLocked(c)),
  };
}

function pageList(): { list: PageInfo[]; current: number } {
  const pages: any[] = ui.pages ?? [];
  return { list: pages.map((p) => ({ id: String(p.getId()), name: String(p.getName()) })), current: Math.max(0, pages.indexOf(ui.currentPage)) };
}
const emitPages = () => emit('pages', pageList());

function layerList(): { list: LayerInfo[]; current: string } {
  const model = graph.model;
  const root = model.getRoot();
  const list: LayerInfo[] = [];
  for (let i = 0; i < model.getChildCount(root); i++) {
    const layer = model.getChildAt(root, i);
    const name = graph.convertValueToString(layer) || (i === 0 ? 'Background' : `Layer ${i + 1}`);
    list.push({ id: String(layer.id), name, visible: model.isVisible(layer), locked: graph.isCellLocked(layer) });
  }
  return { list, current: String(graph.getDefaultParent()?.id ?? '') };
}
const emitLayers = () => emit('layers', layerList());

// ---------------------------------------------------------------- keys

function onKeyDown(e: KeyboardEvent): void {
  if (!ctx.port) return;
  const editingText = graph.isEditing() || (e.target as HTMLElement | null)?.closest?.('input, textarea, select, [contenteditable=""], [contenteditable="true"], .geDialog');
  if (editingText && !pendingChord) {
    // Inside a label, only modifier chords the app claims leave the frame (Cmd+S, Cmd+P).
    if (!(e.metaKey || e.ctrlKey) || e.key === 'z' || e.key === 'a' || e.key === 'c' || e.key === 'v' || e.key === 'x' || e.key === 'b' || e.key === 'i' || e.key === 'u') return;
  }
  const key = eventToSequenceString(e);
  if (!key) return;
  if (!pendingChord && !claimed.has(key)) return;
  e.preventDefault();
  e.stopPropagation();
  emit('key', { key: e.key, code: e.code, ctrlKey: e.ctrlKey, shiftKey: e.shiftKey, altKey: e.altKey, metaKey: e.metaKey, repeat: e.repeat });
}

// ---------------------------------------------------------------- theme

/**
 * The engine bakes its cyan into the handle images once at startup, so the selection would ignore
 * the skin. These images are rebuilt in the accent, ringed in the page color.
 */
function tintHandles(accent: string, ring: string): void {
  if (typeof HoverIcons === 'undefined' || typeof Graph?.createSvgImage !== 'function') return;
  const esc = (c: string) => c.replace(/[^#\w(),.% -]/g, '');
  const a = esc(accent);
  const r = esc(ring);
  const img = (size: number, body: string) => Graph.createSvgImage(size, size, body);
  const H = HoverIcons.prototype;
  H.mainHandle = img(18, `<circle cx="9" cy="9" r="4.5" stroke="${r}" stroke-width="1.5" fill="${a}"/>`);
  H.endMainHandle = img(18, `<circle cx="9" cy="9" r="5.5" stroke="${r}" stroke-width="1.5" fill="${a}"/>`);
  H.terminalHandle = img(22, `<circle cx="11" cy="11" r="6" stroke="${r}" stroke-width="1.5" fill="${a}"/><circle cx="11" cy="11" r="2.5" fill="${r}"/>`);
  H.endTerminalHandle = img(22, `<circle cx="11" cy="11" r="7" stroke="${r}" stroke-width="1.5" fill="${a}"/><circle cx="11" cy="11" r="2.5" fill="${r}"/>`);
  mxVertexHandler.prototype.handleImage = H.mainHandle;
  mxEdgeHandler.prototype.handleImage = H.mainHandle;
  mxEdgeHandler.prototype.endHandleImage = H.endMainHandle;
  mxEdgeHandler.prototype.terminalHandleImage = H.terminalHandle;
  mxEdgeHandler.prototype.endTerminalHandleImage = H.endTerminalHandle;
  if (typeof mxOutline !== 'undefined') mxOutline.prototype.sizerImage = H.mainHandle;
}

function applyTheme(t: FrameTheme): void {
  const root = document.documentElement.style;
  const set = (k: string, v: string) => root.setProperty(k, v);
  set('--dg-canvas', t.canvas);
  set('--dg-page', t.page);
  set('--dg-grid', t.grid);
  set('--dg-accent', t.accent);
  set('--dg-accent-soft', t.accentSoft);
  set('--dg-text', t.text);
  set('--dg-muted', t.muted);
  set('--dg-border', t.border);
  set('--dg-font', t.font);
  set('--dg-mono', t.mono);
  set('--dg-radius', t.radius);
  // The engine draws shapes that leave their colors unset with these two variables in the dark
  // scheme (Editor.getShapeBackgroundColor); the file keeps no color.
  set('--ge-dark-color', t.shapeFill);
  set('--ge-light-color', t.shapeLine);
  document.documentElement.classList.toggle('dg-reduced-motion', t.reducedMotion);
  mxConstants.VERTEX_SELECTION_COLOR = t.accent;
  mxConstants.EDGE_SELECTION_COLOR = t.accent;
  mxConstants.HANDLE_STROKECOLOR = t.accent;
  mxConstants.CONNECT_HANDLE_FILLCOLOR = t.accent;
  mxConstants.GUIDE_COLOR = t.accent;
  mxConstants.HIGHLIGHT_COLOR = t.accent;
  mxConstants.CONNECT_TARGET_COLOR = t.accent;
  mxConstants.DROP_TARGET_COLOR = t.accent;
  mxConstants.VALID_COLOR = t.accent;
  mxConstants.OUTLINE_COLOR = t.accent;
  mxConstants.OUTLINE_HANDLE_STROKECOLOR = t.accent;
  if (mxConstants.VERTEX_SELECTION_STROKEWIDTH !== undefined) mxConstants.VERTEX_SELECTION_STROKEWIDTH = 1.5;
  if (typeof HoverIcons !== 'undefined') HoverIcons.prototype.arrowFill = t.accent;
  tintHandles(t.accent, t.page);
  const dark = !!t.dark;
  if (typeof ui.setDarkMode === 'function' && Editor.isDarkMode() !== dark) ui.setDarkMode(dark);
  // The engine reads a plain color as the light-scheme value and inverts it for dark. The theme
  // tokens already fit the current scheme, so both halves get the same value (page, border, grid).
  const fixed = (c: string) => `light-dark(${c}, ${c})`;
  graph.defaultPageBackgroundColor = fixed(t.page);
  graph.defaultPageBorderColor = fixed(t.border);
  reapplyGridColor(t.grid);
  graph.refresh?.();
  ui.editor.graph.sizeDidChange?.();
}

// ---------------------------------------------------------------- load and save

function load(xml: string, opts: { page?: string | number; keepView?: boolean; readOnly?: boolean } = {}) {
  const prevPage = ui.currentPage ? ui.pages.indexOf(ui.currentPage) : -1;
  const view = opts.keepView ? { s: graph.view.scale, x: graph.container.scrollLeft, y: graph.container.scrollTop } : null;
  ctx.loading = true;
  try {
    xml = unwrapImage(xml);
    // Checked before the model is touched: a file that cannot be read leaves the diagram as it was.
    const pagesCompressed = compressedPageIds(xml);
    try {
      ui.editor.graph.model.clear?.();
      ui.setFileData(xml);
    } catch (err) {
      // The model may be half replaced; nothing of it may be undone into or saved.
      graph.setEnabled(false);
      throw err;
    } finally {
      ui.editor.undoManager.clear();
      ui.editor.setModified(false);
    }
    compressedPages = pagesCompressed.ids;
    compressed = pagesCompressed.all;
    const pages: any[] = ui.pages ?? [];
    let target = -1;
    if (typeof opts.page === 'number') target = opts.page;
    else if (typeof opts.page === 'string') target = pages.findIndex((p) => p.getName() === opts.page || p.getId() === opts.page);
    else if (opts.keepView && prevPage >= 0) target = Math.min(prevPage, pages.length - 1);
    if (target >= 0 && pages[target] && pages[target] !== ui.currentPage) ui.selectPage(pages[target], true);
    graph.setEnabled(!opts.readOnly);
    if (view) {
      graph.view.scale = view.s;
      graph.refresh();
      graph.container.scrollLeft = view.x;
      graph.container.scrollTop = view.y;
    } else if (graph.model.getChildCount(graph.model.getRoot()) > 0) {
      fitWindow();
    }
  } finally {
    ctx.loading = false;
  }
  emitPages();
  emitLayers();
  emitChanged(false);
  emitView();
  const pl = pageList();
  return { pages: pl.list, current: pl.current, compressed, cells: Object.keys(graph.model.cells ?? {}).length };
}

/** Editable SVG and PNG files carry the diagram inside; this returns the mxfile XML. */
function unwrapImage(data: string): string {
  if (data.startsWith('data:image/png')) {
    const xml = Editor.extractGraphModelFromPng(data);
    if (!xml) throw new Error('This PNG has no diagram inside.');
    return xml;
  }
  const head = data.slice(0, 2000);
  if (/<svg[\s>]/i.test(head)) {
    const svg = new DOMParser().parseFromString(data, 'image/svg+xml').documentElement;
    const content = svg.getAttribute('content');
    if (!content) throw new Error('This SVG has no diagram inside.');
    return content.startsWith('<') ? content : Graph.decompress(content);
  }
  return data;
}

/**
 * Records which pages hold compressed text instead of an `mxGraphModel` element. Saving keeps each
 * page's form; a page added later is compressed only when every page of the file was.
 */
function compressedPageIds(xml: string): { ids: Set<string>; all: boolean } {
  const doc = new DOMParser().parseFromString(xml, 'text/xml');
  if (doc.getElementsByTagName('parsererror').length) throw new Error('The file is not valid diagram XML.');
  const root = doc.documentElement?.nodeName;
  if (root !== 'mxfile' && root !== 'mxGraphModel') throw new Error('The file is not a diagram.');
  const pages = Array.from(doc.getElementsByTagName('diagram'));
  const ids = new Set<string>();
  // A page without an id gets its index as id from the engine, so that is the key saving looks up.
  pages.forEach((d, i) => {
    if (!d.getElementsByTagName('mxGraphModel').length && (d.textContent ?? '').trim()) ids.add(d.getAttribute('id') ?? String(i));
  });
  return { ids, all: pages.length > 0 && ids.size === pages.length };
}
/** Space the app's floating panels cover on each side of the canvas, in frame pixels. */
let insets = { left: 0, right: 0, top: 0, bottom: 0 };

/**
 * Fits `bounds` (screen units, as the view reports them) with a margin, never above `maxScale`,
 * centered in the part of the canvas the app's panels leave free.
 */
function fitBounds(b: any, maxScale = 1): void {
  if (!b || b.width === 0 || b.height === 0) {
    graph.zoomTo(1);
    ui.resetScrollbars?.();
    return;
  }
  const t = graph.view.translate;
  const s = graph.view.scale;
  const r = new mxRectangle(b.x / s - t.x, b.y / s - t.y, b.width / s, b.height / s);
  const c = graph.container as HTMLElement;
  const aw = Math.max(120, c.clientWidth - insets.left - insets.right);
  const ah = Math.max(120, c.clientHeight - insets.top - insets.bottom);
  const margin = 48;
  const scale = Math.max(0.05, Math.min(maxScale, (aw - 2 * margin) / r.width, (ah - 2 * margin) / r.height));
  graph.zoomTo(scale);
  const t2 = graph.view.translate;
  const cx = (r.x + r.width / 2 + t2.x) * scale;
  const cy = (r.y + r.height / 2 + t2.y) * scale;
  c.scrollLeft = cx - (insets.left + aw / 2);
  c.scrollTop = cy - (insets.top + ah / 2);
}

let presenting: { enabled: boolean } | null = null;
function presentation(on: boolean): boolean {
  if (on === !!presenting) return true;
  if (on) {
    if (graph.isEditing()) graph.stopEditing(false);
    presenting = { enabled: graph.isEnabled() };
    graph.clearSelection();
    graph.setEnabled(false);
    graph.container.classList.add('dg-presenting');
    fitWindow();
  } else {
    graph.setEnabled(presenting!.enabled);
    presenting = null;
    graph.container.classList.remove('dg-presenting');
  }
  return true;
}

function fitWindow(): void {
  fitBounds(graph.getGraphBounds());
}

let lastInput = 0;
// Hovering is not input: a pointer move counts only while a button is down.
for (const type of ['wheel', 'pointerdown', 'pointermove', 'keydown']) {
  window.addEventListener(type, (e) => {
    if (type !== 'pointermove' || (e as PointerEvent).buttons) lastInput = performance.now();
  }, { capture: true, passive: true });
}

function getXml(): string {
  let xml: string = ui.getFileData(true, null, null, null, true, false, null, false, null, !compressed);
  if (!compressed && compressedPages.size) {
    const doc = mxUtils.parseXml(xml);
    Array.from(doc.getElementsByTagName('diagram') as HTMLCollectionOf<Element>).forEach((d, i) => {
      const model = d.getElementsByTagName('mxGraphModel')[0];
      if (!model || !compressedPages.has(d.getAttribute('id') ?? String(i))) return;
      const text = Graph.compress(mxUtils.getXml(model));
      while (d.firstChild) d.removeChild(d.firstChild);
      d.appendChild(doc.createTextNode(text));
    });
    xml = mxUtils.getPrettyXml(doc.documentElement);
  }
  // The engine stamps the host name of the page; a vault file names the app instead.
  return xml.replace(/^(<mxfile\b[^>]*?)\shost="[^"]*"/, '$1 host="Tessera"');
}

// ---------------------------------------------------------------- styles and inserting

function setStyles(patch: Record<string, string | null>): void {
  const cells = graph.getSelectionCells();
  if (!cells.length) return;
  const keys = Object.keys(patch);
  const values = keys.map((k) => patch[k]);
  graph.model.beginUpdate();
  try {
    for (const k of keys) graph.setCellStyles(k, patch[k], cells);
    ui.fireEvent(new mxEventObject('styleChanged', 'keys', keys, 'values', values, 'cells', cells));
  } finally {
    graph.model.endUpdate();
  }
}

const fontKeys = new Set<string>();
function addFonts(fonts: FrameFont[]): void {
  const added: Promise<unknown>[] = [];
  for (const f of fonts) {
    const key = `${f.family}|${f.weight}|${f.style}|${f.unicodeRange}`;
    if (fontKeys.has(key) || !(f.data instanceof ArrayBuffer)) continue;
    fontKeys.add(key);
    try {
      const face = new FontFace(f.family, f.data, { weight: f.weight ?? 'normal', style: f.style ?? 'normal', unicodeRange: f.unicodeRange ?? 'U+0-10FFFF' });
      document.fonts.add(face);
      added.push(face.load());
    } catch {
      // A face the browser rejects leaves the label on its fallback font.
    }
  }
  // Labels measured before the font arrived are measured again.
  if (added.length) void Promise.allSettled(added).then(() => graph.refresh());
}

function decodeCells(xml: string): any[] {
  const doc = mxUtils.parseXml(xml);
  const model = new mxGraphModel();
  new mxCodec(doc).decode(doc.documentElement, model);
  const parent = model.getChildAt(model.getRoot(), 0);
  return graph.cloneCells(model.getChildCells(parent));
}

function insertionPoint(at?: { x: number; y: number } | null): { x: number; y: number } {
  const c = graph.container;
  const s = graph.view.scale;
  const t = graph.view.translate;
  if (at) {
    const [x, y] = toGraph(at.x, at.y);
    return { x: x / s - t.x, y: y / s - t.y };
  }
  return { x: (c.scrollLeft + c.clientWidth / 2) / s - t.x, y: (c.scrollTop + c.clientHeight / 2) / s - t.y };
}

function insert(entry: LibraryEntry, at?: { x: number; y: number } | null): void {
  const cells = decodeCells(entry.xml);
  if (!cells.length) return;
  const p = insertionPoint(at);
  const bounds = graph.getBoundingBoxFromGeometry(cells, true) ?? new mxRectangle(0, 0, entry.width, entry.height);
  const dx = graph.snap(p.x - bounds.width / 2) - bounds.x;
  const dy = graph.snap(p.y - bounds.height / 2) - bounds.y;
  graph.model.beginUpdate();
  let inserted: any[] = [];
  try {
    // A drop onto a container puts the shape inside it.
    let target = graph.getDefaultParent();
    if (at) {
      const hit = graph.getCellAt(...toGraph(at.x, at.y));
      if (hit && graph.isValidDropTarget(hit, cells, null)) target = hit;
    }
    inserted = graph.importCells(cells, dx, dy, target);
    // New shapes take the current style (the design preset and the last style the user picked),
    // inside the same update so one undo removes the shape.
    if (inserted.length) graph.fireEvent(new mxEventObject('cellsInserted', 'cells', inserted));
  } finally {
    graph.model.endUpdate();
  }
  if (inserted.length) {
    graph.setSelectionCells(inserted);
    graph.scrollCellToVisible(inserted[0]);
    ui.editor.graph.container.focus();
  }
}

function insertXml(xml: string): void {
  if (!graph.isEnabled()) throw new Error('The diagram is read-only.');
  const node = diagramXml(xml);
  const pages = Array.from(node.children).filter((child) => child.nodeName === 'diagram');
  const models = pages.map(diagramPageModel);
  if (pages.length > 1) {
    // Stock import assigns fresh page IDs and rewrites links between the imported pages.
    ui.importXml(xml, 0, 0, false, true, true);
    return;
  }
  const modelNode = models[0] ?? node;
  if (modelNode.nodeName !== 'mxGraphModel') throw new Error('The file contains no diagram pages.');
  const model = new mxCodec(modelNode.ownerDocument).decode(modelNode, new mxGraphModel());
  const cells = (model.getChildren(model.getRoot()) ?? []).flatMap((layer: any) => model.getChildCells(layer));
  if (!cells.length) throw new Error('The diagram has no shapes or connectors to insert.');

  let imported: any[];
  graph.model.beginUpdate();
  try {
    imported = ui.importXml(xml, 0, 0, false, true);
    // Translating the imported cells also works when stock preserves their layers.
    const bounds = graph.getBoundingBoxFromGeometry(imported, true);
    if (bounds) {
      const center = insertionPoint();
      const { scale } = graph.view;
      const dx = center.x + (insets.left - insets.right) / (2 * scale) - bounds.x - bounds.width / 2;
      const dy = center.y + (insets.top - insets.bottom) / (2 * scale) - bounds.y - bounds.height / 2;
      graph.moveCells(imported, dx, dy);
    }
  } finally {
    graph.model.endUpdate();
  }
  graph.setSelectionCells(imported);
}

// ---------------------------------------------------------------- layouts and routing

const layoutPresets = {
  'tree-down': 'verticalTree',
  'tree-right': 'horizontalTree',
  organic: 'organic',
  'flow-down': 'verticalFlow',
  'flow-right': 'horizontalFlow',
} as const;

function arrange(target: any, kind: LayoutKind): void {
  const model = target.model;
  // One selected shape has nothing to arrange against, so the layout covers the page.
  const picked: any[] = target.getSelectionCells();
  const selection = picked.filter((cell) => model.isVertex(cell)).length > 1 ? picked : [];
  const selected = new Set(selection);
  const parents: any[] = selection.length
    ? Array.from(new Set(model.getTopmostCells(selection).map((cell: any) => model.getParent(cell))))
    : model.getChildren(model.getRoot()) ?? [];

  const inSelection = (cell: any): boolean => {
    if (!selected.size) return true;
    for (let parent = cell; parent; parent = model.getParent(parent)) {
      if (selected.has(parent)) return true;
    }
    return false;
  };
  const cellFilter = (cell: any): boolean => {
    if (target.isCellLocked(cell)) return false;
    if (inSelection(cell)) return true;
    if (!model.isEdge(cell)) return false;
    const source = model.getTerminal(cell, true);
    const end = model.getTerminal(cell, false);
    return source && end && inSelection(source) && inSelection(end);
  };

  for (const parent of parents) {
    if (!parent || !target.isCellVisible(parent) || !model.getChildVertices(parent).some(cellFilter)) continue;
    if (kind === 'circle') {
      const circle = new mxCircleLayout(target);
      const ignoreVertex = circle.isVertexIgnored.bind(circle);
      const ignoreEdge = circle.isEdgeIgnored.bind(circle);
      circle.isVertexIgnored = (cell: any) => !cellFilter(cell) || ignoreVertex(cell);
      circle.isEdgeIgnored = (cell: any) => !cellFilter(cell) || ignoreEdge(cell);
      circle.execute(parent);
    } else {
      const elk = g.ElkLayout;
      const preset = kind.startsWith('elk-')
        ? { algorithm: kind.slice(4), options: null }
        : elk.MENU_PRESETS[layoutPresets[kind as keyof typeof layoutPresets]];
      const layout = new elk(target, preset.algorithm, preset.options, { cellFilter, preserveOrigin: true });
      const direction = preset.options?.['elk.direction'];
      if (direction) Graph.addDirectionSides?.(layout, direction);
      layout.executeSync(parent);
    }
  }
}

async function layout(kind: LayoutKind, apply: boolean): Promise<{ svg?: string }> {
  if (kind !== 'circle') await loadExtensions(ui, 'core');
  if (apply && !graph.isEnabled()) throw new Error('The diagram is read-only.');
  try {
    if (apply) {
      ui.executeLayout(() => arrange(graph, kind), false);
      return {};
    }

    const div = document.createElement('div');
    div.style.cssText = 'position:absolute;left:-9999px;top:0;width:1px;height:1px;overflow:hidden;visibility:hidden';
    document.body.appendChild(div);
    let copy: any;
    try {
      const node = new mxCodec().encode(graph.model);
      const model = new mxCodec(node.ownerDocument).decode(node, new mxGraphModel());
      copy = new Graph(div, model, null, graph.getStylesheet());
      copy.setSelectionCells(graph.getSelectionCells().map((cell: any) => model.getCell(cell.getId())));
      arrange(copy, kind);
      const dark = Editor.isDarkMode();
      const svg = copy.getSvg(null, 1, 12, false, null, true, true, null, null, false, false, dark ? 'dark' : 'light');
      const root = document.documentElement.style;
      for (const v of ['--ge-dark-color', '--ge-light-color']) svg.style.setProperty(v, root.getPropertyValue(v));
      return { svg: mxUtils.getXml(svg) };
    } finally {
      copy?.destroy();
      div.remove();
    }
  } catch (cause) {
    throw new Error(apply ? 'Could not apply the layout.' : 'Could not preview the layout.', { cause });
  }
}

async function tidyUp(): Promise<void> {
  if (!graph.isEnabled()) throw new Error('The diagram is read-only.');
  await loadExtensions(ui, 'core');
  if (typeof g.TidyWindow?.show !== 'function') throw new Error('Tidy up is unavailable.');
  const proto = g.TidyWindow.prototype;
  if (!proto.tesseraInsets) {
    // Stock places the window against the frame's edges; the app's toolbar and zoom controls float there.
    const place = proto.updatePosition;
    proto.updatePosition = function (this: { container?: HTMLElement }) {
      place.call(this);
      const s = this.container?.style;
      if (!s) return;
      for (const side of ['top', 'right', 'bottom'] as const) s[side] = `${(parseFloat(s[side]) || 0) + insets[side]}px`;
    };
    proto.tesseraInsets = true;
  }
  if (graph.isEditing()) graph.stopEditing(false);
  g.TidyWindow.show(ui, 'tidy');
}

async function route(mode: Parameters<BridgeApi['route']>[0]): Promise<void> {
  if (!graph.isEnabled()) throw new Error('The diagram is read-only.');
  if (mode === 'around-shapes') {
    await loadExtensions(ui, 'core');
    const routing = g.LibavoidRouting;
    if (!routing?.run || !await g.__libavoidReady) throw new Error('Routing around shapes is unavailable.');
    if (!graph.isEnabled()) throw new Error('The diagram is read-only.');
    await new Promise<void>((resolve, reject) => {
      const failure = () => reject(new Error('Could not route the connectors around shapes.'));
      // The menu variant can configure a container or show a stock dialog.
      const oneShot = Object.assign(Object.create(ui), {
        applyLayoutToSelectedContainers: () => false,
        executeLayout: (run: () => void, animate: boolean, done: () => void) => {
          ui.executeLayout(run, animate);
          done();
        },
        handleError: failure,
        spinner: null,
      });
      routing.run(oneShot, null, (ok: boolean) => ok && g.Avoid ? resolve() : failure());
    });
    return;
  }

  const model = graph.model;
  const selection: any[] = graph.getSelectionCells();
  const selected = selection.filter((cell) => model.isEdge(cell));
  const edges = graph.getEditableCells(selected.length ? selected : Object.values(model.cells ?? {}).filter((cell) => model.isEdge(cell)));
  if (!edges.length) return;

  model.beginUpdate();
  try {
    // The stock action reads the selection. Restore it before the edit is published.
    graph.setSelectionCells(edges);
    ui.actions.get('clearWaypoints').funct();
    graph.setCellStyles(mxConstants.STYLE_EDGE, 'orthogonalEdgeStyle', edges);
    graph.setCellStyles(mxConstants.STYLE_NOEDGESTYLE, null, edges);
    graph.setCellStyles(mxConstants.STYLE_CURVED, '0', edges);
    const autoEdges = edges.filter((edge: any) => String(graph.getCellStyle(edge).libavoidRouting) === '1');
    if (autoEdges.length) graph.setCellStyles('libavoidRouting', '0', autoEdges);
  } finally {
    graph.setSelectionCells(selection);
    model.endUpdate();
  }
}

// ---------------------------------------------------------------- library

interface HarvestPalette { id: string; title: string; init: ((div: HTMLElement) => void) | null; entries: LibraryEntry[] | null }
let palettes: HarvestPalette[] | null = null;

function harvestPalettes(): HarvestPalette[] {
  if (palettes) return palettes;
  const out: HarvestPalette[] = [];
  const sb = ui.sidebar;
  const addPalette = Sidebar.prototype.addPalette;
  sb.addPalette = function (id: string, title: string, _expanded: boolean, onInit: (div: HTMLElement) => void) {
    if (id === 'search' || id === '.scratchpad') return document.createElement('div');
    const div = document.createElement('div');
    out.push({ id, title, init: onInit, entries: null });
    return div;
  };
  // Stencil sets then load when a palette opens, not all at once here.
  sb.addStencilsToIndex = false;
  sb.setDeferredPaletteSize = () => {};
  sb.applyPaletteOrder = () => {};
  sb.showPalettes = () => {};
  try {
    sb.updateEntries?.();
    sb.shapetags ??= {};
    sb.initPalettes();
  } finally {
    sb.addPalette = addPalette;
  }
  palettes = out;
  return out;
}

function paletteEntries(p: HarvestPalette): LibraryEntry[] {
  if (p.entries) return p.entries;
  const sb = ui.sidebar;
  const entries: LibraryEntry[] = [];
  const createItem = sb.createItem;
  sb.createItem = (cells: any[], title: string, _showLabel: boolean, _showTitle: boolean, width: number, height: number) => {
    const a = document.createElement('a');
    try {
      const xml = mxUtils.getXml(graph.encodeCells(cells));
      const edge = cells.length === 1 && cells[0].edge;
      entries.push({ id: `${p.id}:${entries.length}`, title: typeof title === 'string' ? title : '', tags: '', xml, width: Number(width) || 0, height: Number(height) || 0, edge: !!edge });
    } catch {
      // A shape that cannot be encoded is left out of the library.
    }
    return a;
  };
  const div = document.createElement('div');
  // Bundled stencils load on a timer when asked asynchronously; the sync path reads the same data.
  const loadSet = mxStencilRegistry.loadStencilSet;
  mxStencilRegistry.loadStencilSet = (file: string, post: unknown, force: boolean) => loadSet.call(mxStencilRegistry, file, post, force, false);
  try {
    p.init?.(div);
  } catch (err) {
    console.warn('palette failed', p.id, err);
  } finally {
    sb.createItem = createItem;
    mxStencilRegistry.loadStencilSet = loadSet;
  }
  p.entries = entries;
  return entries;
}

function library(): LibraryPalette[] {
  return harvestPalettes().map((p) => ({ id: p.id, title: p.title, entries: [] }));
}

/** The stock library groups ("Software", "Networking" and so on) by palette id. */
function libraryGroups(): { title: string; ids: string[] }[] {
  harvestPalettes();
  const entries: any[] = ui.sidebar.entries ?? [];
  return entries.map((g) => ({ title: String(g.title ?? ''), ids: (g.entries ?? []).map((e: any) => String(e.id)) }));
}

function libraryEntries(id: string): LibraryEntry[] {
  const p = harvestPalettes().find((x) => x.id === id);
  return p ? paletteEntries(p) : [];
}

function librarySearch(query: string, limit: number): LibraryEntry[] {
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!terms.length) return [];
  const out: { e: LibraryEntry; score: number }[] = [];
  for (const p of harvestPalettes()) {
    const pt = p.title.toLowerCase();
    for (const e of paletteEntries(p)) {
      const t = e.title.toLowerCase();
      let score = 0;
      for (const term of terms) {
        if (t.startsWith(term)) score += 3;
        else if (t.includes(term)) score += 2;
        else if (pt.includes(term)) score += 1;
        else {
          score = -1;
          break;
        }
      }
      if (score > 0) out.push({ e, score });
    }
  }
  out.sort((a, b) => b.score - a.score || a.e.title.length - b.e.title.length);
  return out.slice(0, limit).map((x) => x.e);
}

let thumbGraph: any = null;
function preview(entries: LibraryEntry[], size: number, dark = false): string[] {
  if (!thumbGraph) {
    const div = document.createElement('div');
    div.style.cssText = 'position:absolute;left:-9999px;top:0;width:1px;height:1px;overflow:hidden;visibility:hidden';
    document.body.appendChild(div);
    thumbGraph = new Graph(div, null, null, graph.getStylesheet());
    thumbGraph.resetViewOnRootChange = false;
    thumbGraph.setEnabled(false);
  }
  return entries.map((entry) => {
    try {
      const cells = decodeCells(entry.xml);
      thumbGraph.model.clear();
      thumbGraph.addCells(cells);
      // Cropped to the shapes; the bounds are the drawing's, not the hidden one-pixel container's.
      const svg = thumbGraph.getSvg(null, 1, 2, false, null, true, true, null, null, false, null, dark ? 'dark' : 'light');
      // Shapes without colors of their own use these variables, which an image cannot inherit.
      const root = document.documentElement.style;
      for (const v of ['--ge-dark-color', '--ge-light-color']) if (root.getPropertyValue(v)) svg.style.setProperty(v, root.getPropertyValue(v));
      if (dark && root.getPropertyValue('--dg-text')) svg.style.setProperty('--ge-light-color', root.getPropertyValue('--dg-text'));
      // Shapes shrink about threefold here; outlines keep one screen pixel so they stay visible.
      const keep = document.createElementNS('http://www.w3.org/2000/svg', 'style');
      keep.textContent = '*{vector-effect:non-scaling-stroke}';
      svg.insertBefore(keep, svg.firstChild);
      const w = parseFloat(svg.getAttribute('width') ?? '') || 1;
      const h = parseFloat(svg.getAttribute('height') ?? '') || 1;
      svg.setAttribute('viewBox', `0 0 ${w} ${h}`);
      svg.setAttribute('width', String(size));
      svg.setAttribute('height', String(size));
      svg.setAttribute('preserveAspectRatio', 'xMidYMid meet');
      return mxUtils.getXml(svg);
    } catch {
      return '';
    }
  });
}

// ---------------------------------------------------------------- pages and layers

function pageOp(op: string, index: number, value?: string | number): void {
  const pages: any[] = ui.pages ?? [];
  const page = pages[index];
  switch (op) {
    case 'select':
      if (page && page !== ui.currentPage) ui.selectPage(page);
      break;
    case 'add': {
      const p = ui.insertPage(null, index >= 0 ? index : pages.length);
      if (typeof value === 'string' && value) ui.editor.graph.model.execute(new g.RenamePage(ui, p, value));
      break;
    }
    case 'rename':
      if (page && typeof value === 'string' && value.trim()) ui.editor.graph.model.execute(new g.RenamePage(ui, page, value.trim()));
      break;
    case 'remove':
      if (page && pages.length > 1) ui.removePage(page);
      break;
    case 'duplicate':
      if (page) ui.duplicatePage(page, typeof value === 'string' ? value : `${page.getName()} copy`);
      break;
    case 'move':
      if (typeof value === 'number') ui.movePage(index, value);
      break;
  }
  emitPages();
}

function layerOp(op: string, id: string, value?: string | number | boolean): void {
  const model = graph.model;
  const layer = model.getCell(id);
  switch (op) {
    case 'select':
      if (layer) graph.setDefaultParent(layer);
      break;
    case 'add': {
      model.beginUpdate();
      try {
        const cell = graph.addCell(new mxCell(typeof value === 'string' ? value : `Layer ${model.getChildCount(model.getRoot()) + 1}`), model.getRoot());
        graph.setDefaultParent(cell);
      } finally {
        model.endUpdate();
      }
      break;
    }
    case 'rename':
      if (layer && typeof value === 'string') model.setValue(layer, value);
      break;
    case 'remove':
      if (layer && model.getChildCount(model.getRoot()) > 1) {
        graph.removeCells([layer]);
        graph.setDefaultParent(null);
      }
      break;
    case 'visible':
      if (layer) model.setVisible(layer, !!value);
      break;
    case 'lock':
      if (layer) graph.setCellStyles('locked', value ? '1' : null, [layer]);
      break;
    case 'move':
      // value is a step: +1 moves the layer up (drawn later), -1 down.
      if (layer && typeof value === 'number') {
        const root = model.getRoot();
        const to = Math.max(0, Math.min(model.getChildCount(root) - 1, root.getIndex(layer) + value));
        model.add(root, layer, to);
      }
      break;
    case 'moveSelection':
      if (layer) graph.moveCells(graph.getSelectionCells(), 0, 0, false, layer);
      break;
  }
  emitLayers();
}

// ---------------------------------------------------------------- find

let findState: { query: string; cells: any[]; index: number } | null = null;
function find(query: string, opts: { regex?: boolean; caseSensitive?: boolean; step?: 1 | -1 }) {
  if (!query) {
    findState = null;
    graph.clearSelection();
    return { total: 0, index: -1 };
  }
  const key = `${query}\u0000${opts.regex}\u0000${opts.caseSensitive}`;
  if (!findState || findState.query !== key) {
    let re: RegExp;
    try {
      re = opts.regex ? new RegExp(query, opts.caseSensitive ? '' : 'i') : new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), opts.caseSensitive ? '' : 'i');
    } catch {
      return { total: 0, index: -1 };
    }
    const cells: any[] = [];
    const model = graph.model;
    const visit = (cell: any) => {
      if (cell !== model.root && !model.isLayer?.(cell) && labelMatches(graph, cell, re)) cells.push(cell);
      for (let i = 0; i < model.getChildCount(cell); i++) visit(model.getChildAt(cell, i));
    };
    visit(model.getRoot());
    findState = { query: key, cells, index: -1 };
  }
  const s = findState;
  if (!s.cells.length) return { total: 0, index: -1 };
  s.index = (s.index + (opts.step ?? 1) + s.cells.length) % s.cells.length;
  const cell = s.cells[s.index];
  graph.setSelectionCell(cell);
  graph.scrollCellToVisible(cell, true);
  return { total: s.cells.length, index: s.index };
}

// ---------------------------------------------------------------- export

function exportDiagram(opts: ExportOptions): string {
  if (opts.format === 'xml') return getXml();
  const restorePage = selectPageFor(opts.page);
  try {
    if (opts.format === 'svg') return exportSvg(opts);
    throw new Error('Use exportPng for PNG');
  } finally {
    restorePage();
  }
}

function withTheme<T>(theme: ExportOptions['theme'], fn: () => T): T {
  const was = Editor.isDarkMode();
  const want = theme === 'dark' ? true : theme === 'light' ? false : was;
  if (want !== was) ui.setDarkMode(want);
  try {
    return fn();
  } finally {
    if (want !== was) ui.setDarkMode(was);
  }
}

/** The diagram copy an editable export carries: only the selected shapes for a selection export. */
function embeddedXml(opts: ExportOptions): string {
  return ui.getFileData(true, null, null, null, !(opts.selection && !graph.isSelectionEmpty()), false, null, true, null, false);
}

function exportSvg(opts: ExportOptions): string {
  return withTheme(opts.theme, () => {
    const bg = opts.transparent ? null : graph.background && graph.background !== mxConstants.NONE ? graph.background : (Editor.isDarkMode() ? '#121212' : '#ffffff');
    // A selection export draws only the selected cells (ignoreSelection false), not just embeds them.
    const selection = !!opts.selection && !graph.isSelectionEmpty();
    const svg = graph.getSvg(bg, opts.scale ?? 1, opts.border ?? 10, !selection, null, !selection, true, null, null, false, null, Editor.isDarkMode() ? 'dark' : 'light');
    if (selection) {
      // getSvg leaves an empty group per unselected cell, which would still name it.
      const keep = new Set(graph.getSelectionCells().map((c: { id: string }) => String(c.id)));
      for (const g of Array.from(svg.querySelectorAll('g[data-cell-id]')) as Element[]) {
        if (!keep.has(g.getAttribute('data-cell-id') ?? '') && !g.querySelector('[data-cell-id]') && !g.childElementCount) g.remove();
      }
    }
    if (opts.embed) svg.setAttribute('content', embeddedXml(opts));
    return '<?xml version="1.0" encoding="UTF-8"?>\n' + mxUtils.getXml(svg);
  });
}

async function exportPng(opts: ExportOptions): Promise<string> {
  const restorePage = selectPageFor(opts.page);
  try {
    return await withTheme(opts.theme, () => new Promise<string>((resolve, reject) => {
      const bg = opts.transparent ? null : graph.background && graph.background !== mxConstants.NONE ? graph.background : (Editor.isDarkMode() ? '#121212' : '#ffffff');
      ui.exportToCanvas((canvas: HTMLCanvasElement) => {
        try {
          let data = canvas.toDataURL('image/png');
          if (opts.embed) data = Editor.writeGraphModelToPng(data, 'tEXt', 'mxfile', encodeURIComponent(embeddedXml(opts)));
          resolve(data);
        } catch (err) {
          reject(err);
        }
        // ignoreSelection false draws only the selected cells for a selection export.
      }, null, null, bg, (err: unknown) => reject(err instanceof Error ? err : new Error(String(err))), null, !(opts.selection && !graph.isSelectionEmpty()), opts.scale ?? 1, opts.transparent, false, null, null, opts.border ?? 10, !opts.selection);
    }));
  } finally {
    restorePage();
  }
}

export interface ExportLink { x: number; y: number; width: number; height: number; href: string }

/** Web and mail links of the shapes in an exportPng image, in that image's pixels. */
function exportLinks(opts: ExportOptions): ExportLink[] {
  const restorePage = selectPageFor(opts.page);
  try {
    const view = graph.view;
    const vs = view.scale;
    const scale = opts.scale ?? 1;
    // exportToCanvas scales the border with the image.
    const border = (opts.border ?? 10) * scale;
    const selected = opts.selection && !graph.isSelectionEmpty();
    const bounds = selected ? graph.getBoundingBox(graph.getSelectionCells()) : graph.getGraphBounds();
    if (!bounds) return [];
    const model = graph.model;
    const imageW = (bounds.width / vs) * scale + 2 * border;
    const imageH = (bounds.height / vs) * scale + 2 * border;
    const shown = (cell: any) => {
      for (let c = cell; c && c !== model.root; c = model.getParent(c)) if (!model.isVisible(c)) return false;
      return true;
    };
    const links: ExportLink[] = [];
    const visit = (cell: any) => {
      const href = graph.getLinkForCell(cell);
      const state = view.getState(cell);
      if (href && /^(https?:|mailto:)/i.test(href) && state && shown(cell)) {
        const link = {
          x: ((state.x - bounds.x) / vs) * scale + border,
          y: ((state.y - bounds.y) / vs) * scale + border,
          width: (state.width / vs) * scale,
          height: (state.height / vs) * scale,
          href,
        };
        if (link.x >= -1 && link.y >= -1 && link.x + link.width <= imageW + 1 && link.y + link.height <= imageH + 1) links.push(link);
      }
      for (let i = 0; i < model.getChildCount(cell); i++) visit(model.getChildAt(cell, i));
    };
    // A selection export holds only the selected shapes and what they contain.
    for (const root of selected ? graph.getSelectionCells() : [model.getRoot()]) visit(root);
    return links;
  } finally {
    restorePage();
  }
}

/** Renders a diagram that is not the one being edited, for note embeds. */
function renderSvg(xml: string, opts: { page?: string | number; dark: boolean; maxSize?: number }) {
  const node = mxUtils.parseXml(xml).documentElement;
  const file = ui.editor.extractGraphModel(node, true) ?? node;
  const diagrams = file.nodeName === 'mxfile' ? Array.from(file.getElementsByTagName('diagram')) as Element[] : [];
  const pages = diagrams.map((d, i) => ({ id: d.getAttribute('id') ?? String(i), name: d.getAttribute('name') ?? `Page ${i + 1}` }));
  let idx = 0;
  if (typeof opts.page === 'number') idx = opts.page;
  else if (typeof opts.page === 'string') idx = Math.max(0, pages.findIndex((p) => p.name === opts.page || p.id === opts.page));
  // With allowMxFile false the engine parses the page (inline or compressed) into its mxGraphModel.
  const modelNode = diagrams.length ? ui.editor.extractGraphModel(diagrams[Math.min(idx, diagrams.length - 1)], false) : file;
  const was = Editor.isDarkMode();
  if (was !== opts.dark) Editor.darkMode = opts.dark;
  const div = document.createElement('div');
  div.style.cssText = 'position:absolute;left:-9999px;top:0;width:1px;height:1px;overflow:hidden;visibility:hidden';
  document.body.appendChild(div);
  try {
    const tmp = new Graph(div, null, null, graph.getStylesheet());
    tmp.setEnabled(false);
    if (modelNode) new mxCodec(modelNode.ownerDocument).decode(modelNode, tmp.getModel());
    const bg = modelNode?.getAttribute?.('background');
    const svg = tmp.getSvg(bg && bg !== 'none' ? bg : null, 1, 4, false, null, true, true, null, null, false, null, opts.dark ? 'dark' : 'light');
    const vars = document.documentElement.style;
    for (const v of ['--ge-dark-color', '--ge-light-color']) if (vars.getPropertyValue(v)) svg.style.setProperty(v, vars.getPropertyValue(v));
    const w = parseFloat(svg.getAttribute('width') ?? '') || 1;
    const h = parseFloat(svg.getAttribute('height') ?? '') || 1;
    svg.setAttribute('viewBox', `0 0 ${w} ${h}`);
    tmp.destroy();
    return { svg: '<?xml version="1.0" encoding="UTF-8"?>\n' + mxUtils.getXml(svg), width: w, height: h, pages };
  } finally {
    div.remove();
    Editor.darkMode = was;
  }
}

// ---------------------------------------------------------------- misc operations

function zoom(op: string, value?: number): number {
  // A Ctrl+wheel zoom applies its steps after a delay; a zoom the user asks for since then wins.
  (graph as unknown as { cumulativeZoomFactor: number }).cumulativeZoomFactor = 1;
  switch (op) {
    case 'in': graph.zoomIn(); break;
    case 'out': graph.zoomOut(); break;
    case 'reset': graph.zoomTo(1); break;
    case 'fit': fitWindow(); break;
    case 'selection':
      if (!graph.isSelectionEmpty()) fitBounds(graph.getBoundingBox(graph.getSelectionCells()), 4);
      break;
    case 'set': if (value) graph.zoomTo(Math.max(0.05, Math.min(16, value))); break;
  }
  return graph.view.scale;
}

function action(name: string): boolean {
  // The stock toolbar keeps the undo flags current; without it the undo manager is asked directly.
  if (name === 'undo' || name === 'redo') {
    const um = ui.editor.undoManager;
    if (graph.isEditing()) graph.stopEditing(false);
    if (name === 'undo' ? !um.canUndo() : !um.canRedo()) return false;
    if (name === 'undo') ui.undo();
    else ui.redo();
    return true;
  }
  ui.updateActionStates?.();
  const a = ui.actions.get(name);
  if (!a || !a.isEnabled()) return false;
  a.funct();
  return true;
}

function actionState(names: string[]) {
  ui.updateActionStates?.();
  const out: Record<string, { enabled: boolean; selected?: boolean }> = {};
  for (const n of names) {
    const a = ui.actions.get(n);
    out[n] = { enabled: !!a?.isEnabled(), selected: a?.selectedCallback ? !!a.isSelected() : undefined };
  }
  return out;
}

function connect(direction: 'up' | 'down' | 'left' | 'right', entry?: LibraryEntry | null): void {
  const cell = graph.getSelectionCell();
  if (!cell || !graph.model.isVertex(cell)) return;
  const dirs = { up: mxConstants.DIRECTION_NORTH, down: mxConstants.DIRECTION_SOUTH, left: mxConstants.DIRECTION_WEST, right: mxConstants.DIRECTION_EAST };
  const target = entry ? decodeCells(entry.xml)[0] : null;
  const cells = graph.connectVertex(cell, dirs[direction], graph.defaultEdgeLength, null, false, false, null, null, target);
  if (cells?.length) graph.setSelectionCell(cells[cells.length - 1]);
}

let tool = 'select';
function setTool(next: string): void {
  tool = next;
  graph.panningHandler.useLeftButtonForPanning = next === 'pan';
  graph.setPanning(true);
  graph.container.style.cursor = next === 'pan' ? 'grab' : '';
  graph.graphHandler.setEnabled?.(next !== 'pan');
  graph.connectionHandler.setEnabled(next !== 'pan');
  graph.setCellsSelectable?.(true);
  emit('tool', { tool });
}

let painter: string | null = null;
function formatPainter(on: boolean): void {
  if (!on) {
    painter = null;
    emit('painter', { active: false });
    return;
  }
  const cell = graph.getSelectionCell();
  if (!cell) return;
  painter = graph.model.getStyle(cell);
  emit('painter', { active: true });
}

function minimap(width: number, height: number): string {
  // The outline is a second rendering of the whole graph that repaints on every change, so it
  // exists only while shown.
  if (!width) {
    if (outline) {
      const div = outline.container as HTMLElement;
      outline.destroy();
      div.remove();
      outline = null;
    }
    return '';
  }
  if (!outline) {
    const div = document.createElement('div');
    div.className = 'dg-minimap';
    document.body.appendChild(div);
    div.style.width = `${width}px`;
    div.style.height = `${height}px`;
    outline = new mxOutline(graph, div);
    outline.border = 8;
  }
  const div = outline.container as HTMLElement;
  div.style.width = `${width}px`;
  div.style.height = `${height}px`;
  outline.update?.(true);
  return '';
}

function align(mode: string): void {
  const cells = graph.getSelectionCells();
  if (!cells.length) return;
  const map: Record<string, string> = { left: mxConstants.ALIGN_LEFT, center: mxConstants.ALIGN_CENTER, right: mxConstants.ALIGN_RIGHT, top: mxConstants.ALIGN_TOP, middle: mxConstants.ALIGN_MIDDLE, bottom: mxConstants.ALIGN_BOTTOM };
  graph.alignCells(map[mode] ?? mode);
}

// ---------------------------------------------------------------- calls

const api: BridgeApi = {
  load,
  getXml,
  inputAge: () => performance.now() - lastInput,
  isModified: () => ui.editor.undoManager.indexOfNextAdd > 0,
  action,
  actionState,
  setStyle: (key, value) => setStyles({ [key]: value }),
  setStyles,
  toggleFontStyle: (flag) => toggleFontFlag(graph, flag),
  flip: (axis) => {
    const cells = graph.getEditableCells?.(graph.getSelectionCells()) ?? graph.getSelectionCells();
    if (cells.length) graph.toggleCellStyles(axis === 'h' ? 'flipH' : 'flipV', false, cells);
  },
  parallels: () => {
    const model = graph.getModel();
    model.beginUpdate();
    try {
      new (window as any).mxParallelEdgeLayout(graph).execute(graph.getDefaultParent());
    } finally {
      model.endUpdate();
    }
  },
  presentation,
  setInflateLimit,
  setLink: (link) => {
    const cell = graph.getSelectionCell();
    if (cell) graph.setLinkForCell(cell, link && link.length ? link : null);
  },
  setLabel: (label) => {
    const cell = graph.getSelectionCell();
    if (cell) graph.labelChanged(cell, label);
  },
  insert,
  loadExtensions: (which) => loadExtensions(ui, which),
  importForeign: (kind, name, data) => importForeign(ui, kind, name, data),
  insertXml,
  insertMermaid: async (text) => insertXml(await parseMermaid(ui, text)),
  layout,
  route,
  tidyUp,
  setDefaultStyles: (vertex, edge) => {
    graph.currentVertexStyle = { ...vertex };
    graph.currentEdgeStyle = { ...edge };
  },
  insertTable: (rows, cols, at) => {
    const table = graph.createTable(rows, cols, 240, 120, null, null, 'shape=table;startSize=0;container=1;collapsible=0;childLayout=tableLayout;', null, null);
    insert({ id: 'table', title: 'Table', tags: '', width: 240, height: 120, xml: mxUtils.getXml(graph.encodeCells([table])) }, at);
  },
  editLabel: () => {
    const cell = graph.getSelectionCell();
    if (cell) graph.startEditingAtCell(cell);
  },
  insertText: (at) => insert({ id: 'text', title: 'Text', tags: '', width: 60, height: 30, xml: textEntryXml() }, at),
  connect,
  setTool,
  zoom,
  pages: pageList,
  page: pageOp,
  layers: layerList,
  layer: layerOp,
  library,
  libraryGroups,
  libraryEntries,
  librarySearch,
  preview,
  find,
  exportDiagram,
  exportPages: (opts) => (ui.pages ?? [null]).map((_: unknown, i: number) => exportDiagram({ ...opts, page: i })),
  renderSvg,
  copyStyle: () => action('copyStyle'),
  pasteStyle: () => action('pasteStyle'),
  formatPainter,
  align,
  distribute: (horizontal) => graph.distributeCells(horizontal),
  minimap,
  scrollTo: (x, y) => {
    graph.container.scrollLeft = x;
    graph.container.scrollTop = y;
  },
  setTheme: applyTheme,
  replace: (query, replacement, opts) => {
    // The matches find cached no longer describe the labels.
    findState = null;
    return replaceLabels(graph, query, replacement, opts);
  },
  setInsets: (next) => {
    insets = { left: Math.max(0, next.left | 0), right: Math.max(0, next.right | 0), top: Math.max(0, next.top | 0), bottom: Math.max(0, next.bottom | 0) };
  },
  addFonts,
  setResources: (text) => {
    if (typeof text === 'string' && text.length < 2_000_000) mxResources.parse(text);
  },
  setClaimedKeys: (keys, pending) => {
    claimed = new Set(keys);
    pendingChord = pending;
  },
  openStockDialog: (name) => action(name),
  focus: () => graph.container.focus(),
  marks: setMarks,
  mermaid: (selectionOnly) => mermaidInput(graph, selectionOnly),
  reveal,
  setView,
  view: () => ({ scale: graph.view.scale, tx: graph.view.translate.x, ty: graph.view.translate.y, sx: graph.container.scrollLeft, sy: graph.container.scrollTop }),
  // Resolves asynchronously; the reply carries the data URL.
  exportPng: exportPng as unknown as BridgeApi['exportPng'],
  exportLinks,
  ...areaApis,
};

function textEntryXml(): string {
  const cell = new mxCell('Text', new mxGeometry(0, 0, 60, 30), 'text;html=1;align=center;verticalAlign=middle;whiteSpace=wrap;rounded=0;');
  cell.vertex = true;
  return mxUtils.getXml(graph.encodeCells([cell]));
}

async function onCall(msg: Call): Promise<void> {
  try {
    const fn = (api as any)[msg.method] as ((...args: unknown[]) => unknown) | undefined;
    if (!fn) throw new Error(`unknown method ${msg.method}`);
    const value = await fn(...msg.args);
    ctx.port?.postMessage({ t: 'reply', id: msg.id, ok: true, value });
  } catch (err) {
    ctx.port?.postMessage({ t: 'reply', id: msg.id, ok: false, error: err instanceof Error ? err.message : String(err) });
  }
}

// Format painter: the next click on a cell takes the copied style.
function installPainter(): void {
  graph.addListener(mxEvent.CLICK, (_s: unknown, evt: any) => {
    if (painter === null) return;
    const cell = evt.getProperty('cell');
    if (!cell) return;
    graph.model.setStyle(cell, painter);
    painter = null;
    emit('painter', { active: false });
  });
}


// ---------------------------------------------------------------- marks and reveal

/*
 * Marks and the reveal flash are view-only: highlights and overlays live in the view's overlay
 * pane, never in the model, so they leave the file, its modified state and undo history alone.
 */
let markHighlights: any[] = [];
let markedCells: any[] = [];
let currentMarks: Mark[] = [];

function badgeImage(sign: string, color: string): any {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"><circle cx="8" cy="8" r="7.5" fill="${color}"/><text x="8" y="12" font-size="12" font-family="sans-serif" font-weight="700" text-anchor="middle" fill="#fff">${sign}</text></svg>`;
  return new mxImage('data:image/svg+xml,' + encodeURIComponent(svg), 16, 16);
}

function clearMarks(): void {
  for (const h of markHighlights) h.destroy();
  markHighlights = [];
  for (const c of markedCells) graph.removeCellOverlays(c);
  markedCells = [];
}

function drawMarks(): void {
  clearMarks();
  const signs = { added: '+', removed: '−', changed: '~' } as const;
  for (const m of currentMarks) {
    const cell = graph.model.getCell(m.id);
    if (!cell) continue;
    const h = new mxCellHighlight(graph, m.color, 3, false);
    h.highlight(graph.view.getState(cell));
    markHighlights.push(h);
    const o = new mxCellOverlay(badgeImage(signs[m.kind], m.color), signs[m.kind] === '~' ? 'Changed' : m.kind === 'added' ? 'Added' : 'Removed', mxConstants.ALIGN_LEFT, mxConstants.ALIGN_TOP);
    o.cursor = 'default';
    graph.addCellOverlay(cell, o);
    markedCells.push(cell);
  }
}

function setMarks(marks: Mark[]): void {
  currentMarks = marks;
  drawMarks();
}

function flash(cell: any): void {
  const h = new mxCellHighlight(graph, readAccent(), 4, false);
  h.highlight(graph.view.getState(cell));
  setTimeout(() => h.destroy(), 1100);
}

function readAccent(): string {
  return getComputedStyle(document.documentElement).getPropertyValue('--dg-accent').trim() || '#3b82f6';
}

function labelOf(cell: any): string {
  const v = graph.convertValueToString(cell) ?? '';
  return String(v).replace(/<br\s*\/?>/gi, ' ').replace(/<[^>]*>/g, '').replace(/&nbsp;/g, ' ').trim();
}

/** Opens a page and centers a cell without changing the model; see `RevealResult`. */
function reveal(cellId: string, page?: { id?: string; index?: number }, opts: { select?: boolean; flash?: boolean } = {}): RevealResult {
  const pages: any[] = ui.pages ?? [];
  let target = -1;
  if (page?.id) target = pages.findIndex((p) => p.getId() === page.id);
  if (target < 0 && typeof page?.index === 'number' && page.index < pages.length) target = page.index;
  const pageMissing = !!page && (page.id !== undefined || page.index !== undefined) && target < 0;
  if (target < 0) target = Math.max(0, pages.indexOf(ui.currentPage));
  if (pages[target] && pages[target] !== ui.currentPage) ui.selectPage(pages[target], true);
  if (pageMissing) return { status: 'missing' };
  const cell = graph.model.getCell(cellId);
  if (!cell) return { status: 'missing' };
  const model = graph.model;
  // The layer is the ancestor whose parent is the root.
  let layer = cell;
  while (layer && model.getParent(layer) && model.getParent(layer) !== model.getRoot()) layer = model.getParent(layer);
  if (layer && layer !== cell && !model.isVisible(layer)) return { status: 'hidden-layer', layer: labelOf(layer) || 'Unnamed layer' };
  let shown = cell;
  let group: any = null;
  for (let a = model.getParent(cell); a && a !== layer; a = model.getParent(a)) {
    if (graph.isCellCollapsed(a)) {
      shown = a;
      group = a;
    }
  }
  if (opts.select !== false) graph.setSelectionCell(shown);
  graph.scrollCellToVisible(shown, true);
  if (opts.flash !== false) flash(shown);
  return group ? { status: 'collapsed', group: labelOf(group) || 'Unnamed group' } : { status: 'shown' };
}

function setView(scale: number, tx: number, ty: number, sx?: number, sy?: number): void {
  const v = graph.view;
  if (v.scale !== scale || v.translate.x !== tx || v.translate.y !== ty) v.scaleAndTranslate(scale, tx, ty);
  // Scroll last: the engine resizes the scroll area when the view changes.
  if (sx !== undefined) graph.container.scrollLeft = sx;
  if (sy !== undefined) graph.container.scrollTop = sy;
}

// ---------------------------------------------------------------- start

const t0 = performance.now();
function start(): void {
  harden();
  installInflateLimit();
  createEditor();
  installPainter();
  window.addEventListener('message', (ev) => {
    // The view sends the channel port once; later window messages are ignored.
    if (ev.source !== window.parent || ctx.port || !ev.data || ev.data.t !== 'connect' || !ev.ports[0]) return;
    const port = (ctx.port = ev.ports[0]);
    port.onmessage = (e) => {
      const m = e.data as Call;
      if (m && m.t === 'call') void onCall(m);
    };
    flushQueue();
    emit('ready', { boot: performance.now() - t0 });
  });
  window.parent.postMessage({ t: 'hello', version: String(mxClient?.VERSION ?? '') }, '*');
}

// Same rule as boot.ts: never start outside the app's sandboxed frame.
if (self.origin === 'null' && window.parent !== window) start();
void mxPoint;
void mxGraphHandler;
void mxCellRenderer;
void mxSvgCanvas2D;
