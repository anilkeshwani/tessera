import type { DiagramStyle, DiagramUnit, DocumentApi, PageSetup, ViewSettings } from '../protocolAreas';
import { diagramUnits, isDiagramColor, viewToggles } from '../viewSettings';
import { ctx, emit, requireEditable } from './ctx';

/* eslint-disable @typescript-eslint/no-explicit-any */
declare const Editor: any, Graph: any, mxConstants: any, mxRectangle: any, mxEventObject: any, mxUtils: any;

export const compression = { get: (): boolean => false, set: (_on: boolean) => {} };

const sizes = {
  width: [10, 100000],
  height: [10, 100000],
  gridSize: [1, 1000],
  pageScale: [0.05, 16],
} as const;
const pageFlags = ['pageView', 'grid', 'math', 'shadow'] as const;
const styleFlags = ['rounded', 'sketch', 'shadow'] as const;
let gridColor: string | null = null;
let pointUnit: 'px' | 'pt' = 'px';

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.getPrototypeOf(value) !== Object.prototype) {
    throw new Error('Expected a settings object.');
  }
  return value as Record<string, unknown>;
}

function checkBoolean(field: string, value: unknown): void {
  if (typeof value !== 'boolean') throw new Error(`Invalid ${field}.`);
}

function checkColor(field: string, value: unknown): void {
  if (value !== null && !isDiagramColor(value)) throw new Error(`Invalid ${field}.`);
}

function checkPageSetup(patch: Partial<PageSetup>): void {
  for (const [field, value] of Object.entries(record(patch))) {
    if (Object.hasOwn(sizes, field)) {
      const [min, max] = sizes[field as keyof typeof sizes];
      if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
        throw new Error(`Invalid ${field}. Enter a value from ${min} to ${max}.`);
      }
    } else if (pageFlags.includes(field as typeof pageFlags[number])) checkBoolean(field, value);
    else if (field === 'background' || field === 'gridColor') checkColor(field, value);
    else throw new Error('Unknown page setting.');
  }
}

function withinEdit(run: () => void): void {
  const { model } = ctx.graph;
  model.beginUpdate();
  try {
    run();
  } finally {
    model.endUpdate();
  }
}

function pageSetup(): PageSetup {
  const { graph, ui } = ctx;
  return {
    width: graph.pageFormat.width,
    height: graph.pageFormat.height,
    pageView: !!graph.pageVisible,
    background: graph.background == null || graph.background === mxConstants.NONE ? null : graph.background,
    grid: !!graph.isGridEnabled(),
    gridSize: graph.gridSize,
    gridColor,
    pageScale: graph.pageScale,
    math: !!(ui.isMathEnabled?.() ?? graph.mathEnabled),
    shadow: !!graph.shadowVisible,
  };
}

let themeGrid: string | null = null;

/** Applies the grid color: the diagram's own preference, else the theme's. `theme` updates the theme's. */
export function reapplyGridColor(theme?: string): void {
  if (theme !== undefined) themeGrid = theme;
  const { view } = ctx.graph;
  view.gridColor = gridColor ?? (themeGrid ? `light-dark(${themeGrid}, ${themeGrid})`
    : `light-dark(${view.defaultGridColor}, ${view.defaultDarkGridColor})`);
  view.validateBackground();
}

function setGridColor(value: string | null): void {
  gridColor = value?.toLowerCase() ?? null;
  reapplyGridColor();
}

type PaperState = {
  pageFormat: { x: number; y: number; width: number; height: number };
  pageVisible: boolean;
  background: string | null;
  gridEnabled: boolean;
  gridSize: number;
  pageScale: number;
  mathEnabled: boolean;
  shadowVisible: boolean;
};

function applyPaperState(next: Partial<PaperState>): void {
  const { graph, ui } = ctx;
  const saved = ui.editor.savedGraphState;
  if (next.pageFormat) ui.setPageFormat(next.pageFormat, true);
  // Stock's scale setter enables page boundaries as a side effect.
  if (next.pageScale !== undefined) {
    graph.pageScale = next.pageScale;
    ui.fireEvent(new mxEventObject('pageScaleChanged'));
  }
  if (next.pageVisible !== undefined) {
    if (saved?.page != null) saved.page = next.pageVisible ? '1' : '0';
    ui.setPageVisible(next.pageVisible);
  }
  if ('background' in next) ui.setBackgroundColor(next.background);
  if (next.gridEnabled !== undefined) {
    if (saved?.grid != null) saved.grid = next.gridEnabled ? '1' : '0';
    graph.setGridEnabled(next.gridEnabled);
    ui.fireEvent(new mxEventObject('gridEnabledChanged'));
  }
  if (next.gridSize !== undefined) graph.setGridSize(next.gridSize);
  if (next.mathEnabled !== undefined) ui.setMathEnabled(next.mathEnabled);
  if (next.shadowVisible !== undefined) graph.setShadowVisible(next.shadowVisible);
  graph.view.validateBackground();
  graph.sizeDidChange();
}

function setPageSetup(patch: Partial<PageSetup>): void {
  checkPageSetup(patch);
  const { graph, ui } = ctx;
  const { gridColor: newGridColor, ...paper } = patch;
  const current = pageSetup();
  const next: Partial<PaperState> = {};
  if ((paper.width ?? current.width) !== current.width || (paper.height ?? current.height) !== current.height) {
    next.pageFormat = new mxRectangle(graph.pageFormat.x, graph.pageFormat.y, paper.width ?? current.width, paper.height ?? current.height);
  }
  if (paper.background !== undefined) {
    const color = paper.background?.toLowerCase() ?? null;
    const background = color === 'none' ? null : color;
    if (background !== current.background) next.background = background;
  }
  if (paper.pageView !== undefined && paper.pageView !== current.pageView) next.pageVisible = paper.pageView;
  if (paper.grid !== undefined && paper.grid !== current.grid) next.gridEnabled = paper.grid;
  if (paper.gridSize !== undefined && paper.gridSize !== current.gridSize) next.gridSize = paper.gridSize;
  if (paper.pageScale !== undefined && paper.pageScale !== current.pageScale) next.pageScale = paper.pageScale;
  if (paper.math !== undefined && paper.math !== current.math) next.mathEnabled = paper.math;
  if (paper.shadow !== undefined && paper.shadow !== current.shadow) next.shadowVisible = paper.shadow;

  const keys = Object.keys(next) as (keyof PaperState)[];
  if (keys.length) {
    requireEditable();
    const page = ui.currentPage;
    let pending = next;
    withinEdit(() => graph.model.execute({
      execute() {
        const active = ui.currentPage === page;
        const state = active ? graph : page.viewState;
        const previous = Object.fromEntries(keys.map((key) => [key, state[key]]));
        if (active) applyPaperState(pending);
        else {
          Object.assign(state, pending);
          page.needsUpdate = true;
        }
        pending = previous;
      },
    }));
  }
  if (newGridColor !== undefined && newGridColor !== gridColor) setGridColor(newGridColor);
}

const unitNames: Record<DiagramUnit, string> = {
  px: 'POINTS', pt: 'POINTS', in: 'INCHES', mm: 'MILLIMETERS', cm: 'CENTIMETERS', m: 'METERS',
};

const pageControls = [
  ['guides', 'guidesEnabled', 'guides'],
  ['connectionArrows', 'arrows', 'arrows'],
  ['connectionPoints', 'connect', 'connect'],
  ['tooltips', 'tooltips', 'tooltips'],
] as const;
type PageControl = typeof pageControls[number][0];
const overrides: Partial<Record<PageControl, boolean>> = {};

function pageControlValues(): Record<PageControl, boolean> {
  const { graph } = ctx;
  return {
    guides: !!graph.graphHandler.guidesEnabled,
    connectionArrows: !!graph.connectionArrowsEnabled,
    connectionPoints: !!graph.connectionHandler.isEnabled(),
    tooltips: !!graph.tooltipHandler.isEnabled(),
  };
}

function applyViewOverride(key: PageControl, value: boolean): void {
  const { graph, ui } = ctx;
  if (pageControlValues()[key] === value) return;
  if (key === 'guides') {
    graph.graphHandler.guidesEnabled = value;
    ui.fireEvent(new mxEventObject('guidesEnabledChanged'));
  } else {
    ui.actions.get(key).funct();
  }
}

function installViewOverrides(): void {
  const { graph, ui } = ctx;
  const { editor } = ui;
  let original = pageControlValues();
  let restoring = 0;

  // Keep the file's legacy flags when stock snapshots a page or serializes the active page.
  const getState = graph.getViewState.bind(graph);
  graph.getViewState = (...args: any[]) => {
    const state = getState(...args);
    for (const [key, field] of pageControls) {
      if (overrides[key] !== undefined && !restoring) state[field] = original[key];
    }
    return state;
  };
  const getXml = editor.getGraphXml.bind(editor);
  editor.getGraphXml = (...args: any[]) => {
    const node = getXml(...args);
    for (const [key, , attribute] of pageControls) {
      if (overrides[key] !== undefined && !restoring && editor.savedGraphState?.[attribute] == null) {
        node.setAttribute(attribute, original[key] ? '1' : '0');
      }
    }
    return node;
  };
  const restore = (fn: (...args: any[]) => any) => (...args: any[]) => {
    restoring++;
    try {
      return fn(...args);
    } finally {
      if (--restoring === 0) {
        original = pageControlValues();
        for (const [key] of pageControls) {
          const value = overrides[key];
          if (value !== undefined) applyViewOverride(key, value);
        }
      }
    }
  };
  graph.setViewState = restore(graph.setViewState.bind(graph));
  editor.setGraphXml = restore(editor.setGraphXml.bind(editor));
}

function viewSettings(): ViewSettings {
  const { graph, ui } = ctx;
  const unit = graph.view.unit;
  const units = unit === mxConstants.POINTS ? pointUnit
    : diagramUnits.find((key) => mxConstants[unitNames[key]] === unit) ?? 'px';
  return {
    units,
    zoomWheel: !!Graph.zoomWheel,
    animations: !!Editor.enableAnimations,
    ...pageControlValues(),
    ruler: !!ui.isRulerVisible(),
    gridColor,
  };
}

function setViewSettings(patch: Partial<ViewSettings>): void {
  for (const [field, value] of Object.entries(record(patch))) {
    if (field === 'units') {
      if (!diagramUnits.includes(value as DiagramUnit)) throw new Error('Invalid units.');
    } else if (field === 'gridColor') checkColor(field, value);
    else if (viewToggles.includes(field as typeof viewToggles[number])) checkBoolean(field, value);
    else throw new Error('Unknown editor setting.');
  }

  const { graph, ui } = ctx;
  if (patch.units !== undefined) {
    if (patch.units === 'px' || patch.units === 'pt') pointUnit = patch.units;
    graph.view.setUnit(mxConstants[unitNames[patch.units]]);
  }
  const current = viewSettings();
  for (const key of ['zoomWheel', 'animations'] as const) {
    if (patch[key] !== undefined && patch[key] !== current[key]) ui.actions.get(key).funct();
  }
  for (const [key] of pageControls) {
    const value = patch[key];
    if (value === undefined) continue;
    if (Object.keys(overrides).length === 0) installViewOverrides();
    overrides[key] = value;
    applyViewOverride(key, value);
  }
  if (patch.ruler !== undefined && patch.ruler !== current.ruler) ui.setRulerVisible(patch.ruler);
  if (patch.gridColor !== undefined && patch.gridColor !== gridColor) setGridColor(patch.gridColor);
}

function diagramStyle(): DiagramStyle {
  const { graph } = ctx;
  const cells: any[] = graph.getVerticesAndEdges();
  const allUse = (key: string) => cells.length > 0 && cells.every((cell) => String(graph.getCellStyle(cell)[key]) === '1');
  return {
    rounded: allUse('rounded'),
    sketch: cells.length ? allUse('sketch') : !!Editor.sketchMode,
    shadow: !!graph.shadowVisible,
  };
}

function setDiagramStyle(patch: Partial<DiagramStyle>): void {
  for (const [key, value] of Object.entries(record(patch))) {
    if (!styleFlags.includes(key as typeof styleFlags[number])) throw new Error('Unknown diagram style.');
    checkBoolean(key, value);
  }
  requireEditable();
  const { graph, ui } = ctx;
  // Locked shapes and shapes on locked layers keep their style.
  const cells = graph.getVerticesAndEdges().filter((cell: unknown) => !graph.isCellLocked(cell));
  withinEdit(() => {
    if (patch.sketch !== undefined) {
      graph.updateCellStyles({
        sketch: patch.sketch ? '1' : null,
        curveFitting: patch.sketch ? Editor.sketchDefaultCurveFitting : null,
        jiggle: patch.sketch ? Editor.sketchDefaultJiggle : null,
      }, cells);
      if (patch.sketch !== !!Editor.sketchMode) {
        let enabled = patch.sketch;
        graph.model.execute({
          execute() {
            const previous = !!Editor.sketchMode;
            const source = Editor.sketchFontSource;
            // Sketch uses the engine's local font fallbacks inside the offline frame.
            Editor.sketchFontSource = null;
            try {
              ui.setSketchMode(enabled);
            } finally {
              Editor.sketchFontSource = source;
            }
            enabled = previous;
          },
        });
      }
    }
    if (patch.rounded !== undefined) {
      graph.updateCellStyles({ rounded: patch.rounded ? '1' : '0' }, cells);
      graph.updateCellStyles({ roundedPerimeter: patch.rounded ? '1' : null }, graph.getVerticesAndEdges(true, false).filter((cell: unknown) => !graph.isCellLocked(cell)));
      if (patch.rounded) {
        graph.currentEdgeStyle.rounded = graph.currentVertexStyle.rounded = graph.currentVertexStyle.roundedPerimeter = '1';
      } else {
        delete graph.currentEdgeStyle.rounded;
        delete graph.currentVertexStyle.rounded;
        delete graph.currentVertexStyle.roundedPerimeter;
      }
    }
    if (patch.shadow !== undefined) setPageSetup({ shadow: patch.shadow });
  });
}

const appearanceKeys = new Set([
  'fillColor', 'fillStyle', 'gradientColor', 'gradientDirection', 'strokeColor', 'strokeWidth', 'swimlaneFillColor',
  'fontColor', 'fontFamily', 'fontSize', 'fontStyle', 'labelBackgroundColor', 'labelBorderColor',
  'opacity', 'fillOpacity', 'strokeOpacity', 'textOpacity', 'dashed', 'dashPattern', 'shadow',
  'sketch', 'curveFitting', 'jiggle',
]);

function styleEntries(style: Record<string, string>): [string, string][] {
  return Object.entries(record(style)).map(([key, value]) => {
    if (!/^[a-z][a-z0-9_]{0,79}$/i.test(key) || key in Object.prototype
      || /(?:image|icon|url|source|script|link|src)/i.test(key)
      || typeof value !== 'string' || value.length > 256
      || !(isDiagramColor(value) || /^[\p{L}\p{N} .,#%_+-]+$/u.test(value))) {
      throw new Error('Invalid diagram style value.');
    }
    return [key, isDiagramColor(value) ? value.toLowerCase() : value];
  });
}

function applyStyleToPage(vertex: Record<string, string>, edge: Record<string, string>): void {
  const vertices = styleEntries(vertex);
  const edges = styleEntries(edge);
  requireEditable();
  const { graph } = ctx;
  const { model } = graph;
  withinEdit(() => {
    for (const cell of graph.getVerticesAndEdges()) {
      if (model.getParent(cell) === model.getRoot() || graph.isCellLocked(cell)) continue;
      const entries = model.isEdge(cell) ? edges : vertices;
      if (!entries.length) continue;
      const table = graph.isTable(cell) || graph.isTableRow(cell) || graph.isTableCell(cell);
      const original = model.getStyle(cell);
      let style = original;
      for (const [key, value] of entries) {
        if (!table || appearanceKeys.has(key)) style = mxUtils.setStyle(style, key, value);
      }
      if (style !== original) model.setStyle(cell, style);
    }
  });
}

export const documentApi: DocumentApi = {
  pageSetup,
  setPageSetup,
  viewSettings,
  setViewSettings,
  diagramStyle,
  setDiagramStyle,
  applyStyleToPage,
  fileInfo() {
    const { graph, ui } = ctx;
    return { compressed: compression.get(), pages: ui.pages?.length || 1, cells: Object.keys(graph.model.cells ?? {}).length };
  },
  setCompressed(on) {
    checkBoolean('compression', on);
    requireEditable();
    if (compression.get() === on) return;
    compression.set(on);
    if (compression.get() !== on) return;
    const history = ctx.ui.editor.undoManager;
    emit('changed', { undo: history.canUndo(), redo: history.canRedo(), empty: ctx.graph.getVerticesAndEdges().length === 0, edit: true });
  },
};
