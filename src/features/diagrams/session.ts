import { batch, createSignal, type Accessor } from 'solid-js';
import type { App } from '@/core/app';
import { bindingApplies } from '@/core/keybindings/engine';
import { eventToSequenceString } from '@/core/keybindings/keys';
import { createConflictCopy } from '@/core/remote/conflictCopy';
import { fsErrorCode, isOfflineCode } from '@/core/remote/fsErrorCode';
import { whenRemoteConnects } from '@/core/remote/reconnect';
import { writeExpect } from '@/core/remote/writeExpect';
import { editorConflictPath } from '@/editor/doc/registry';
import { EngineFrame, parkEngine, prewarmEngine, takeSpareEngine } from './engine';
import { dataUrlToBytes, fileFormat, type DiagramFileFormat } from './fileFormats';
import { engineStrings, fontFaces } from './frameAssets';
import { defaultPresetId, designPresets, labelFont, skinOf, type DesignPreset, type Skin } from './presets';
import type { FrameTheme, LayerInfo, PageInfo, SelectionInfo } from './protocol';
import { readFrameTheme } from './theme';

const SAVE_DELAY = 500;
/** What an empty file opens as. */
const NEW_DIAGRAM = '<mxfile host="Tessera"><diagram id="page-1" name="Page 1"><mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/></root></mxGraphModel></diagram></mxfile>';
const SAVE_QUIET = 800;
const SAVE_MAX_WAIT = 10_000;

const EMPTY_SELECTION: SelectionInfo = {
  count: 0, vertices: 0, edges: 0, ids: [], style: {}, mixed: [], shape: null, label: '', link: null, bounds: null,
  containers: false, tables: false, text: false, image: false, locked: false,
};

/**
 * One open diagram: the engine frame, the file it edits, saving, and the state the panels show.
 * Saving follows the canvas: a debounced write after each real change, a flush before renames and
 * on close, and on a remote vault a conflict copy when the server's file changed meanwhile.
 * Opening a file never writes it; only a change made in the editor marks it dirty.
 */
export class DiagramSession {
  readonly engine: EngineFrame;
  readonly loaded: Accessor<boolean>;
  readonly error: Accessor<string | null>;
  readonly pages: Accessor<{ list: PageInfo[]; current: number }>;
  readonly layers: Accessor<{ list: LayerInfo[]; current: string }>;
  readonly selection: Accessor<SelectionInfo>;
  readonly scale: Accessor<number>;
  readonly history: Accessor<{ undo: boolean; redo: boolean }>;
  readonly editing: Accessor<boolean>;
  readonly tool: Accessor<string>;
  readonly painter: Accessor<boolean>;
  readonly dirty: Accessor<boolean>;
  /** True while the current page holds no shapes. */
  readonly empty: Accessor<boolean>;
  /** The look new shapes take, from the design presets of the active skin. */
  readonly preset: Accessor<string>;
  private readonly setPresetId: (v: string) => void;
  private readonly set: {
    loaded: (v: boolean) => void; error: (v: string | null) => void; pages: (v: { list: PageInfo[]; current: number }) => void;
    layers: (v: { list: LayerInfo[]; current: string }) => void; selection: (v: SelectionInfo) => void; scale: (v: number) => void;
    history: (v: { undo: boolean; redo: boolean }) => void; editing: (v: boolean) => void; tool: (v: string) => void;
    painter: (v: boolean) => void; dirty: (v: boolean) => void; empty: (v: boolean) => void;
  };
  readonly format: DiagramFileFormat;
  /** Opens the diagram editor's context menu; the view sets it. */
  onContextMenu: (x: number, y: number, target: string) => void = () => {};
  onLink: (href: string, newTab: boolean) => void = () => {};
  /** Canvas space the view's panels cover; sent before the first fit. */
  insets = { left: 72, right: 0, top: 64, bottom: 64 };
  /** Text last read from or written to disk. */
  private lastSaved: string | null = null;
  private saveTimer: ReturnType<typeof setTimeout> | undefined;
  /** When the user last panned, zoomed or pressed the pointer in the canvas. */
  private lastActivity = 0;
  /** When the oldest unsaved edit was made; bounds how long quiet-waiting can postpone a save. */
  private pendingSince = 0;
  private saving: Promise<void> = Promise.resolve();
  private disposers: (() => void)[] = [];
  private stopRetry: (() => void) | null = null;
  private theme: FrameTheme | null = null;
  private pointerDown = false;
  private claimed = new Set<string>();
  /** Texts this session wrote recently, so their change events are not taken for outside edits. */
  private written = new Set<string>();
  private pendingChord = false;
  private disposed = false;
  readonly opened = performance.now();
  /** Milliseconds from creating the session to the first paint of the diagram. */
  openMs = 0;

  constructor(readonly app: App, public path: string, host: HTMLElement) {
    this.format = fileFormat(path);
    const signal = <T,>(v: T) => createSignal<T>(v);
    const [loaded, setLoaded] = signal(false);
    const [error, setError] = signal<string | null>(null);
    const [pages, setPages] = signal<{ list: PageInfo[]; current: number }>({ list: [], current: 0 });
    const [layers, setLayers] = signal<{ list: LayerInfo[]; current: string }>({ list: [], current: '' });
    const [selection, setSelection] = signal<SelectionInfo>(EMPTY_SELECTION);
    const [scale, setScale] = signal(1);
    const [history, setHistory] = signal({ undo: false, redo: false });
    const [editing, setEditing] = signal(false);
    const [tool, setTool] = signal('select');
    const [painter, setPainter] = signal(false);
    const [dirty, setDirty] = signal(false);
    const [preset, setPreset] = signal('');
    const [empty, setEmpty] = signal(false);
    this.empty = empty;
    this.preset = preset;
    this.setPresetId = setPreset;
    this.loaded = loaded;
    this.error = error;
    this.pages = pages;
    this.layers = layers;
    this.selection = selection;
    this.scale = scale;
    this.history = history;
    this.editing = editing;
    this.tool = tool;
    this.painter = painter;
    this.dirty = dirty;
    this.set = { loaded: setLoaded, error: setError, pages: setPages, layers: setLayers, selection: setSelection, scale: setScale, history: setHistory, editing: setEditing, tool: setTool, painter: setPainter, dirty: setDirty, empty: setEmpty };

    this.engine = takeSpareEngine(host) ?? new EngineFrame(host);
    const e = this.engine;
    this.disposers.push(
      e.on('changed', (h) => {
        this.set.history({ undo: h.undo, redo: h.redo });
        this.set.empty(h.empty);
        if (this.loaded() && h.edit) this.scheduleSave();
      }),
      e.on('selection', (s) => this.set.selection(s)),
      e.on('pages', (p) => this.set.pages(p)),
      e.on('layers', (l) => this.set.layers(l)),
      e.on('view', (v) => {
        this.lastActivity = performance.now();
        this.set.scale(v.scale);
      }),
      e.on('editing', (v) => this.set.editing(v.active)),
      e.on('tool', (v) => this.set.tool(v.tool)),
      e.on('painter', (v) => this.set.painter(v.active)),
      e.on('pointer', (v) => {
        this.pointerDown = v.down;
        this.lastActivity = performance.now();
      }),
      e.on('contextmenu', (m) => {
        const r = e.element.getBoundingClientRect();
        this.onContextMenu(m.x + r.left, m.y + r.top, m.target);
      }),
      e.on('link', (l) => this.onLink(l.href, l.newTab)),
      e.on('key', (k) => this.forwardKey(k)),
      app.vault.on('modify', (entry) => {
        if (entry.path === this.path) void this.onExternalModify();
      }),
      app.vault.on('rename', (entry, oldPath) => {
        if (oldPath === this.path) this.path = entry.path;
      }),
      app.commands.on('keymap', () => this.pushKeys()),
      app.commands.on('chord', (c) => this.pushKeys(!!c && !c.failed && c.prefix !== null)),
    );
    // A rename rewrites links on disk; pending edits must land first or the next save reverts it.
    const onFlushRequest = (ev: Event) => (ev as CustomEvent<Promise<unknown>[]>).detail.push(this.flush());
    window.addEventListener('tessera:flush', onFlushRequest);
    this.disposers.push(() => window.removeEventListener('tessera:flush', onFlushRequest));
  }

  async start(): Promise<void> {
    try {
      const [raw, text] = await Promise.all([this.readFile(), engineStrings(), this.engine.ready]);
      if (this.disposed) return;
      if (text) void this.engine.call('setResources', text).catch(() => {});
      this.applyTheme();
      this.pushKeys();
      void this.engine.call('setInsets', this.insets).catch(() => {});
      this.lastSaved = raw;
      const res = await this.engine.call('load', raw, {});
      batch(() => {
        this.set.pages({ list: res.pages, current: res.current });
        this.set.loaded(true);
        this.set.error(null);
      });
      this.openMs = performance.now() - this.opened;
      performance.mark('tessera:diagram-open', { detail: { ms: this.openMs, path: this.path } });
      prewarmEngine();
    } catch (err) {
      this.set.error(`Could not open this diagram: ${(err as Error).message}`);
    }
  }

  private async readFile(): Promise<string> {
    if (this.format === 'png') {
      const bytes = await this.app.vault.readBinary(this.path);
      if (!bytes.length) return NEW_DIAGRAM;
      let s = '';
      for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
      return 'data:image/png;base64,' + btoa(s);
    }
    const text = await this.app.vault.read(this.path);
    // An empty file is a new diagram.
    return text.trim() ? text : NEW_DIAGRAM;
  }

  applyTheme(): void {
    this.theme = readFrameTheme(this.engine.element);
    void this.engine.call('setTheme', this.theme).catch(() => {});
    this.applyPreset();
  }

  skin(): Skin {
    return skinOf(this.app.settings.store.appearance.themeName);
  }

  /** The skin's design presets, with labels in the theme's font. */
  presets(): DesignPreset[] {
    const skin = this.skin();
    const cs = getComputedStyle(this.engine.element.parentElement ?? document.body);
    // Editorial sets its diagrams in the reading serif; the other skins in their interface face.
    const stack = cs.getPropertyValue(skin === 'editorial' ? '--font-text' : '--font-interface');
    return designPresets(skin, labelFont(stack, skin));
  }

  /** Gives new shapes the chosen look of the active skin and sends the font it names to the frame. */
  applyPreset(id?: string): void {
    const skin = this.skin();
    if (id) this.app.settings.setData(`diagrams:preset:${skin}`, id);
    const want = id ?? this.app.settings.data(`diagrams:preset:${skin}`, defaultPresetId(skin));
    const list = this.presets();
    const p = list.find((x) => x.id === want) ?? list[0];
    this.setPresetId(p.id);
    void this.engine.call('setDefaultStyles', p.vertex, p.edge).catch(() => {});
    const family = p.vertex.fontFamily?.split(',')[0]?.trim();
    if (family) void fontFaces(family).then((fonts) => (fonts.length ? this.engine.call('addFonts', fonts) : undefined)).catch(() => {});
  }

  /** Keys the app's keymap handles while a diagram has focus; the frame sends those here. */
  private pushKeys(pending = false): void {
    const get = (key: string): unknown => {
      switch (key) {
        case 'diagramFocus': return true;
        case 'activeViewType': return 'diagram';
        case 'isMac': return this.app.commands.os === 'mac';
        case 'isWindows': return this.app.commands.os === 'windows';
        case 'isLinux': return this.app.commands.os === 'linux';
        default: return false;
      }
    };
    const keys = new Set<string>();
    for (const b of this.app.commands.resolved()) if (b.command && bindingApplies(b, get as never)) keys.add(b.chords[0]);
    this.claimed = keys;
    this.pendingChord = pending;
    void this.engine.call('setClaimedKeys', [...keys], pending).catch(() => {});
  }

  /**
   * Replays a key the frame forwarded on the frame element, where the app's key handler sees it.
   * The frame is untrusted, so only keys the keymap claimed are replayed, checked again here.
   */
  private forwardKey(k: { key: string; code: string; ctrlKey: boolean; shiftKey: boolean; altKey: boolean; metaKey: boolean; repeat: boolean }): void {
    const init = { key: String(k.key), code: String(k.code), ctrlKey: !!k.ctrlKey, shiftKey: !!k.shiftKey, altKey: !!k.altKey, metaKey: !!k.metaKey, repeat: !!k.repeat };
    const seq = eventToSequenceString(init);
    if (!seq || (!this.pendingChord && !this.claimed.has(seq))) return;
    const ev = new KeyboardEvent('keydown', { ...init, bubbles: true, cancelable: true, composed: true });
    this.engine.element.dispatchEvent(ev);
  }

  // ---------------------------------------------------------------- saving

  private scheduleSave(): void {
    this.set.dirty(true);
    if (this.saveTimer === undefined) this.pendingSince = performance.now();
    this.armSave(SAVE_DELAY);
  }

  /**
   * Serializing a large diagram takes a long frame, so a save waits until the pointer is up and
   * the view has been still for SAVE_QUIET ms; a drag saves once and panning right after an edit
   * stays smooth. SAVE_MAX_WAIT caps the wait.
   */
  private armSave(delay: number): void {
    clearTimeout(this.saveTimer);
    const timer = setTimeout(async () => {
      // Ctrl+wheel zoom reports no view change until it settles, so the frame's own input clock decides.
      const frameAge = await this.engine.call('inputAge').catch(() => Infinity);
      if (this.saveTimer !== timer) return;
      const now = performance.now();
      const quietFor = Math.min(now - this.lastActivity, frameAge);
      const busy = this.pointerDown || quietFor < SAVE_QUIET;
      if (busy && now - this.pendingSince < SAVE_MAX_WAIT) this.armSave(this.pointerDown ? SAVE_DELAY : SAVE_QUIET - quietFor);
      else void this.flush();
    }, Math.max(16, delay));
    this.saveTimer = timer;
  }


  isDirty(): boolean {
    return this.saveTimer !== undefined;
  }

  async flush(): Promise<void> {
    if (this.saveTimer === undefined) return this.saving;
    clearTimeout(this.saveTimer);
    this.saveTimer = undefined;
    let text: string | Uint8Array;
    try {
      const xml = await this.engine.call('getXml');
      text = await this.encode(xml);
    } catch (err) {
      this.app.ui.notice(`Could not save the diagram: ${(err as Error).message}`, { kind: 'error' });
      return this.saving;
    }
    const key = typeof text === 'string' ? text : null;
    if (key !== null && key === this.lastSaved) {
      this.set.dirty(false);
      return this.saving;
    }
    const base = this.lastSaved;
    this.lastSaved = key;
    if (key !== null) {
      this.written.add(key);
      // Only the last few writes can still be on their way back as change events.
      if (this.written.size > 4) this.written.delete(this.written.values().next().value!);
    }
    const path = this.path;
    const remote = this.app.vault.fs.kind === 'remote';
    this.saving = this.saving
      .then((): Promise<unknown> => (remote && typeof text === 'string' ? this.writeRemote(path, text, base) : this.app.vault.modify(path, text)))
      .then(
        () => {
          if (this.saveTimer === undefined) this.set.dirty(false);
        },
        (err) => this.app.ui.notice(`Could not save the diagram: ${(err as Error).message}`, { kind: 'error' }),
      );
    return this.saving;
  }

  private async encode(xml: string): Promise<string | Uint8Array> {
    if (this.format === 'xml') return xml;
    if (this.format === 'svg') {
      const svg = await this.engine.call('exportDiagram', { format: 'svg', embed: true, theme: 'light', border: 10 });
      return svg;
    }
    const data = await this.engine.call('exportPng', { format: 'png', embed: true, theme: 'light', scale: 1, border: 10 });
    return dataUrlToBytes(data);
  }

  /** Same policy as canvases on a remote vault: the server's newer copy is kept beside ours. */
  private async writeRemote(path: string, text: string, base: string | null): Promise<void> {
    const { vault } = this.app;
    for (let retry = 0; ; retry++) {
      try {
        const disk = await vault.read(path).catch((e) => (fsErrorCode(e) === 'ENOENT' ? null : Promise.reject(e)));
        if (disk !== null && disk !== base && disk !== text) {
          const copy = await createConflictCopy(vault, (exists) => editorConflictPath(path, new Date(), exists), disk);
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
        clearTimeout(this.saveTimer);
        this.saveTimer = setTimeout(() => void this.flush(), 30_000);
        this.stopRetry?.();
        this.stopRetry = whenRemoteConnects(this.app, () => void this.flush());
        return;
      }
    }
  }

  /**
   * The file changed on disk (sync, Git, another window). Without local edits the diagram reloads
   * in place, keeping the page and view. With local edits, ours stays open and is saved, and the
   * other version is kept as a conflict copy so nothing is lost.
   */
  private async onExternalModify(): Promise<void> {
    // Saves started while waiting must land first, or our own earlier write reads as foreign.
    for (let s = this.saving; ; s = this.saving) {
      await s;
      if (s === this.saving) break;
    }
    if (this.format === 'png') return;
    let text: string;
    try {
      text = await this.app.vault.read(this.path);
    } catch {
      return;
    }
    if (text === this.lastSaved || this.written.has(text)) return;
    if (this.isDirty() || this.pointerDown || this.editing()) {
      const copy = await createConflictCopy(this.app.vault, (exists) => editorConflictPath(this.path, new Date(), exists), text);
      this.app.ui.notice(`"${this.path}" changed on disk while you were editing. Your version stays open; the other version was kept as "${copy}".`, { timeout: 10000 });
      this.lastSaved = null;
      this.scheduleSave();
      return;
    }
    this.lastSaved = text;
    try {
      const res = await this.engine.call('load', text, { keepView: true });
      this.set.pages({ list: res.pages, current: res.current });
    } catch (err) {
      this.set.error(`The diagram changed on disk and could not be read: ${(err as Error).message}`);
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const d of this.disposers) d();
    this.disposers = [];
    this.stopRetry?.();
    // The last edits are saved before the frame goes away; the view is about to remove it.
    if (this.saveTimer !== undefined) parkEngine(this.engine);
    void this.flush().finally(() => this.engine.dispose());
  }
}
