import { batch, createMemo, createSignal, type Accessor } from 'solid-js';
import type { App } from '@/core/app';
import { basename, IMAGE_EXTS, AUDIO_EXTS, VIDEO_EXTS, PDF_EXTS, sanitizeFileName } from '@/core/path';
import {
  align, bounds, distribute, nodesInGroup, SpatialIndex, type AlignMode, type Point, type Rect,
} from './geometry';
import { History } from './history';
import { editorConflictPath } from '@/editor/doc/registry';
import { createConflictCopy } from '@/core/remote/conflictCopy';
import { fsErrorCode, isOfflineCode } from '@/core/remote/fsErrorCode';
import { whenRemoteConnects } from '@/core/remote/reconnect';
import { writeExpect } from '@/core/remote/writeExpect';
import {
  emptyFormat, newId, parseCanvas, patchObject, serializeCanvas, without,
  type CanvasData, type CanvasEdge, type CanvasFormat, type CanvasNode,
} from './model';

export interface Viewport {
  /** Screen offset of world origin, in CSS pixels relative to the viewport element. */
  x: number;
  y: number;
  zoom: number;
}

export const MIN_ZOOM = 0.05;
export const MAX_ZOOM = 4;
/** Below this zoom, cards render as plain boxes without Markdown, iframes or handles. */
export const LITE_ZOOM = 0.38;
export const GRID = 20;

const EMPTY: CanvasData = { nodes: [], edges: [] };
const CLIP_MIME = 'application/x-tessera-canvas';

interface Quantized {
  x: number;
  y: number;
  w: number;
  h: number;
  lite: boolean;
}

export function mediaKind(path: string): 'markdown' | 'image' | 'audio' | 'video' | 'pdf' | 'canvas' | 'other' {
  const ext = path.slice(path.lastIndexOf('.') + 1).toLowerCase();
  if (ext === 'md' || ext === 'markdown') return 'markdown';
  if (IMAGE_EXTS.has(ext)) return 'image';
  if (VIDEO_EXTS.has(ext) && ext !== 'webm') return 'video';
  if (AUDIO_EXTS.has(ext)) return 'audio';
  if (ext === 'webm') return 'video';
  if (PDF_EXTS.has(ext)) return 'pdf';
  if (ext === 'canvas') return 'canvas';
  return 'other';
}

export function defaultSize(type: string, file?: string): { width: number; height: number } {
  if (type === 'text') return { width: 260, height: 140 };
  if (type === 'link') return { width: 420, height: 320 };
  if (type === 'group') return { width: 600, height: 400 };
  const kind = file ? mediaKind(file) : 'markdown';
  if (kind === 'image') return { width: 400, height: 300 };
  if (kind === 'audio') return { width: 400, height: 90 };
  if (kind === 'video' || kind === 'pdf') return { width: 480, height: 360 };
  return { width: 400, height: 400 };
}

/**
 * State and editing operations for one open canvas file. The view owns the DOM; this owns the
 * document, selection, viewport, undo history and saving.
 */
export class CanvasController {
  readonly doc: Accessor<CanvasData>;
  private setDocSignal: (d: CanvasData) => void;
  readonly selection: Accessor<ReadonlySet<string>>;
  readonly setSelection: (s: ReadonlySet<string>) => void;
  readonly selectedEdge: Accessor<string | null>;
  readonly setSelectedEdge: (id: string | null) => void;
  /** Node id being edited, "edge:<id>" for an edge label or "label:<id>" for a group label. */
  readonly editing: Accessor<string | null>;
  readonly setEditing: (v: string | null) => void;
  readonly snap: Accessor<boolean>;
  readonly setSnap: (v: boolean) => void;
  readonly error: Accessor<string | null>;
  private setError: (v: string | null) => void;
  readonly loaded: Accessor<boolean>;
  private setLoaded: (v: boolean) => void;
  /** Bumped on every viewport change that crosses a coarse bucket, so the mounted set updates. */
  readonly quantized: Accessor<Quantized>;
  private setQuantized: (q: Quantized) => void;
  readonly zoomLabel: Accessor<number>;
  private setZoomLabel: (z: number) => void;
  readonly historyTick: Accessor<number>;
  private setHistoryTick: (n: number) => void;
  /** Path -> version, bumped when a file shown on a card changes. */
  readonly fileVersion: Accessor<Map<string, number>>;
  private setFileVersion: (m: Map<string, number>) => void;

  readonly byId: Accessor<Map<string, CanvasNode>>;
  readonly edgeById: Accessor<Map<string, CanvasEdge>>;
  readonly index: Accessor<SpatialIndex>;
  readonly visibleNodes: Accessor<string[]>;
  readonly visibleEdges: Accessor<string[]>;

  format: CanvasFormat = emptyFormat();
  readonly history = new History<CanvasData>();
  vp: Viewport = { x: 0, y: 0, zoom: 1 };
  /** Viewport element size in CSS pixels. */
  size = { width: 800, height: 600 };
  /** Called whenever `vp` changes so the view can update transforms. */
  onViewport: () => void = () => {};
  gestureActive = false;

  private lastSaved: string | null = null;
  private saveTimer: ReturnType<typeof setTimeout> | undefined;
  private saving: Promise<void> = Promise.resolve();
  private disposers: (() => void)[] = [];
  private stopRetry: (() => void) | null = null;

  constructor(readonly app: App, public path: string) {
    [this.doc, this.setDocSignal] = createSignal<CanvasData>(EMPTY);
    [this.selection, this.setSelection] = createSignal<ReadonlySet<string>>(new Set(), { equals: false });
    [this.selectedEdge, this.setSelectedEdge] = createSignal<string | null>(null);
    [this.editing, this.setEditing] = createSignal<string | null>(null);
    [this.snap, this.setSnap] = createSignal(app.settings.data<{ snap?: boolean }>('canvas', {}).snap ?? true);
    [this.error, this.setError] = createSignal<string | null>(null);
    [this.loaded, this.setLoaded] = createSignal(false);
    [this.quantized, this.setQuantized] = createSignal<Quantized>({ x: 0, y: 0, w: 0, h: 0, lite: false }, {
      equals: (a, b) => a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h && a.lite === b.lite,
    });
    [this.zoomLabel, this.setZoomLabel] = createSignal(100);
    [this.historyTick, this.setHistoryTick] = createSignal(0);
    [this.fileVersion, this.setFileVersion] = createSignal(new Map<string, number>());

    this.byId = createMemo(() => new Map(this.doc().nodes.map((n) => [n.id, n])));
    this.edgeById = createMemo(() => new Map(this.doc().edges.map((e) => [e.id, e])));
    this.index = createMemo(() => new SpatialIndex(this.doc().nodes));
    const sameList = (a: string[], b: string[]) => a.length === b.length && a.every((v, i) => v === b[i]);
    this.visibleNodes = createMemo(
      () => {
        const q = this.quantized();
        const nodes = this.doc().nodes;
        const ids = this.index().query({ x: q.x, y: q.y, width: q.w, height: q.h }).map((i) => nodes[i].id);
        // Cards being edited stay mounted so the textarea keeps focus while panning away.
        const ed = this.editing();
        if (ed && !ids.includes(ed) && this.byId().has(ed)) ids.push(ed);
        return ids;
      },
      [],
      { equals: sameList },
    );
    this.visibleEdges = createMemo(
      () => {
        const q = this.quantized();
        const view: Rect = { x: q.x, y: q.y, width: q.w, height: q.h };
        const by = this.byId();
        const out: string[] = [];
        for (const e of this.doc().edges) {
          const a = by.get(e.fromNode);
          const b = by.get(e.toNode);
          if (!a || !b) continue;
          const r = bounds([a, b])!;
          if (r.x < view.x + view.width && r.x + r.width > view.x && r.y < view.y + view.height && r.y + r.height > view.y) out.push(e.id);
        }
        return out;
      },
      [],
      { equals: sameList },
    );

    this.disposers.push(
      app.vault.on('modify', (entry) => {
        if (entry.path === this.path) void this.onExternalModify();
        else if (this.referencesFile(entry.path)) this.bumpFile(entry.path);
      }),
      app.vault.on('rename', (entry, oldPath) => {
        if (oldPath === this.path) this.path = entry.path;
        else if (this.referencesFile(oldPath)) this.retargetFile(oldPath, entry.path);
      }),
      app.vault.on('create', (entry) => this.referencesFile(entry.path) && this.bumpFile(entry.path)),
      app.vault.on('delete', (entry) => this.referencesFile(entry.path) && this.bumpFile(entry.path)),
    );
    // A rename rewrites links on disk; pending edits must land first or the next save reverts it.
    const onFlushRequest = (e: Event) => (e as CustomEvent<Promise<unknown>[]>).detail.push(this.flush());
    window.addEventListener('tessera:flush', onFlushRequest);
    this.disposers.push(() => window.removeEventListener('tessera:flush', onFlushRequest));
  }

  dispose(): void {
    for (const d of this.disposers) d();
    this.disposers = [];
    void this.flush();
  }

  // ---------------------------------------------------------------- loading and saving

  async load(): Promise<void> {
    try {
      const text = await this.app.vault.read(this.path);
      this.applyText(text);
    } catch (err) {
      this.setError(`Could not read this canvas: ${(err as Error).message}`);
    }
    this.setLoaded(true);
  }

  private applyText(text: string): void {
    try {
      const parsed = parseCanvas(text);
      this.format = parsed.format;
      this.lastSaved = text;
      batch(() => {
        this.setError(null);
        this.setDocSignal({ nodes: parsed.nodes, edges: parsed.edges });
        const by = this.byId();
        this.setSelection(new Set([...this.selection()].filter((id) => by.has(id))));
      });
    } catch (err) {
      this.lastSaved = text;
      this.setError(`This file is not valid JSON Canvas, so it is shown read-only. ${(err as Error).message}`);
    }
  }

  private async onExternalModify(): Promise<void> {
    await this.saving;
    let text: string;
    try {
      text = await this.app.vault.read(this.path);
    } catch {
      return;
    }
    if (text === this.lastSaved) return;
    if (this.isDirty() || this.gestureActive || this.editing()) return;
    this.applyText(text);
    this.history.clear();
    this.setHistoryTick(this.historyTick() + 1);
  }

  isDirty(): boolean {
    return this.saveTimer !== undefined;
  }

  private scheduleSave(): void {
    if (this.error()) return;
    clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => void this.flush(), 600);
  }

  async flush(): Promise<void> {
    if (this.saveTimer === undefined) return this.saving;
    clearTimeout(this.saveTimer);
    this.saveTimer = undefined;
    const text = serializeCanvas(this.doc(), this.format);
    if (text === this.lastSaved) return this.saving;
    const base = this.lastSaved;
    this.lastSaved = text;
    const path = this.path;
    const remote = this.app.vault.fs.kind === 'remote';
    this.saving = this.saving
      .then((): Promise<unknown> => (remote ? this.writeRemote(path, text, base) : this.app.vault.modify(path, text)))
      .then(
        () => undefined,
        (err) => this.app.ui.notice(`Could not save the canvas: ${(err as Error).message}`, { kind: 'error' }),
      );
    return this.saving;
  }

  /**
   * A remote vault's server may have changed the canvas since it was loaded; JSON is not merged, so
   * the server's version is kept as a conflict copy before this one replaces it. A save that cannot
   * reach the server stays pending and runs again when the connection returns.
   */
  private async writeRemote(path: string, text: string, base: string | null): Promise<void> {
    const { vault } = this.app;
    for (let retry = 0; ; retry++) {
      try {
        const disk = await vault.read(path).catch((e) => (fsErrorCode(e) === 'ENOENT' ? null : Promise.reject(e)));
        if (disk !== null && disk !== base && disk !== text) {
          const when = new Date();
          const copy = await createConflictCopy(vault, (exists) => editorConflictPath(path, when, exists), disk);
          this.app.ui.notice(`"${path}" changed on the server while you were editing. Your version is saved; the server's version was kept as "${copy}".`, { timeout: 10000 });
          base = disk;
        }
        await vault.modify(path, text, { expect: await writeExpect(disk) });
        return;
      } catch (err) {
        const code = fsErrorCode(err);
        if (code === 'ECONFLICT' && retry < 3) continue;
        if (code !== 'ECONFLICT' && !isOfflineCode(code)) throw err;
        if (this.lastSaved === text) this.lastSaved = base;
        // A long timer marks the canvas dirty, so external reloads leave it alone, and retries in any case.
        clearTimeout(this.saveTimer);
        this.saveTimer = setTimeout(() => void this.flush(), 30_000);
        this.stopRetry?.();
        this.stopRetry = whenRemoteConnects(this.app, () => void this.flush());
        if (code === 'ECONFLICT') this.app.ui.notice(`"${path}" keeps changing on the server and could not be saved. Your changes stay open and are saved again shortly.`, { kind: 'error' });
        return;
      }
    }
  }

  // ---------------------------------------------------------------- document changes

  /** Replaces the document as one undoable step. `key` merges rapid changes of one kind. */
  commit(next: CanvasData, key?: string): void {
    const prev = this.doc();
    if (next === prev) return;
    this.history.record(prev, key);
    this.setDocSignal(next);
    this.setHistoryTick(this.historyTick() + 1);
    this.scheduleSave();
  }

  /** Changes the document without history or saving, for frames of a drag. */
  preview(next: CanvasData): void {
    this.setDocSignal(next);
  }

  /** Ends a drag that started from `before`: one undo step and one save. */
  endPreview(before: CanvasData): void {
    if (before === this.doc()) return;
    this.history.record(before);
    this.history.seal();
    this.setHistoryTick(this.historyTick() + 1);
    this.scheduleSave();
  }

  undo(): void {
    const prev = this.history.undo(this.doc());
    if (!prev) return;
    this.setDocSignal(prev);
    this.pruneSelection();
    this.setHistoryTick(this.historyTick() + 1);
    this.scheduleSave();
  }

  redo(): void {
    const next = this.history.redo(this.doc());
    if (!next) return;
    this.setDocSignal(next);
    this.pruneSelection();
    this.setHistoryTick(this.historyTick() + 1);
    this.scheduleSave();
  }

  private pruneSelection(): void {
    const by = this.byId();
    const sel = [...this.selection()].filter((id) => by.has(id));
    if (sel.length !== this.selection().size) this.setSelection(new Set(sel));
    const e = this.selectedEdge();
    if (e && !this.edgeById().has(e)) this.setSelectedEdge(null);
  }

  updateNodes(patches: Map<string, Partial<Record<string, unknown>>>, key?: string, previewOnly = false): void {
    const d = this.doc();
    let changed = false;
    const nodes = d.nodes.map((n) => {
      const p = patches.get(n.id);
      if (!p) return n;
      const next = patchObject(n, p);
      if (next !== n) changed = true;
      return next;
    });
    if (!changed) return;
    const next = { nodes, edges: d.edges };
    if (previewOnly) this.preview(next);
    else this.commit(next, key);
  }

  updateNode(id: string, patch: Partial<Record<string, unknown>>, key?: string): void {
    this.updateNodes(new Map([[id, patch]]), key);
  }

  updateEdge(id: string, patch: Partial<Record<string, unknown>>, key?: string): void {
    const d = this.doc();
    let changed = false;
    const edges = d.edges.map((e) => {
      if (e.id !== id) return e;
      const next = patchObject(e, patch);
      if (next !== e) changed = true;
      return next;
    });
    if (changed) this.commit({ nodes: d.nodes, edges }, key);
  }

  takenIds(): Set<string> {
    const d = this.doc();
    return new Set([...d.nodes.map((n) => n.id), ...d.edges.map((e) => e.id)]);
  }

  addNodes(nodes: CanvasNode[], edges: CanvasEdge[] = [], select = true): void {
    const d = this.doc();
    // Groups go below every card so they never cover the cards they hold.
    const groups = nodes.filter((n) => n.type === 'group');
    const cards = nodes.filter((n) => n.type !== 'group');
    this.commit({ nodes: [...groups, ...d.nodes, ...cards], edges: [...d.edges, ...edges] });
    if (select) this.select(nodes.map((n) => n.id));
  }

  createNode(type: string, at: Point, extra: Record<string, unknown> = {}, centered = true): CanvasNode {
    const size = defaultSize(type, typeof extra.file === 'string' ? extra.file : undefined);
    const width = (extra.width as number | undefined) ?? size.width;
    const height = (extra.height as number | undefined) ?? size.height;
    let x = centered ? at.x - width / 2 : at.x;
    let y = centered ? at.y - height / 2 : at.y;
    if (this.snap()) {
      x = Math.round(x / GRID) * GRID;
      y = Math.round(y / GRID) * GRID;
    }
    const node: CanvasNode = { id: newId(this.takenIds()), type, ...extra, x: Math.round(x), y: Math.round(y), width, height };
    if (type === 'text' && node.text === undefined) node.text = '';
    this.addNodes([node]);
    return node;
  }

  addEdge(edge: Omit<CanvasEdge, 'id'>): CanvasEdge {
    const e = { id: newId(this.takenIds()), ...edge } as CanvasEdge;
    const d = this.doc();
    this.commit({ nodes: d.nodes, edges: [...d.edges, e] });
    return e;
  }

  deleteSelection(): void {
    const sel = this.selection();
    const edge = this.selectedEdge();
    if (!sel.size && !edge) return;
    const d = this.doc();
    this.commit({
      nodes: d.nodes.filter((n) => !sel.has(n.id)),
      edges: d.edges.filter((e) => e.id !== edge && !sel.has(e.fromNode) && !sel.has(e.toNode)),
    });
    batch(() => {
      this.setSelection(new Set());
      this.setSelectedEdge(null);
      this.setEditing(null);
    });
  }

  select(ids: Iterable<string>, add = false): void {
    batch(() => {
      const next = new Set(add ? this.selection() : []);
      for (const id of ids) next.add(id);
      this.setSelection(next);
      this.setSelectedEdge(null);
    });
  }

  selectEdge(id: string | null): void {
    batch(() => {
      this.setSelection(new Set());
      this.setSelectedEdge(id);
    });
  }

  clearSelection(): void {
    batch(() => {
      if (this.selection().size) this.setSelection(new Set());
      this.setSelectedEdge(null);
      this.setEditing(null);
    });
  }

  selectedNodes(): CanvasNode[] {
    const sel = this.selection();
    return this.doc().nodes.filter((n) => sel.has(n.id));
  }

  /** Selected nodes plus the contents of selected groups, which move together. */
  movingSet(ids: ReadonlySet<string>): Set<string> {
    const out = new Set(ids);
    const nodes = this.doc().nodes;
    for (const n of nodes) if (ids.has(n.id) && n.type === 'group') for (const id of nodesInGroup(nodes, n)) out.add(id);
    return out;
  }

  nudge(dx: number, dy: number): void {
    const moving = this.movingSet(this.selection());
    if (!moving.size) return;
    const patches = new Map<string, Partial<Record<string, unknown>>>();
    for (const n of this.doc().nodes) if (moving.has(n.id)) patches.set(n.id, { x: n.x + dx, y: n.y + dy });
    this.updateNodes(patches, 'nudge');
  }

  setColor(color: string | undefined): void {
    const sel = this.selection();
    const edge = this.selectedEdge();
    if (edge) return this.updateEdge(edge, { color });
    const patches = new Map<string, Partial<Record<string, unknown>>>();
    for (const id of sel) patches.set(id, { color });
    this.updateNodes(patches);
  }

  reorder(where: 'front' | 'back'): void {
    const sel = this.selection();
    const d = this.doc();
    const picked = d.nodes.filter((n) => sel.has(n.id));
    const rest = d.nodes.filter((n) => !sel.has(n.id));
    this.commit({ nodes: where === 'front' ? [...rest, ...picked] : [...picked, ...rest], edges: d.edges });
  }

  alignSelection(mode: AlignMode): void {
    this.applyPositions(align(this.selectedNodes(), mode));
  }

  distributeSelection(axis: 'h' | 'v'): void {
    this.applyPositions(distribute(this.selectedNodes(), axis));
  }

  private applyPositions(pos: Map<string, Point>): void {
    const patches = new Map<string, Partial<Record<string, unknown>>>();
    for (const [id, p] of pos) patches.set(id, { x: p.x, y: p.y });
    this.updateNodes(patches);
  }

  /** Copies of nodes (and the edges between them) with fresh ids, offset by `delta`. */
  cloneNodes(nodes: CanvasNode[], edges: CanvasEdge[], delta: Point): { nodes: CanvasNode[]; edges: CanvasEdge[] } {
    const taken = this.takenIds();
    const map = new Map<string, string>();
    const outNodes = nodes.map((n) => {
      const id = newId(taken);
      taken.add(id);
      map.set(n.id, id);
      return { ...n, id, x: Math.round(n.x + delta.x), y: Math.round(n.y + delta.y) };
    });
    const outEdges: CanvasEdge[] = [];
    for (const e of edges) {
      const from = map.get(e.fromNode);
      const to = map.get(e.toNode);
      if (!from || !to) continue;
      const id = newId(taken);
      taken.add(id);
      outEdges.push({ ...e, id, fromNode: from, toNode: to });
    }
    return { nodes: outNodes, edges: outEdges };
  }

  duplicateSelection(): void {
    const ids = this.movingSet(this.selection());
    const d = this.doc();
    const nodes = d.nodes.filter((n) => ids.has(n.id));
    if (!nodes.length) return;
    const copy = this.cloneNodes(nodes, d.edges, { x: 40, y: 40 });
    this.addNodes(copy.nodes, copy.edges);
  }

  /** Serialized selection for the clipboard: a JSON Canvas fragment. */
  copyText(): { json: string; plain: string } | null {
    const ids = this.movingSet(this.selection());
    const d = this.doc();
    const nodes = d.nodes.filter((n) => ids.has(n.id));
    if (!nodes.length) return null;
    const edges = d.edges.filter((e) => ids.has(e.fromNode) && ids.has(e.toNode));
    const plain = nodes.map((n) => (n.type === 'text' ? String(n.text ?? '') : n.type === 'file' ? String(n.file) : n.type === 'link' ? String(n.url) : String(n.label ?? ''))).join('\n\n');
    return { json: JSON.stringify({ nodes, edges }), plain };
  }

  static readonly CLIP_MIME = CLIP_MIME;

  /** Pastes a JSON Canvas fragment centered on `at`. Returns false when `text` is not one. */
  pasteFragment(text: string, at: Point): boolean {
    let frag: unknown;
    try {
      frag = JSON.parse(text);
    } catch {
      return false;
    }
    const f = frag as { nodes?: unknown; edges?: unknown };
    if (!f || !Array.isArray(f.nodes) || !f.nodes.length) return false;
    const nodes = (f.nodes as CanvasNode[]).filter((n) => n && typeof n.id === 'string' && typeof n.x === 'number');
    const edges = Array.isArray(f.edges) ? (f.edges as CanvasEdge[]) : [];
    const b = bounds(nodes);
    if (!b) return false;
    const copy = this.cloneNodes(nodes, edges, { x: at.x - (b.x + b.width / 2), y: at.y - (b.y + b.height / 2) });
    this.addNodes(copy.nodes, copy.edges);
    return true;
  }

  groupSelection(): void {
    const nodes = this.selectedNodes();
    const b = bounds(nodes);
    if (!b) return;
    const pad = 40;
    const group: CanvasNode = {
      id: newId(this.takenIds()), type: 'group', label: 'Group',
      x: b.x - pad, y: b.y - pad - 20, width: b.width + pad * 2, height: b.height + pad * 2 + 20,
    };
    this.addNodes([group]);
    this.setEditing(`label:${group.id}`);
  }

  /** Turns a text card into a note with the same content. */
  async convertToFile(id: string): Promise<void> {
    const n = this.byId().get(id);
    if (!n || n.type !== 'text') return;
    const text = String(n.text ?? '');
    const first = text.split('\n').find((l) => l.trim())?.replace(/^#+\s*/, '').trim() ?? '';
    const name = sanitizeFileName(first.slice(0, 60)) || 'Untitled';
    const entry = await this.app.files.createNote({ name, content: text, sourcePath: this.path });
    const d = this.doc();
    this.commit({
      nodes: d.nodes.map((m) => (m.id === id ? { ...without(m, 'text'), type: 'file', file: entry.path } : m)),
      edges: d.edges,
    });
    this.app.ui.notice(`Created "${basename(entry.path)}"`);
  }

  private referencesFile(path: string): boolean {
    return this.doc().nodes.some((n) => (n.type === 'file' && n.file === path) || (n.type === 'group' && n.background === path));
  }

  private bumpFile(path: string): void {
    const m = new Map(this.fileVersion());
    m.set(path, (m.get(path) ?? 0) + 1);
    this.setFileVersion(m);
  }

  private retargetFile(oldPath: string, newPath: string): void {
    const patches = new Map<string, Partial<Record<string, unknown>>>();
    for (const n of this.doc().nodes) {
      if (n.type === 'file' && n.file === oldPath) patches.set(n.id, { file: newPath });
      if (n.type === 'group' && n.background === oldPath) patches.set(n.id, { background: newPath });
    }
    this.updateNodes(patches);
  }

  // ---------------------------------------------------------------- viewport

  toWorld(sx: number, sy: number): Point {
    return { x: (sx - this.vp.x) / this.vp.zoom, y: (sy - this.vp.y) / this.vp.zoom };
  }

  toScreen(p: Point): Point {
    return { x: p.x * this.vp.zoom + this.vp.x, y: p.y * this.vp.zoom + this.vp.y };
  }

  setViewport(vp: Viewport): void {
    const zoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, vp.zoom));
    this.vp = { x: vp.x, y: vp.y, zoom };
    this.onViewport();
    this.updateQuantized();
    this.setZoomLabel(Math.round(zoom * 100));
  }

  /** Recomputes the coarse mounted region: the viewport plus a margin, snapped outward to a grid. */
  updateQuantized(): void {
    const z = this.vp.zoom;
    const w = this.size.width / z;
    const h = this.size.height / z;
    const x0 = -this.vp.x / z - w * 0.5;
    const y0 = -this.vp.y / z - h * 0.5;
    const bucket = 2 ** Math.round(Math.log2(z));
    const q = 512 / bucket;
    const qx = Math.floor(x0 / q) * q;
    const qy = Math.floor(y0 / q) * q;
    this.setQuantized({
      x: qx,
      y: qy,
      w: Math.ceil((x0 + w * 2 - qx) / q) * q,
      h: Math.ceil((y0 + h * 2 - qy) / q) * q,
      lite: z < LITE_ZOOM,
    });
  }

  panBy(dx: number, dy: number): void {
    this.setViewport({ x: this.vp.x + dx, y: this.vp.y + dy, zoom: this.vp.zoom });
  }

  zoomAt(sx: number, sy: number, factor: number): void {
    const zoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, this.vp.zoom * factor));
    const w = this.toWorld(sx, sy);
    this.setViewport({ x: sx - w.x * zoom, y: sy - w.y * zoom, zoom });
  }

  /**
   * Fits `r` in the viewport. A fit below `minZoom` is clamped to it and the rect's top-left corner
   * is kept in view, so the content overflows to the right and bottom instead of shrinking.
   */
  zoomToRect(r: Rect, maxZoom = 1, pad = 60, minZoom = MIN_ZOOM): void {
    const fit = Math.min((this.size.width - pad * 2) / Math.max(r.width, 1), (this.size.height - pad * 2) / Math.max(r.height, 1));
    const zoom = Math.min(maxZoom, Math.max(MIN_ZOOM, minZoom, fit));
    const cx = this.size.width / 2 - (r.x + r.width / 2) * zoom;
    const cy = this.size.height / 2 - (r.y + r.height / 2) * zoom;
    this.setViewport({
      x: r.width * zoom > this.size.width - pad * 2 ? pad - r.x * zoom : cx,
      y: r.height * zoom > this.size.height - pad * 2 ? pad - r.y * zoom : cy,
      zoom,
    });
  }

  /** `minZoom` keeps text readable when a board first opens in a small pane; an explicit fit passes none. */
  zoomToFit(minZoom = MIN_ZOOM): void {
    const b = bounds(this.doc().nodes);
    if (b) this.zoomToRect(b, 1, 60, minZoom);
    else this.setViewport({ x: this.size.width / 2, y: this.size.height / 2, zoom: 1 });
  }

  zoomToSelection(): void {
    const b = bounds(this.selectedNodes());
    if (b) this.zoomToRect(b, 1.5);
    else this.zoomToFit();
  }

  /** World point at the center of the viewport. */
  viewCenter(): Point {
    return this.toWorld(this.size.width / 2, this.size.height / 2);
  }

  setSnapPersisted(v: boolean): void {
    this.setSnap(v);
    this.app.settings.setData('canvas', { ...this.app.settings.data<Record<string, unknown>>('canvas', {}), snap: v });
  }
}
