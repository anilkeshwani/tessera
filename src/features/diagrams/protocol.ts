/**
 * Messages between a diagram view and its engine frame. The two talk over a MessageChannel that
 * the view hands to the frame after the frame says hello, so no other window can join in.
 * Calls carry an id and get one reply; events flow from the frame on their own.
 */
import type { MermaidInput } from './mermaid/export';
import type { AreaApis } from './protocolAreas';

/** Colors and type the frame uses for selection handles, guides, the canvas and the label editor. */
export interface FrameTheme {
  dark: boolean;
  /** Canvas background behind the page. */
  canvas: string;
  /** The page sheet, when the diagram shows pages. */
  page: string;
  grid: string;
  accent: string;
  accentSoft: string;
  text: string;
  muted: string;
  border: string;
  font: string;
  mono: string;
  radius: string;
  reducedMotion: boolean;
  /** Default shape fill and line in the dark scheme, for shapes that leave their colors unset. */
  shapeFill: string;
  shapeLine: string;
}

/** A web font the app sends into the frame, which cannot load the app's font files itself. */
export interface FrameFont {
  family: string;
  data: ArrayBuffer;
  weight?: string;
  style?: string;
  unicodeRange?: string;
}

export interface Call {
  t: 'call';
  id: number;
  method: keyof BridgeApi;
  args: unknown[];
}

export interface Reply {
  t: 'reply';
  id: number;
  ok: boolean;
  value?: unknown;
  error?: string;
}

export interface FrameEvent<K extends keyof FrameEvents = keyof FrameEvents> {
  t: 'event';
  name: K;
  data: FrameEvents[K];
}

export interface PageInfo {
  id: string;
  name: string;
}

export interface LayerInfo {
  id: string;
  name: string;
  visible: boolean;
  locked: boolean;
}

/** What the style inspector needs to know about the selection. */
export interface SelectionInfo {
  count: number;
  vertices: number;
  edges: number;
  /** Ids of the selected cells, at most 50. */
  ids: string[];
  /** The style of the first selected cell, parsed into keys. */
  style: Record<string, string>;
  /** Style keys whose values differ across the selection. */
  mixed: string[];
  shape: string | null;
  label: string;
  link: string | null;
  /** Screen bounds of the selection in frame CSS pixels, for floating quick actions. */
  bounds: { x: number; y: number; width: number; height: number } | null;
  /** True when every selected cell is a container (group, swimlane or table). */
  containers: boolean;
  tables: boolean;
  /** True when the selection is a cell or row inside a table. */
  inTable: boolean;
  text: boolean;
  image: boolean;
  locked: boolean;
}

export interface LoadResult {
  pages: PageInfo[];
  current: number;
  compressed: boolean;
  cells: number;
}

/** One shape in the library. `xml` is an encoded `mxGraphModel` of the cells to insert. */
export interface LibraryEntry {
  id: string;
  title: string;
  tags: string;
  xml: string;
  width: number;
  height: number;
  edge?: boolean;
}

export interface LibraryPalette {
  id: string;
  title: string;
  entries: LibraryEntry[];
}

export interface ExportOptions {
  format: 'svg' | 'png' | 'xml';
  /** Export the selection instead of the current page. */
  selection?: boolean;
  /** All pages (PNG and SVG export the current page only; the caller asks per page). */
  allPages?: boolean;
  page?: number;
  scale?: number;
  border?: number;
  transparent?: boolean;
  /** Embed the diagram XML so the file opens in a diagram editor again. */
  embed?: boolean;
  /** Theme of the exported image. */
  theme?: 'light' | 'dark' | 'auto';
  /** Embed web fonts used by labels. */
  fonts?: boolean;
  shadow?: boolean;
}

export type LayoutKind = 'tree-down' | 'tree-right' | 'organic' | 'circle' | 'flow-down' | 'flow-right'
  | 'elk-layered' | 'elk-mrtree' | 'elk-radial' | 'elk-force';

/** Methods the frame exposes. All arguments and results are structured-clone friendly. */
export interface BridgeApi extends AreaApis {
  load(xml: string, opts?: { page?: string | number; keepView?: boolean; readOnly?: boolean }): LoadResult;
  getXml(): string;
  /** Milliseconds since the last wheel, pointer or key input in the canvas. */
  inputAge(): number;
  isModified(): boolean;
  action(name: string): boolean;
  actionState(names: string[]): Record<string, { enabled: boolean; selected?: boolean }>;
  setStyle(key: string, value: string | null): void;
  setStyles(patch: Record<string, string | null>): void;
  /** Flips one font flag on each selected cell and keeps the cell's other flags. */
  toggleFontStyle(flag: 'bold' | 'italic' | 'underline' | 'strikethrough'): void;
  /** Mirrors the selected shapes; one undo step. */
  flip(axis: 'h' | 'v'): void;
  /** Spreads parallel connectors apart on the current layer; one undo step. */
  parallels(): void;
  /**
   * Presentation: the canvas goes read-only with no selection or handles and fits the page. Links
   * still click through. Returns false when the diagram is mid-edit.
   */
  presentation(on: boolean): boolean;
  /** Bytes a compressed page may inflate to; 0 lifts the limit for a file the user opens anyway. */
  setInflateLimit(bytes: number): void;
  setLink(link: string | null): void;
  setLabel(label: string): void;
  insert(entry: LibraryEntry, at?: { x: number; y: number } | null): void;
  insertText(at?: { x: number; y: number } | null): void;
  insertTable(rows: number, cols: number, at?: { x: number; y: number } | null): void;
  /** Loads the local converter or layout bundle once per frame. */
  loadExtensions(which: 'core' | 'gliffy'): Promise<void>;
  /** Converts a file locally without editing the open diagram. */
  importForeign(kind: 'visio' | 'gliffy' | 'lucid', name: string, data: ArrayBuffer | string): Promise<{ xml: string }>;
  /** Centers imported cells on the canvas or appends a multi-page document. */
  insertXml(xml: string): void;
  /** Parses Mermaid into editable cells and inserts them in one edit. */
  insertMermaid(text: string): Promise<void>;
  /** Arranges selected cells or the page. A preview leaves the model untouched. */
  layout(kind: LayoutKind, apply: boolean): Promise<{ svg?: string }>;
  /** Routes selected connectors or all connectors when none are selected. */
  route(mode: 'around-shapes' | 'tidy'): Promise<void>;
  /** Opens the engine's Tidy up window (from the extension bundle) for the selection or the page. */
  tidyUp(): Promise<void>;
  editLabel(): void;
  /** Styles new shapes and connectors take, as style key maps. */
  setDefaultStyles(vertex: Record<string, string>, edge: Record<string, string>): void;
  connect(direction: 'up' | 'down' | 'left' | 'right', entry?: LibraryEntry | null): void;
  setTool(tool: string): void;
  zoom(op: 'in' | 'out' | 'fit' | 'reset' | 'selection' | 'set', value?: number): number;
  pages(): { list: PageInfo[]; current: number };
  page(op: 'select' | 'add' | 'rename' | 'remove' | 'duplicate' | 'move', index: number, value?: string | number): void;
  layers(): { list: LayerInfo[]; current: string };
  layer(op: 'select' | 'add' | 'rename' | 'remove' | 'visible' | 'lock' | 'move' | 'moveSelection', id: string, value?: string | number | boolean): void;
  /** Palette ids and titles, without entries. */
  library(): LibraryPalette[];
  libraryGroups(): { title: string; ids: string[] }[];
  libraryEntries(paletteId: string): LibraryEntry[];
  librarySearch(query: string, limit: number): LibraryEntry[];
  preview(entries: LibraryEntry[], size: number, dark?: boolean): string[];
  find(query: string, opts: { regex?: boolean; caseSensitive?: boolean; allPages?: boolean; step?: 1 | -1 }): { total: number; index: number };
  exportDiagram(opts: ExportOptions): string;
  exportPages(opts: ExportOptions): string[];
  /** A PNG data URL. Runs asynchronously in the frame. */
  exportPng(opts: ExportOptions): string;
  /** Web and mail links of the shapes in the matching exportPng image, in image pixels. */
  exportLinks(opts: ExportOptions): { x: number; y: number; width: number; height: number; href: string }[];
  renderSvg(xml: string, opts: { page?: string | number; dark: boolean; maxSize?: number }): { svg: string; width: number; height: number; pages: PageInfo[] };
  copyStyle(): void;
  pasteStyle(): void;
  formatPainter(on: boolean): void;
  align(mode: string): void;
  distribute(horizontal: boolean): void;
  minimap(width: number, height: number): string;
  scrollTo(x: number, y: number): void;
  setTheme(theme: FrameTheme): void;
  /** Replaces label text on the current page as one undoable edit. */
  replace(query: string, replacement: string, opts: { regex?: boolean; caseSensitive?: boolean; all: boolean; currentId?: string }): { replaced: number; skipped: number };
  /** Canvas space covered by the app's floating panels, so fitting centers in what stays visible. */
  setInsets(insets: { left: number; right: number; top: number; bottom: number }): void;
  /** Registers fonts by their bytes; the frame's policy allows no font requests. */
  addFonts(fonts: FrameFont[]): void;
  /** Loads the engine's interface strings (`resources/dia.txt`) for palette titles and stock dialogs. */
  setResources(text: string): void;
  setClaimedKeys(keys: string[], pendingChord: boolean): void;
  openStockDialog(name: string): boolean;
  focus(): void;
  /** Outlines and badges cells on the current page, for the diagram diff. Replaces earlier marks. */
  marks(marks: Mark[]): void;
  /** Opens the page and centers, selects and flashes the cell, without changing the model. */
  reveal(cellId: string, page?: { id?: string; index?: number }, opts?: { select?: boolean; flash?: boolean }): RevealResult;
  /** Classifies the selection, or the current page, for the Mermaid export. */
  mermaid(selectionOnly: boolean): MermaidInput;
  /** Sets scale and translation, for views kept in step with another frame. */
  setView(scale: number, tx: number, ty: number, sx?: number, sy?: number): void;
  view(): { scale: number; tx: number; ty: number; sx: number; sy: number };
}

export interface Mark {
  id: string;
  kind: 'added' | 'removed' | 'changed';
  /** CSS color of the outline and badge. */
  color: string;
}

/** View state a backlink to a shape opens the diagram with. `at` makes each click a new request. */
export interface DiagramReveal {
  cellId: string;
  pageId?: string;
  pageIndex?: number;
  at: number;
}

/** Where a revealed cell ended up. A collapsed group or hidden layer is reported, never changed. */
export type RevealResult =
  | { status: 'shown' }
  | { status: 'collapsed'; group: string }
  | { status: 'hidden-layer'; layer: string }
  | { status: 'missing' };

export interface FrameEvents {
  hello: { version: string };
  ready: { boot: number };
  /** `empty` is true while the current page holds no shapes; `edit` is false for a page switch or load. */
  changed: { undo: boolean; redo: boolean; empty: boolean; edit: boolean };
  selection: SelectionInfo;
  pages: { list: PageInfo[]; current: number };
  layers: { list: LayerInfo[]; current: string };
  zoom: { scale: number };
  view: { scale: number; tx: number; ty: number; sx: number; sy: number };
  key: { key: string; code: string; ctrlKey: boolean; shiftKey: boolean; altKey: boolean; metaKey: boolean; repeat: boolean };
  link: { href: string; newTab: boolean };
  contextmenu: { x: number; y: number; target: 'canvas' | 'cell' | 'edge' };
  editing: { active: boolean };
  pointer: { down: boolean };
  error: { message: string };
  tool: { tool: string };
  painter: { active: boolean };
  /** The engine's own shortcut for a dialog that Tessera draws (Cmd+E for the style source). */
  dialog: { name: 'edit-style' | 'edit-connection-points' };
}
