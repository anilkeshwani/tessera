import { Annotation, EditorSelection, EditorState, Prec, Transaction, type ChangeSet, type Range, type Text } from '@codemirror/state';
import { Decoration, EditorView, ViewPlugin, keymap, type DecorationSet, type ViewUpdate } from '@codemirror/view';
import { completionStatus } from '@codemirror/autocomplete';
import { searchPanelOpen } from '@codemirror/search';
import type { App } from '@/core/app';
import { basename } from '@/core/path';
import type { DocModel, DocPeer, DocRegistry } from '../doc/registry';
import { minimalChange } from '../doc/registry';
import { createCompartments, createExtensions } from '../cm/setup';
import { refreshLive, type LiveContext } from '../live/context';
import { embedTarget, mapLocal, mapRemote, resolveEmbedRange, toFullChanges, violatesLocks, type EmbedRange, type EmbedTarget, type LockedSpan } from './range';
import type { EntryPoint } from './host';

export type SessionExit = 'escape' | 'up' | 'down' | 'gone';

export interface SessionOptions {
  mode?: 'live' | 'visual';
  app: App;
  docs: DocRegistry;
  /** Vault path of the embedded note. */
  path: string;
  /** "", "#Heading" or "#^block". */
  subpath: string;
  /** Depth of this editor: 1 inside a note's own editor. */
  depth: number;
  /** Paths of the notes whose editors contain this one, outermost first. */
  chain: readonly string[];
  openSource(e?: MouseEvent): void;
  onExit(how: SessionExit): void;
  onResize(): void;
  setNestedEditor(view: EditorView | null): void;
}

const remote = Annotation.define<boolean>();

/**
 * An editor for the embedded range of a note, nested in the embed widget of another editor. It is
 * one more peer of the note's shared document: edits go through `DocModel.applyLocal`, so other
 * views, autosave, merges and conflict copies all apply. Edits made elsewhere map into it.
 */
export class EmbedSession {
  readonly dom: HTMLElement;
  view: EditorView | null = null;
  readonly ready: Promise<boolean>;
  error: string | null = null;
  private readonly model: DocModel;
  private readonly target: EmbedTarget;
  private range: EmbedRange | null = null;
  /** The document as of the last change this session saw. */
  private full: Text | null = null;
  private destroyed = false;
  private resize: ResizeObserver | null = null;
  private readonly peer: DocPeer;

  constructor(private readonly opts: SessionOptions) {
    this.dom = document.createElement('div');
    this.dom.className = 'lp-embed-editor';
    this.target = embedTarget(opts.subpath);
    this.model = opts.docs.acquire(opts.path);
    this.peer = {
      applyRemote: (c) => this.onRemote(c),
      applyReload: (c) => this.onRemote(c),
      onRename: () => this.view?.dispatch({ effects: refreshLive.of(null) }),
      onDelete: () => this.opts.onExit('gone'),
    };
    this.model.peers.add(this.peer);
    this.ready = this.model.loaded.then(() => this.start());
  }

  get path(): string {
    return this.model.path;
  }

  /** Text of the source shown in this editor, for tests and commands. */
  get rangeText(): string {
    return this.view?.state.doc.toString() ?? '';
  }

  private start(): boolean {
    if (this.destroyed) return false;
    const name = basename(this.opts.path);
    if (this.model.loadError) {
      this.error = `"${name}" could not be opened for editing: ${this.model.loadError.message}`;
      return false;
    }
    const range = resolveEmbedRange(this.model.doc.toString(), this.target);
    if (!range) {
      this.error = `"${this.opts.subpath.replace(/^#\^?/, '')}" was not found in "${name}".`;
      return false;
    }
    this.range = range;
    this.full = this.model.doc;
    this.view = this.createView(this.model.doc.sliceString(range.from, range.to));
    // Captured on the wrapper, ahead of the completion keymap, which takes Escape even for a request nobody can see.
    this.dom.addEventListener('keydown', (e) => {
      const v = this.view;
      if (!v || e.key !== 'Escape' || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey || (e.target as Element).closest?.('.lp-embed-editor') !== this.dom || !v.contentDOM.contains(e.target as Node)) return;
      if (completionStatus(v.state) === 'active' || searchPanelOpen(v.state) || v.state.selection.ranges.length > 1) return;
      e.preventDefault();
      e.stopPropagation();
      this.opts.onExit('escape');
    }, true);
    this.resize = new ResizeObserver(() => this.opts.onResize());
    this.resize.observe(this.dom);
    return true;
  }

  private createView(text: string): EditorView {
    const app = this.opts.app;
    const s = app.settings.store;
    // Gutters and the readable width belong to the note around the embed.
    const settings = {
      ...s,
      editor: { ...s.editor, lineNumbers: false, foldHeadings: false, foldIndent: false },
      appearance: { ...s.appearance, readableLineLength: false },
    };
    const ctx: LiveContext = {
      app,
      path: () => this.model.path,
      resolve: (linkpath) => app.metadata.resolve(linkpath, this.model.path),
      properties: () => (this.range?.frontmatterOnly ? 'visible' : 'hidden'),
      showInlineTitle: () => false,
      backlinksInDocument: () => false,
      embedDepth: this.opts.depth,
      embedChain: this.opts.chain,
      setNestedEditor: (v) => this.opts.setNestedEditor(v ?? (this.view?.hasFocus ? this.view : null)),
    };
    const exitKeys = Prec.high(keymap.of([
      { key: 'ArrowUp', run: (v) => this.arrowExit(v, -1) },
      { key: 'ArrowDown', run: (v) => this.arrowExit(v, 1) },
    ]));
    return new EditorView({
      parent: this.dom,
      doc: text,
      extensions: createExtensions(app, ctx, settings, this.opts.mode ?? 'live', createCompartments(), [
        EditorView.updateListener.of((u) => this.onUpdate(u)),
        EditorState.changeFilter.of((tr) => {
          if (tr.annotation(remote) || !this.range?.locked.length) return true;
          return !violatesLocks(this.relativeLocks(), tr.changes);
        }),
        exitKeys,
        lockMarks(() => this.relativeLocks()),
        EditorView.editorAttributes.of({ class: 'is-embed-editor' }),
      ]),
    });
  }

  private relativeLocks(): LockedSpan[] {
    const r = this.range;
    if (!r) return [];
    return r.locked.map((l) => ({ ...l, from: l.from - r.from, to: l.to - r.from }));
  }

  /** Leaves through the top or bottom when the caret is on the first or last visual line. */
  private arrowExit(v: EditorView, dir: -1 | 1): boolean {
    const sel = v.state.selection;
    if (sel.ranges.length > 1 || !sel.main.empty || completionStatus(v.state) === 'active') return false;
    const head = sel.main.head;
    const edge = dir < 0 ? 0 : v.state.doc.length;
    const here = v.coordsAtPos(head);
    const there = v.coordsAtPos(edge);
    if (!here || !there) return false;
    const sameLine = dir < 0 ? here.top <= there.top + 2 : here.bottom >= there.bottom - 2;
    if (!sameLine) return false;
    this.opts.onExit(dir < 0 ? 'up' : 'down');
    return true;
  }

  private onUpdate(u: ViewUpdate): void {
    if (u.focusChanged) {
      if (u.view.hasFocus) this.opts.setNestedEditor(u.view);
      else void this.model.flush();
    }
    if (!u.docChanged || !this.range || !this.full) return;
    if (u.transactions.every((tr) => tr.annotation(remote))) return;
    if (this.full !== this.model.doc) {
      // Never expected: every change to the model reaches this peer first.
      this.resync();
      return;
    }
    const full = toFullChanges(this.range, u.changes, this.full.length);
    this.range = mapLocal(this.range, full);
    this.model.applyLocal(this.peer, full);
    this.full = this.model.doc;
  }

  private onRemote(changes: ChangeSet): void {
    const old = this.full;
    this.full = this.model.doc;
    if (!this.view || !this.range || !old || old.length !== changes.length) {
      if (this.view) this.resync();
      return;
    }
    const res = mapRemote(this.range, changes, old, this.model.doc, this.target);
    if (!res) {
      this.range = null;
      this.opts.onExit('gone');
      return;
    }
    this.range = res.range;
    if (!res.sub.empty) this.view.dispatch({ changes: res.sub, annotations: [remote.of(true), Transaction.addToHistory.of(false)] });
    if (this.view.state.doc.length !== this.range.to - this.range.from) this.resync();
  }

  /** Re-reads the range from the model and makes the editor match it. */
  private resync(): void {
    if (!this.view) return;
    this.full = this.model.doc;
    const range = resolveEmbedRange(this.model.doc.toString(), this.target, this.range?.from);
    if (!range) {
      this.range = null;
      this.opts.onExit('gone');
      return;
    }
    this.range = range;
    const change = minimalChange(this.view.state.doc.toString(), this.model.doc.sliceString(range.from, range.to));
    if (change) this.view.dispatch({ changes: change, annotations: [remote.of(true), Transaction.addToHistory.of(false)] });
  }

  openSource(e?: MouseEvent): void {
    this.opts.openSource(e);
  }

  /** Called when the widget puts the editor into the document. */
  attached(): void {
    this.view?.requestMeasure();
  }

  focus(entry: EntryPoint): void {
    const v = this.view;
    if (!v) return;
    v.focus();
    let pos: number;
    if (entry === 'start') pos = 0;
    else if (entry === 'end') pos = v.state.doc.length;
    else if ('line' in entry) pos = this.posForSource(v.state.doc, entry);
    else pos = v.posAtCoords(entry) ?? 0;
    v.dispatch({ selection: EditorSelection.cursor(pos), scrollIntoView: true });
  }

  /** Offset in this editor of a click on rendered content: the source lines it came from and the text before it. */
  private posForSource(doc: Text, at: { line: number; lineEnd: number; before: string }): number {
    if (!this.range) return 0;
    const first = this.model.doc.lineAt(this.range.from).number - 1;
    const lines: { from: number; text: string }[] = [];
    for (let l = at.line; l <= at.lineEnd; l++) {
      const n = l - first + 1;
      if (n >= 1 && n <= doc.lines) lines.push(doc.line(n));
    }
    if (!lines.length) return 0;
    const before = at.before;
    for (const len of [before.length, 12, 6, 3]) {
      if (len === 0 || len > before.length) continue;
      const tail = before.slice(-len);
      for (const line of lines) {
        const i = line.text.indexOf(tail);
        if (i >= 0) return line.from + i + tail.length;
      }
    }
    return before ? lines[0].from + lines[0].text.length : lines[0].from;
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.resize?.disconnect();
    if (this.view) {
      this.opts.setNestedEditor(null);
      this.view.destroy();
      this.view = null;
    }
    this.model.peers.delete(this.peer);
    this.opts.docs.release(this.model);
  }
}

const lockMark = Decoration.mark({ class: 'lp-embed-locked', attributes: { title: 'Edit this line in its note' } });

/** Marks the locked heading line or block id, so it reads as part of the frame. */
function lockMarks(locks: () => LockedSpan[]) {
  return ViewPlugin.fromClass(class {
    decorations: DecorationSet;
    constructor(view: EditorView) {
      this.decorations = this.build(view);
    }
    update(u: ViewUpdate) {
      // Local edits update the range only after this runs, so they map the marks; remote ones re-resolve first.
      if (u.transactions.some((tr) => tr.annotation(remote))) this.decorations = this.build(u.view);
      else if (u.docChanged) this.decorations = this.decorations.map(u.changes);
    }
    build(view: EditorView): DecorationSet {
      const out: Range<Decoration>[] = [];
      for (const l of locks()) if (l.to > l.from && l.to <= view.state.doc.length) out.push(lockMark.range(l.from, l.to));
      return Decoration.set(out, true);
    }
  }, { decorations: (p) => p.decorations });
}
