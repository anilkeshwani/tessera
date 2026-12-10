/**
 * Frame methods grouped by area. Each area's frame module (`frame/<area>.ts`) implements one of
 * these interfaces and `BridgeApi` extends them all. Everything crossing the channel is plain,
 * structured-clone friendly data, and the frame treats every argument as untrusted.
 */
import type { ExportOptions, LibraryEntry } from './protocol';

type Point = { x: number; y: number };

// ---------------------------------------------------------------- tables

export type TableOp =
  | 'insertRowBefore' | 'insertRowAfter' | 'deleteRow'
  | 'insertColumnBefore' | 'insertColumnAfter' | 'deleteColumn'
  | 'merge' | 'unmerge';

export interface TablesApi {
  /** Inserts a graph table, optionally with a title row or inside a stock table container. */
  insertTableShape(opts: { rows: number; cols: number; title?: boolean; container?: boolean }, at?: Point | null): void;
  /** Edits the table around the selected table cell or row as one undoable step; false when there is none. */
  tableOp(op: TableOp): boolean;
}

// ---------------------------------------------------------------- document and view settings

/** Settings stored in the diagram file (the page's `mxGraphModel`). Changing them is one undoable edit. */
export interface PageSetup {
  /** Page size in diagram units (1/96 inch), portrait or landscape as stored. */
  width: number;
  height: number;
  pageView: boolean;
  /** Page background color, or null for none. */
  background: string | null;
  grid: boolean;
  gridSize: number;
  /** Editor grid color, or null for the theme's. A write here updates the view preference. */
  gridColor: string | null;
  /** Drawing scale of the page (1 is 100 percent). */
  pageScale: number;
  math: boolean;
  shadow: boolean;
}

export type DiagramUnit = 'px' | 'pt' | 'in' | 'mm' | 'cm' | 'm';

/** Editor behavior that is not part of the file; the app stores it and sends it to each frame. */
export interface ViewSettings {
  units: DiagramUnit;
  zoomWheel: boolean;
  animations: boolean;
  guides: boolean;
  connectionArrows: boolean;
  connectionPoints: boolean;
  tooltips: boolean;
  ruler: boolean;
  gridColor?: string | null;
}

/** The no-selection "diagram style" toggles, applied to every shape and connector on the page. */
export interface DiagramStyle {
  rounded: boolean;
  sketch: boolean;
  shadow: boolean;
}

export interface DocumentApi {
  pageSetup(): PageSetup;
  setPageSetup(patch: Partial<PageSetup>): void;
  viewSettings(): ViewSettings;
  /** Never changes the file or its undo history. */
  setViewSettings(patch: Partial<ViewSettings>): void;
  diagramStyle(): DiagramStyle;
  setDiagramStyle(patch: Partial<DiagramStyle>): void;
  /** Restyles every shape and connector on the current page with a design preset, as one undoable edit. */
  applyStyleToPage(vertex: Record<string, string>, edge: Record<string, string>): void;
  fileInfo(): { compressed: boolean; pages: number; cells: number };
  /** Stores every page compressed or as plain XML from the next save on. */
  setCompressed(on: boolean): void;
}

// ---------------------------------------------------------------- cell data, links and geometry

export interface CellData {
  id: string;
  /** Displayed label as plain text, and whether the label holds HTML. */
  label: string;
  html: boolean;
  /** Custom properties of the cell's wrapper element, without label, tooltip, tags, link and placeholders. */
  attributes: { name: string; value: string }[];
  /** Names of custom properties the dialog cannot edit (not a plain XML name, or an oversized value); a save keeps them. */
  kept: string[];
  tags: string[];
  tooltip: string;
  placeholders: boolean;
  link: string | null;
  /** True when the data belongs to the whole diagram (nothing selected). */
  diagram: boolean;
}

export interface CellDataApi {
  /** Data of the single selected cell, or of the diagram when nothing is selected; null for several. */
  cellData(): CellData | null;
  /** Writes properties, tags, tooltip and the placeholders flag as one undoable edit. */
  setCellData(data: { attributes: { name: string; value: string }[]; tags: string[]; tooltip: string; placeholders: boolean }): void;
  /** Tags used on the current page and the tags hidden from view. */
  tags(): { all: string[]; hidden: string[] };
  setHiddenTags(hidden: string[]): void;
  /** Adds or removes one tag on every selected cell. */
  tagSelection(tag: string, add: boolean): void;
  /** Pages of the diagram and layers on the current page. */
  linkTargets(): { pages: { id: string; name: string }[]; layers: { id: string; name: string }[] };
  /** Sets the link of every selected cell; the value is checked in the frame like any file link. */
  setLinks(link: string | null): void;
}

export type LoopSide = 'north' | 'south' | 'east' | 'west';

export interface GeometryInfo {
  kind: 'vertex' | 'edge';
  x: number;
  y: number;
  width: number;
  height: number;
  rotation: number;
  relative: boolean;
  offset: Point | null;
  aspectFixed: boolean;
  /** Connector ends that are not attached to a shape. */
  source: Point | null;
  target: Point | null;
  /** Attached terminal labels. Null means the end is unattached. */
  sourceLabel?: string | null;
  targetLabel?: string | null;
  points: Point[];
  /** Connector that starts and ends on the same shape. */
  loop: boolean;
  loopSide?: LoopSide;
  loopSides?: LoopSide[];
  /** For a label on a connector: its place along the line, from -1 (start) to 1 (end). */
  edgeLabel: { position: number } | null;
}

export interface GeometryApi {
  geometry(): GeometryInfo | null;
  /** Applies changed fields as one undoable edit. Changing the loop side replaces its waypoints. */
  setGeometry(patch: Partial<Omit<GeometryInfo, 'kind' | 'loop' | 'edgeLabel' | 'sourceLabel' | 'targetLabel' | 'loopSides'>> & { edgeLabelPosition?: number }): void;
}

// ---------------------------------------------------------------- style source and connection points

/** One fixed connection point: x and y from 0 to 1 across the shape, dx and dy in points. */
export interface ConnectionPoint {
  x: number;
  y: number;
  dx: number;
  dy: number;
  /** Projected onto the shape's outline (stock's third value). */
  perimeter: boolean;
}

export interface ConnectionPointsInfo {
  /** The shape's `points` style, or null when it uses its default points. */
  custom: ConnectionPoint[] | null;
  /** The points the shape offers now, custom or default. */
  current: ConnectionPoint[];
  connectable: boolean;
  width: number;
  height: number;
}

export interface StyleSourceApi {
  /** Style string of the first selected cell and how many cells a change applies to; null with nothing selected. */
  styleSource(): { style: string; count: number } | null;
  /** Replaces the style of every selected cell as one undoable edit. */
  setStyleSource(style: string): void;
  /** Connection points of the one selected shape; null for anything else. */
  connectionPoints(): ConnectionPointsInfo | null;
  /** Sets the shape's points (null restores its defaults) and whether connectors may attach, as one undoable edit. */
  setConnectionPoints(points: ConnectionPoint[] | null, connectable: boolean): void;
}

// ---------------------------------------------------------------- export, print and clipboard

export interface ImageExportOptions extends Omit<ExportOptions, 'format'> {
  format: 'png' | 'jpeg' | 'webp';
  /** 0 to 1 for JPEG and WebP. */
  quality?: number;
}

/** One page prepared for printing or a vector PDF. Links are web and mail links only, in SVG units. */
export interface PrintPage {
  name: string;
  svg: string;
  width: number;
  height: number;
  links: { x: number; y: number; width: number; height: number; href: string }[];
}

export interface PrintOptions {
  scope: 'all' | 'page' | 'selection';
  /** Fit each page's drawing to one sheet; otherwise draw at `scale`. */
  fit: boolean;
  scale?: number;
  background: boolean;
  theme: 'light' | 'dark';
}

export interface ExportsApi {
  /** A PNG, JPEG or WebP data URL. */
  exportImage(opts: ImageExportOptions): Promise<string>;
  /** A self-contained HTML page with every page's SVG; no scripts, no remote resources. */
  exportHtml(opts: { theme: 'light' | 'dark'; selection?: boolean }): string;
  /** SVG pages for printing and vector PDF, plus the paper size from the diagram's page setup. */
  printPages(opts: PrintOptions): { pages: PrintPage[]; paper: { width: number; height: number } };
  /** Data for an app-side clipboard write after an explicit user command. */
  clipboardData(kind: 'png' | 'svg' | 'text'): Promise<string>;
}

// ---------------------------------------------------------------- libraries and templates

export interface LibrariesApi {
  /** One library entry per selected top-level cell, or one entry for the whole selection. */
  entriesFromSelection(grouped: boolean): LibraryEntry[];
  /** Parses a stock library file (`<mxlibrary>[...]</mxlibrary>`); invalid entries are dropped. */
  parseLibrary(text: string): LibraryEntry[];
  /** Writes entries as a stock library file. */
  serializeLibrary(entries: LibraryEntry[]): string;
  /** One entry per distinct shape style on the current page, for "shapes in this diagram". */
  diagramShapes(limit: number): LibraryEntry[];
  /** A thumbnail SVG of the first page of a diagram file, for template cards. */
  templatePreview(xml: string, size: number, dark: boolean): string;
}

// ---------------------------------------------------------------- label text formatting

export interface TextState {
  editing: boolean;
  bold: boolean;
  italic: boolean;
  underline: boolean;
  strikethrough: boolean;
  subscript: boolean;
  superscript: boolean;
  orderedList: boolean;
  unorderedList: boolean;
  /** `p`, `h1` to `h6`, `pre` or `blockquote`. */
  block: string;
  justify: boolean;
  inTable: boolean;
  html: boolean;
  /** True while the label shows its HTML source. */
  source: boolean;
}

export type TextCommand =
  | 'bold' | 'italic' | 'underline' | 'strikethrough' | 'subscript' | 'superscript'
  | 'orderedList' | 'unorderedList' | 'indent' | 'outdent' | 'justify' | 'removeFormat'
  | 'horizontalRule' | 'toggleSource'
  | 'block' | 'lineHeight' | 'link' | 'table'
  | 'tableInsertRowBefore' | 'tableInsertRowAfter' | 'tableDeleteRow'
  | 'tableInsertColumnBefore' | 'tableInsertColumnAfter' | 'tableDeleteColumn'
  | 'tableBorderColor' | 'tableBackgroundColor' | 'tableSpacing' | 'tableAlign'
  | 'blockPadding' | 'blockMargin';

export interface RichTextApi {
  textState(): TextState;
  /** Runs a formatting command on the label being edited, at the selection it had before the app took focus. */
  textCommand(cmd: TextCommand, value?: string): TextState;
}

// ---------------------------------------------------------------- Mermaid text panel

/** One planned change from the Mermaid text panel. Ids are the cell ids the projection mapped. */
export type MermaidOp =
  | { op: 'relabel'; cellId: string; text: string }
  | { op: 'addNode'; ref: string; form: string; text: string; near: string | null }
  | { op: 'addEdge'; source: string; target: string; operator: string; text: string | null };

export interface MermaidEditApi {
  /** The model revision and page the next projection describes; bumps with every model change. */
  revision(): { revision: number; pageId: string; layerLocked: boolean; flow: 'TD' | 'LR' };
  /**
   * Applies the operations in one model update if the revision and page still match. On any error
   * the partial edit is undone and the model is left as it was. Returns the ids of added cells.
   */
  applyMermaid(ops: MermaidOp[], expected: { revision: number; pageId: string }): { ok: true; added: string[] } | { ok: false; error: string };
}

export interface AreaApis extends TablesApi, DocumentApi, CellDataApi, GeometryApi, StyleSourceApi, ExportsApi, LibrariesApi, RichTextApi, MermaidEditApi {}
