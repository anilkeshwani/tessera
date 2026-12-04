import { Prec, StateEffect, StateField, type EditorState, type Extension } from '@codemirror/state';
import { EditorView, ViewPlugin, keymap, type ViewUpdate } from '@codemirror/view';
import { ensureSyntaxTree, syntaxTree } from '@codemirror/language';
import { basename } from '@/core/path';
import { folderNote } from '@/core/folderNotes';
import { ctxOf, refreshLive, visualMode } from '../live/context';
import { embedKind, parseWikilinkInner, wikilinkDisplay } from '../syntax/patterns';
import { lucideIcon } from '../render/icons';
import { openDocs } from '../doc/openDocs';
import type { EmbedSession, SessionExit } from './session';

/** Embeds nested deeper than this inside embed editors render read-only. */
export const MAX_EDIT_DEPTH = 3;

export interface EmbedSpan {
  from: number;
  to: number;
  linktext: string;
  alias?: string;
}

interface Editing {
  from: number;
  to: number;
  /** Source text of the embed, so an edit that rewrites the link ends the session. */
  text: string;
}

const startEdit = StateEffect.define<{ from: number; to: number }>();
const stopEdit = StateEffect.define<null>();

/** The embed of this editor that is open for editing, mapped through edits to the host note. */
export const embedEditField = StateField.define<Editing | null>({
  create: () => null,
  update(value, tr) {
    for (const e of tr.effects) {
      if (e.is(startEdit)) value = { from: e.value.from, to: e.value.to, text: tr.state.sliceDoc(e.value.from, e.value.to) };
      else if (e.is(stopEdit)) value = null;
    }
    if (value && tr.docChanged) {
      const from = tr.changes.mapPos(value.from, 1);
      const to = tr.changes.mapPos(value.to, -1);
      if (tr.state.sliceDoc(from, to) !== value.text) return null;
      value = { ...value, from, to };
    }
    return value;
  },
});

export function editInPlaceEnabled(state: EditorState): boolean {
  return ctxOf(state).app?.settings.store.editor.editEmbedsInPlace !== false;
}

export function isEditingEmbedAt(state: EditorState, from: number): boolean {
  return state.field(embedEditField, false)?.from === from;
}

/** Embeds whose source lies in [from, to], in document order. */
export function embedsIn(state: EditorState, from: number, to: number): EmbedSpan[] {
  const out: EmbedSpan[] = [];
  const tree = ensureSyntaxTree(state, to, 200) ?? syntaxTree(state);
  tree.iterate({
    from,
    to,
    enter: (n) => {
      if (n.name !== 'Embed') return;
      const parsed = parseWikilinkInner(state.sliceDoc(n.from + 3, n.to - 2));
      out.push({ from: n.from, to: n.to, linktext: parsed.linktext, alias: parsed.alias });
      return false;
    },
  });
  return out;
}

/** The embed whose source contains `pos`, or else the first embed on that line. */
export function embedNear(state: EditorState, pos: number): EmbedSpan | null {
  const line = state.doc.lineAt(pos);
  const all = embedsIn(state, line.from, line.to);
  return all.find((e) => e.from <= pos && pos <= e.to) ?? all[0] ?? null;
}

export type Editability = { editable: true; path: string } | { editable: false; reason?: string };

/** Whether the embed `linktext` in this editor may open an editor, and on which file. */
export function embedEditability(state: EditorState, linktext: string): Editability {
  const ctx = ctxOf(state);
  const app = ctx.app;
  if (!app || !editInPlaceEnabled(state) || !openDocs(app)) return { editable: false };
  const { path: linkpath } = parseWikilinkInner(linktext);
  let path = linkpath ? app.metadata.resolve(linkpath, ctx.path()) : ctx.path();
  if (path && app.vault.get(path)?.isFolder) path = folderNote(app.vault, app.settings.store.files, path);
  if (!path || embedKind(path) !== 'note') return { editable: false };
  if ((ctx.embedDepth ?? 0) + 1 > MAX_EDIT_DEPTH) return { editable: false, reason: 'Nested too deeply to edit here. Open the note to edit it.' };
  if (path === ctx.path() || ctx.embedChain?.includes(path)) return { editable: false, reason: 'This note contains the embed around it. Open the note to edit it.' };
  return { editable: true, path };
}

/**
 * Where the caret goes when an embed opens: its start or end, a point on screen, or a place in the
 * rendered content given as source lines (zero-based, whole file) and the text before the click.
 */
export type EntryPoint = { x: number; y: number } | { line: number; lineEnd: number; before: string } | 'start' | 'end';

/** The source place of a click on rendered embed content inside `content`, for `EntryPoint`. */
export function entryFromClick(content: HTMLElement, e: MouseEvent): EntryPoint {
  let sec = (e.target as Element).closest<HTMLElement>('.md-section');
  // The click may be inside an embed nested in this one; use this embed's own section.
  while (sec && sec.parentElement !== content) sec = sec.parentElement?.closest<HTMLElement>('.md-section') ?? null;
  const line = Number(sec?.dataset.lineStart);
  const lineEnd = Number(sec?.dataset.lineEnd);
  if (!sec || Number.isNaN(line)) return { x: e.clientX, y: e.clientY };
  let before = '';
  const doc = content.ownerDocument as Document & { caretRangeFromPoint?(x: number, y: number): Range | null };
  const r = doc.caretRangeFromPoint?.(e.clientX, e.clientY);
  if (r && r.startContainer.nodeType === 3 && sec.contains(r.startContainer)) before = (r.startContainer.textContent ?? '').slice(0, r.startOffset).slice(-24);
  return { line, lineEnd: Number.isNaN(lineEnd) ? line : lineEnd, before };
}

class EmbedEditHost {
  session: EmbedSession | null = null;
  /** Element of the editing widget that holds the session's editor. */
  private mount: HTMLElement | null = null;
  /** Bumped by each start, so a slow load that was superseded does not open. */
  seq = 0;
  /** An embed being opened, mapped through host edits while its editor loads. */
  pending: { from: number; to: number; text: string } | null = null;
  private offOutside: (() => void) | null = null;
  destroyed = false;

  constructor(readonly view: EditorView) {}

  update(u: ViewUpdate): void {
    if (this.pending && u.docChanged) {
      const from = u.changes.mapPos(this.pending.from, 1);
      const to = u.changes.mapPos(this.pending.to, -1);
      this.pending = u.state.sliceDoc(from, to) === this.pending.text ? { ...this.pending, from, to } : null;
    }
    if (u.startState.field(embedEditField) && !u.state.field(embedEditField)) this.drop();
  }

  attach(el: HTMLElement): void {
    this.mount = el;
    if (this.session) {
      el.replaceChildren(this.session.dom);
      this.session.attached();
    }
  }

  detach(el: HTMLElement): void {
    if (this.mount === el) this.mount = null;
  }

  adopt(session: EmbedSession): void {
    this.session = session;
    const onDown = (e: MouseEvent) => {
      const frame = this.mount?.closest('.lp-embed');
      if (frame && frame.contains(e.target as Node)) return;
      // After the click lands, so the host places its cursor where the user clicked.
      setTimeout(() => this.close('outside'), 0);
    };
    document.addEventListener('mousedown', onDown, true);
    this.offOutside = () => document.removeEventListener('mousedown', onDown, true);
  }

  /** Ends editing and puts the host caret next to the embed, or leaves it where a click put it. */
  close(how: SessionExit | 'done' | 'outside'): void {
    const e = this.view.state.field(embedEditField);
    if (!e) return;
    const doc = this.view.state.doc;
    let anchor: number | null = null;
    if (how === 'up') {
      const line = doc.lineAt(e.from);
      anchor = line.number > 1 ? doc.line(line.number - 1).to : e.from;
    } else if (how === 'escape' || how === 'done' || how === 'down') {
      const line = doc.lineAt(e.to);
      anchor = line.number < doc.lines ? doc.line(line.number + 1).from : e.to;
    }
    this.view.dispatch({
      effects: [stopEdit.of(null), refreshLive.of(null)],
      selection: anchor === null ? undefined : { anchor },
      scrollIntoView: anchor !== null,
    });
    if (anchor !== null) this.view.focus();
  }

  private drop(): void {
    this.offOutside?.();
    this.offOutside = null;
    const s = this.session;
    this.session = null;
    this.mount = null;
    // Not inside the nested editor's own key handler, which may be what closed it.
    if (s) queueMicrotask(() => s.destroy());
  }

  destroy(): void {
    this.destroyed = true;
    this.seq++;
    this.drop();
  }
}

export const embedEditHost = ViewPlugin.fromClass(EmbedEditHost);

/**
 * Opens the embed at [from, to] in `view` for editing: loads the editor module and the source
 * note, then swaps the rendered embed for an editor showing the embedded range.
 */
export async function beginEmbedEdit(view: EditorView, span: { from: number; to: number }, entry: EntryPoint = 'start'): Promise<boolean> {
  const host = view.plugin(embedEditHost);
  const ctx = ctxOf(view.state);
  const app = ctx.app;
  const docs = app ? openDocs(app) : undefined;
  if (!host || !app || !docs) return false;
  const text = view.state.sliceDoc(span.from, span.to);
  const m = /^!\[\[([\s\S]*)\]\]$/.exec(text);
  if (!m) return false;
  const parsed = parseWikilinkInner(m[1]);
  const ed = embedEditability(view.state, parsed.linktext);
  if (!ed.editable) {
    if (ed.reason) app.ui.notice(ed.reason);
    return false;
  }
  if (view.state.field(embedEditField)) host.close('outside');
  const seq = ++host.seq;
  host.pending = { from: span.from, to: span.to, text };
  const { EmbedSession } = await import('./session');
  if (seq !== host.seq || host.destroyed) return false;
  const hostPath = ctx.path();
  let session: EmbedSession | null = null;
  session = new EmbedSession({
    mode: view.state.facet(visualMode) ? 'visual' : 'live',
    app,
    docs,
    path: ed.path,
    subpath: parsed.subpath,
    depth: (ctx.embedDepth ?? 0) + 1,
    chain: [...(ctx.embedChain ?? []), hostPath],
    openSource: (e) => void app.workspace.openLink(parsed.linktext, hostPath, { target: e && (e.metaKey || e.ctrlKey) ? 'tab' : 'current' }),
    onExit: (how) => {
      if (host.session === session) host.close(how);
    },
    onResize: () => view.requestMeasure(),
    setNestedEditor: (v) => ctx.setNestedEditor?.(v, v ? ctxOf(v.state).path() : hostPath),
  });
  const ok = await session.ready;
  const at = host.pending;
  host.pending = null;
  if (!ok || seq !== host.seq || host.destroyed || !at) {
    if (!ok && session.error) app.ui.notice(session.error, { kind: 'error' });
    session.destroy();
    return false;
  }
  host.adopt(session);
  view.dispatch({ effects: [startEdit.of({ from: at.from, to: at.to }), refreshLive.of(null)] });
  // The widget mounted the editor during that dispatch, so it can take focus at once.
  session.focus(entry);
  return true;
}

/** Closes the embed editor of `view`, if one is open. */
export function endEmbedEdit(view: EditorView): boolean {
  const host = view.plugin(embedEditHost);
  if (!host || !view.state.field(embedEditField, false)) return false;
  host.close('done');
  return true;
}

function actionButton(label: string, icon: string, cls: string, run: (e: MouseEvent) => void): HTMLButtonElement {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = `md-embed-action ${cls}`;
  b.append(lucideIcon(icon, 14), document.createTextNode(label));
  b.addEventListener('mousedown', (e) => e.preventDefault());
  b.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    run(e);
  });
  return b;
}

/**
 * The editing state of an embed widget: the same frame as the rendered embed, with the source name
 * plus Open and Done in its header. The session's editor takes the place of the rendered content.
 */
export function editingFrame(view: EditorView, linktext: string, alias: string | undefined): HTMLElement {
  const el = document.createElement('div');
  // The same element structure as a rendered note embed, so the two states lay out alike.
  el.className = 'lp-embed lp-embed-note is-editing internal-embed is-loaded mod-note';
  el.dataset.embedKind = 'note';
  const wrap = el.appendChild(document.createElement('div'));
  wrap.className = 'md-embed is-editing';
  const header = wrap.appendChild(document.createElement('div'));
  header.className = 'md-embed-header';
  const title = header.appendChild(document.createElement('span'));
  title.className = 'md-embed-source';
  const parsed = parseWikilinkInner(linktext);
  const display = alias && !/^\d+(x\d+)?$/.test(alias) ? alias : wikilinkDisplay(parsed) || basename(linktext);
  title.textContent = display;
  title.title = `Editing ${display}`;
  const host = view.plugin(embedEditHost);
  header.append(
    actionButton('Open', 'external-link', 'md-embed-open', (e) => host?.session?.openSource(e)),
    actionButton('Done', 'check', 'md-embed-done', () => host?.close('done')),
  );
  const content = wrap.appendChild(document.createElement('div'));
  content.className = 'md-embed-content lp-embed-editor-host';
  host?.attach(content);
  return el;
}

export function detachEditingFrame(view: EditorView, el: HTMLElement): void {
  const content = el.querySelector<HTMLElement>('.lp-embed-editor-host');
  if (content) view.plugin(embedEditHost)?.detach(content);
}

/** Enter with exactly an embed selected opens it for editing. */
const enterKey = Prec.highest(keymap.of([{
  key: 'Enter',
  run(view) {
    const sel = view.state.selection;
    if (sel.ranges.length !== 1 || sel.main.empty || !editInPlaceEnabled(view.state)) return false;
    const e = embedNear(view.state, sel.main.from);
    if (!e || e.from !== sel.main.from || e.to !== sel.main.to) return false;
    if (!embedEditability(view.state, e.linktext).editable) return false;
    void beginEmbedEdit(view, e, 'start');
    return true;
  },
}]));

/** Host-side support for editing embeds in place; the editor itself loads on first use. */
export function embedEditing(): Extension {
  return [embedEditField, embedEditHost, enterKey];
}
