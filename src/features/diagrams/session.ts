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
import { diagramTooLarge } from './model/openLimits';
import { readFrameTheme } from './frameTheme';
import { loadViewSettings } from './viewSettings';

const SAVE_DELAY = 500;
/** Commands a key from the diagram frame never runs: they sync, close many tabs or leave the vault. */
const NOT_FROM_FRAME = /^(sync|git):|^workspace:close-(all|group|others)$|^app:(switch-vault|rename-file|reveal-in-finder|import-obsidian-hotkeys|open-hotkeys-json)$/;
/** What an empty file opens as. */
const NEW_DIAGRAM = '<mxfile host="Tessera"><diagram id="page-1" name="Page 1"><mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/></root></mxGraphModel></diagram></mxfile>';
const SAVE_QUIET = 800;
const SAVE_MAX_WAIT = 10_000;

const EMPTY_SELECTION: SelectionInfo = {
  count: 0, vertices: 0, edges: 0, ids: [], style: {}, mixed: [], shape: null, label: '', link: null, bounds: null,
  containers: false, tables: false, inTable: false, text: false, image: false, locked: false,
};

let codeWarmed = false;

/**
 * Fetches the dialog and embed code once a diagram has opened, so the service worker caches it
 * (`tessera-lazy`) and both work after the connection drops. The engine is already running then.
 */
function warmDiagramCode(): void {
  if (codeWarmed || typeof requestIdleCallback !== 'function') return;
  codeWarmed = true;
  requestIdleCallback(() => {
    void Promise.all([import('./ui/PageSetupDialog'), import('./embed')]).catch(() => {
      codeWarmed = false;
    });
  }, { timeout: 5000 });
}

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
  /**
   * Why the diagram is not editable: 'too-large' before a first open the user can still ask for,
   * 'unreadable' after a file that failed to load. Either way nothing is saved until a good load.
   */
  readonly errorKind: Accessor<'too-large' | 'unreadable' | null>;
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
  private readonly setErrorKind: (v: 'too-large' | 'unreadable' | null) => void;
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
  /** Flushes between their start and their write; a save counts as pending from its first moment. */
  private inflight = 0;
  /** A remote write that found the server offline, kept with its text so a retry needs no engine. */
  private pendingWrite: { path: string; data: string | Uint8Array; base: string | null; seq: number } | null = null;
  /** Counts writes as they start; a retry whose text a later write replaced is dropped. */
  private writeSeq = 0;
  private retryTimer: ReturnType<typeof setTimeout> | undefined;
  private themeKey = '';
  /** Set by "Open anyway": the size gate is skipped for this session. */
  private sizeAllowed = false;
  private disposers: (() => void)[] = [];
  private stopRetry: (() => void) | null = null;
  private theme: FrameTheme | null = null;
  private pointerDown = false;
  private claimed = new Set<string>();
  /** Texts this session wrote recently, so their change events are not taken for outside edits. */
  private written = new Set<string>();
  private pendingChord = false;
  private chordPrefix: string | null = null;
  /** Second keys of the chords the frame may complete, by first key. */
  private chordSeconds = new Map<string, Set<string>>();
  private disposed = false;
  readonly opened = performance.now();
  /** Milliseconds from creating the session to the first paint of the diagram. */
  openMs = 0;

  constructor(readonly app: App, public path: string, host: HTMLElement) {
    this.format = fileFormat(path);
    const signal = <T,>(v: T) => createSignal<T>(v);
    const [loaded, setLoaded] = signal(false);
    const [error, setError] = signal<string | null>(null);
    const [errorKind, setErrorKind] = signal<'too-large' | 'unreadable' | null>(null);
    this.errorKind = errorKind;
    this.setErrorKind = setErrorKind;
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
    e.onLost = () => this.fail('The diagram engine stopped. Close and reopen the diagram.', 'unreadable');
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
      e.on('link', (l) => this.fromUser() && this.onLink(l.href, l.newTab)),
      e.on('key', (k) => this.fromUser() && this.forwardKey(k)),
      e.on('dialog', (d) => this.fromUser() && (d.name === 'edit-style' || d.name === 'edit-connection-points') && app.commands.execute(`diagrams:${d.name}`)),
      app.vault.on('modify', (entry) => {
        if (entry.path === this.path) void this.onExternalModify();
      }),
      app.vault.on('rename', (entry, oldPath) => {
        if (oldPath === this.path) this.path = entry.path;
      }),
      app.commands.on('keymap', () => this.pushKeys()),
      app.commands.on('chord', (c) => {
        this.chordPrefix = c && !c.failed ? c.prefix : null;
        this.pushKeys(this.chordPrefix !== null);
      }),
    );
    // A rename rewrites links on disk; pending edits must land first or the next save reverts it.
    const onFlushRequest = (ev: Event) => (ev as CustomEvent<Promise<unknown>[]>).detail.push(this.flush());
    window.addEventListener('tessera:flush', onFlushRequest);
    this.disposers.push(() => window.removeEventListener('tessera:flush', onFlushRequest));
    // Leaving the page or hiding it starts the save at once instead of after the quiet wait; the
    // web app has no close handshake, so `visibilitychange` is the last dependable moment.
    const onHide = (e: Event) => {
      if (e.type === 'pagehide' || document.visibilityState === 'hidden') void this.flush();
    };
    window.addEventListener('pagehide', onHide);
    document.addEventListener('visibilitychange', onHide);
    this.disposers.push(() => {
      window.removeEventListener('pagehide', onHide);
      document.removeEventListener('visibilitychange', onHide);
    });
  }

  async start(): Promise<void> {
    try {
      const [raw, text] = await Promise.all([this.readFile(), engineStrings(), this.engine.ready]);
      if (this.disposed) return;
      if (text) void this.engine.call('setResources', text).catch(() => {});
      this.applyTheme();
      this.pushKeys();
      void this.engine.call('setInsets', this.insets).catch(() => {});
      // View preferences (units, wheel zoom, guides) are the user's, not the file's, and never write it.
      void this.engine.call('setViewSettings', loadViewSettings(this.app)).catch(() => {});
      if (!(await this.loadText(raw, {}, 'Could not open this diagram'))) return;
      this.openMs = performance.now() - this.opened;
      performance.mark('tessera:diagram-open', { detail: { ms: this.openMs, path: this.path } });
      prewarmEngine();
      warmDiagramCode();
    } catch (err) {
      this.fail(`Could not open this diagram: ${(err as Error).message}`, 'unreadable');
    }
  }

  /**
   * Loads `raw` into the engine after the size check. On success the diagram is editable and
   * `raw` is the saved baseline; on failure the session is read-only and saves nothing.
   */
  private async loadText(raw: string, opts: { keepView?: boolean }, what: string): Promise<boolean> {
    const tooLarge = this.sizeAllowed || this.format !== 'xml' ? null : diagramTooLarge(raw);
    if (tooLarge) {
      this.fail(`This diagram is too large to open. ${tooLarge}`, 'too-large');
      return false;
    }
    try {
      const res = await this.engine.call('load', raw, opts);
      this.lastSaved = this.keyOf(raw);
      batch(() => {
        this.set.pages({ list: res.pages, current: res.current });
        this.set.loaded(true);
        this.set.error(null);
        this.setErrorKind(null);
      });
      return true;
    } catch (err) {
      this.fail(`${what}: ${(err as Error).message}`, 'unreadable');
      return false;
    }
  }

  /** Read-only until a good load: commands, the rail and saving all check `loaded`. */
  private fail(message: string, kind: 'too-large' | 'unreadable'): void {
    clearTimeout(this.saveTimer);
    this.saveTimer = undefined;
    batch(() => {
      this.set.loaded(false);
      this.set.dirty(false);
      this.set.error(message);
      this.setErrorKind(kind);
    });
  }

  /** Reads the file again and opens it; "Open anyway" passes `force` to skip the size check. */
  async reload(force = false): Promise<void> {
    if (force) {
      this.sizeAllowed = true;
      await this.engine.call('setInflateLimit', 0).catch(() => {});
    }
    let raw: string;
    try {
      raw = await this.readFile();
    } catch (err) {
      this.fail(`Could not read the file: ${(err as Error).message}`, 'unreadable');
      return;
    }
    await this.loadText(raw, {}, 'Could not open this diagram');
  }

  /** The text compared with the disk: the file text, or for PNG a digest of its bytes. */
  private keyOf(raw: string): string {
    return this.format === 'png' ? `png:${raw.length}:${hashString(raw)}` : raw;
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

  /** Sends the theme and the skin's preset, skipping the full redraw when neither changed. */
  applyTheme(): void {
    const theme = readFrameTheme(this.engine.element);
    const key = JSON.stringify([theme, this.skin(), this.app.settings.data(`diagrams:preset:${this.skin()}`, '')]);
    if (key === this.themeKey) return;
    this.themeKey = key;
    this.theme = theme;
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
    const seconds = new Map<string, Set<string>>();
    for (const b of this.app.commands.resolved()) {
      if (!b.command || NOT_FROM_FRAME.test(b.command) || !bindingApplies(b, get as never)) continue;
      keys.add(b.chords[0]);
      if (b.chords[1]) {
        if (!seconds.has(b.chords[0])) seconds.set(b.chords[0], new Set());
        seconds.get(b.chords[0])!.add(b.chords[1]);
      }
    }
    this.claimed = keys;
    this.chordSeconds = seconds;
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
    if (!seq) return;
    const allowed = this.pendingChord
      ? seq === 'escape' || (this.chordPrefix !== null && !!this.chordSeconds.get(this.chordPrefix)?.has(seq))
      : this.claimed.has(seq);
    if (!allowed) return;
    const ev = new KeyboardEvent('keydown', { ...init, bubbles: true, cancelable: true, composed: true });
    this.engine.element.dispatchEvent(ev);
  }

  /**
   * Links and keys from the frame act only right after the user did something in it: the frame
   * has focus and the page has transient user activation. A compromised frame cannot open links,
   * create notes or run commands on its own.
   */
  private fromUser(): boolean {
    if (document.activeElement !== this.engine.element) return false;
    const ua = (navigator as Navigator & { userActivation?: { isActive: boolean } }).userActivation;
    return ua ? ua.isActive : false;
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


  /** True from the first moment of a save until its write lands, and while an offline write waits. */
  isDirty(): boolean {
    return this.saveTimer !== undefined || this.inflight > 0 || this.pendingWrite !== null;
  }

  /**
   * Writes pending edits. `saving` is replaced at once, before any await, so close, quit, rename and
   * outside-change handling that wait on it also wait for this serialization.
   */
  flush(): Promise<void> {
    if (this.saveTimer === undefined) return this.saving;
    clearTimeout(this.saveTimer);
    this.saveTimer = undefined;
    // A failed load leaves nothing that may be written.
    if (!this.loaded()) return this.saving;
    this.inflight++;
    const prev = this.saving;
    const run = (async () => {
      try {
        let data: string | Uint8Array;
        try {
          data = await this.encode(await this.engine.call('getXml'));
        } catch (err) {
          this.app.ui.notice(`Could not save the diagram: ${(err as Error).message}`, { kind: 'error' });
          return;
        }
        await prev;
        const key = typeof data === 'string' ? data : this.keyOfBytes(data);
        if (key === this.lastSaved) {
          if (this.saveTimer === undefined) this.set.dirty(false);
          return;
        }
        const base = this.lastSaved;
        this.lastSaved = key;
        this.written.add(key);
        // Only the last few writes can still be on their way back as change events.
        if (this.written.size > 4) this.written.delete(this.written.values().next().value!);
        // A newer text replaces one still waiting for the server.
        this.pendingWrite = null;
        await this.write(this.path, data, base, ++this.writeSeq);
        if (this.saveTimer === undefined && !this.pendingWrite) this.set.dirty(false);
      } catch (err) {
        this.app.ui.notice(`Could not save the diagram: ${(err as Error).message}`, { kind: 'error' });
      } finally {
        this.inflight--;
      }
    })();
    this.saving = run;
    return run;
  }

  private write(path: string, data: string | Uint8Array, base: string | null, seq: number): Promise<void> {
    if (this.app.vault.fs.kind === 'remote') return this.writeRemote(path, data, base, seq);
    return this.app.vault.modify(path, data).then(() => {});
  }

  private keyOfBytes(bytes: Uint8Array): string {
    let s = '';
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return this.keyOf('data:image/png;base64,' + btoa(s));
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

  /** Reads what is on disk in the form `lastSaved` keeps. */
  private async diskKey(path: string): Promise<{ key: string; data: string | Uint8Array } | null> {
    const { vault } = this.app;
    try {
      if (this.format === 'png') {
        const bytes = await vault.readBinary(path);
        return { key: this.keyOfBytes(bytes), data: bytes };
      }
      const text = await vault.read(path);
      return { key: text, data: text };
    } catch (e) {
      if (fsErrorCode(e) === 'ENOENT') return null;
      throw e;
    }
  }

  /** Same policy as canvases on a remote vault: the server's newer copy is kept beside ours. */
  private async writeRemote(path: string, data: string | Uint8Array, base: string | null, seq: number): Promise<void> {
    const { vault } = this.app;
    const key = typeof data === 'string' ? data : this.keyOfBytes(data);
    for (let retry = 0; ; retry++) {
      try {
        const disk = await this.diskKey(path);
        if (disk !== null && disk.key !== base && disk.key !== key) {
          const copy = await createConflictCopy(vault, (exists) => diagramConflictPath(path, new Date(), exists), disk.data);
          this.app.ui.notice(`"${path}" changed on the server while you were editing. Your version is saved; the server's version was kept as "${copy}".`, { timeout: 10000 });
          base = disk.key;
        }
        // Binary files have no text the server can hash, so they are written without the check.
        await vault.modify(path, data, typeof data === 'string' && disk && typeof disk.data === 'string' ? { expect: await writeExpect(disk.data) } : typeof data === 'string' && !disk ? { expect: await writeExpect(null) } : undefined);
        return;
      } catch (err) {
        const code = fsErrorCode(err);
        if (code === 'ECONFLICT' && retry < 3) continue;
        if (code !== 'ECONFLICT' && !isOfflineCode(code)) throw err;
        if (this.lastSaved === key) this.lastSaved = base;
        // Kept with its text: the retry works after the tab closes and the engine is gone.
        this.pendingWrite = { path, data, base, seq };
        this.armRetry();
        return;
      }
    }
  }

  private armRetry(): void {
    clearTimeout(this.retryTimer);
    this.stopRetry?.();
    const retry = () => {
      clearTimeout(this.retryTimer);
      this.stopRetry?.();
      this.stopRetry = null;
      const w = this.pendingWrite;
      if (!w) return;
      this.pendingWrite = null;
      this.inflight++;
      const prev = this.saving;
      this.saving = (async () => {
        try {
          await prev;
          // A save that started after this text was kept wrote a newer one, or keeps it waiting.
          if (w.seq !== this.writeSeq) return;
          if (!this.disposed) this.lastSaved = typeof w.data === 'string' ? w.data : this.keyOfBytes(w.data);
          await this.writeRemote(w.path, w.data, w.base, w.seq);
          if (!this.pendingWrite && this.saveTimer === undefined) this.set.dirty(false);
        } catch (err) {
          this.app.ui.notice(`Could not save the diagram: ${(err as Error).message}`, { kind: 'error' });
        } finally {
          this.inflight--;
        }
      })();
    };
    this.retryTimer = setTimeout(retry, 30_000);
    this.stopRetry = whenRemoteConnects(this.app, retry);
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
    let disk: { key: string; data: string | Uint8Array } | null;
    try {
      disk = await this.diskKey(this.path);
    } catch {
      return;
    }
    if (!disk || disk.key === this.lastSaved || this.written.has(disk.key)) return;
    if (this.loaded() && (this.isDirty() || this.pointerDown || this.editing())) {
      const copy = await createConflictCopy(this.app.vault, (exists) => diagramConflictPath(this.path, new Date(), exists), disk.data);
      this.app.ui.notice(`"${this.path}" changed on disk while you were editing. Your version stays open; the other version was kept as "${copy}".`, { timeout: 10000 });
      this.lastSaved = null;
      this.scheduleSave();
      return;
    }
    const raw = typeof disk.data === 'string' ? disk.data : this.keyOfBytesRaw(disk.data);
    await this.loadText(raw, { keepView: this.loaded() }, 'The diagram changed on disk and could not be read');
  }

  private keyOfBytesRaw(bytes: Uint8Array): string {
    let s = '';
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return 'data:image/png;base64,' + btoa(s);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const d of this.disposers) d();
    this.disposers = [];
    // An offline write keeps its retry; it holds its own text and needs no engine.
    if (!this.pendingWrite) this.stopRetry?.();
    // The last edits are saved before the frame goes away; the view is about to remove it.
    if (this.saveTimer !== undefined || this.inflight > 0) parkEngine(this.engine);
    void this.flush().finally(() => this.engine.dispose());
  }
}

/** djb2 over a string, for comparing PNG files without keeping two copies of their bytes around. */
function hashString(s: string): string {
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36);
}

/** `Name (conflict …).drawio.png` keeps the compound extension, so the copy opens as a diagram. */
export function diagramConflictPath(path: string, when: Date, exists: (p: string) => boolean): string {
  const m = /\.drawio\.(png|svg|xml)$/i.exec(path);
  if (!m) return editorConflictPath(path, when, exists);
  const ext = m[0];
  const stem = path.slice(0, -ext.length);
  return editorConflictPath(`${stem}.drawio`, when, (p) => exists(p.replace(/\.drawio$/, ext))).replace(/\.drawio$/, ext);
}
