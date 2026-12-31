import { createEffect, createMemo, createSignal, on, onCleanup, onMount, Show, untrack, type JSX } from 'solid-js';
import { Portal } from 'solid-js/web';
import { Annotation, EditorSelection, Prec, Transaction, type ChangeSet, type Text } from '@codemirror/state';
import { EditorView, keymap } from '@codemirror/view';
import { closeCompletion, completionStatus, startCompletion } from '@codemirror/autocomplete';
import type { ViewProps } from '@/ui/api';
import type { EditorHandle, MarkdownMode, MarkdownViewState } from '../api';
import { beginEmbedEdit, embedsIn } from '../embed/host';
import type { DocModel, DocPeer } from '../doc/registry';
import { createCompartments, createExtensions, modeExtension, reconfigureSettings } from '../cm/setup';
import { refreshLive, type LiveContext } from '../live/context';
import { refreshInlineTitle } from '../live/header';
import { createEditorHandle } from './handle';
import { bodyText, countWords, type EditorFeatureContext } from './context';
import { renderMarkdown } from '../render/render';
import { restyleLinks } from '../render/restyleLinks';
import type { RenderHandle } from '../render/types';
import { MobileToolbar } from '../mobile/Toolbar';
import { LazyBacklinksInDocument } from '../live/backlinksFooter';
import { findSubpathOffset } from './subpath';
import { installHoverPreview } from '../render/hover';
import { stem } from '@/core/path';
import { normalizeCssClasses } from '../cssClasses';
import { Properties } from '../properties/Properties';
import { firstHeadingRepeatsTitle, TITLE_SCAN_CHARS } from '../render/inlineTitle';
import { installImageZoom } from '../render/images';
import { createReadingFindHost } from './readingFindHost';
import { attachReadingSurface, editorExtensionSlot } from '../extensionSlot';

/** Frontmatter YAML without its fences, or null when the note has none. */
function frontmatterYaml(text: string): string | null {
  if (!/^---\r?\n/.test(text)) return null;
  const m = /\r?\n(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/.exec(text.slice(3));
  if (!m) return null;
  return text.slice(text.indexOf('\n') + 1, 3 + m.index).replace(/^\r?\n/, '');
}

/**
 * Where the caret starts in a note opened without a saved position: after the frontmatter, and
 * after a leading heading, so live preview shows the heading rendered instead of its `#` marks.
 */
function initialCursor(doc: Text): number {
  let n = 1;
  if (doc.lines > 1 && doc.line(1).text.trimEnd() === '---') {
    for (let k = 2; k <= doc.lines; k++) {
      const t = doc.line(k).text.trimEnd();
      if (t === '---' || t === '...') {
        n = k + 1;
        break;
      }
    }
  }
  const bodyStart = n;
  while (n < doc.lines && !doc.line(n).text.trim()) n++;
  if (n <= doc.lines && /^ {0,3}#{1,6}(\s|$)/.test(doc.line(n).text)) n++;
  // A caret inside a callout, table, math block, fence or embed reveals its source on open, so park it on the blank line before.
  if (n <= doc.lines && n > bodyStart && /^ {0,3}(>|\||\$\$|```|~~~|!\[|<)/.test(doc.line(n).text) && !doc.line(n - 1).text.trim()) n--;
  return n <= doc.lines ? doc.line(n).from : doc.length;
}

const remote = Annotation.define<boolean>();

function syncGutter(view: EditorView): void {
  const gutter = view.dom.querySelector<HTMLElement>('.cm-gutters');
  view.dom.style.setProperty('--lp-gutter-w', `${gutter?.offsetWidth ?? 0}px`);
}

function viewMode(props: ViewProps, fx: EditorFeatureContext): MarkdownMode {
  const st = props.leaf.viewState().state as MarkdownViewState | undefined;
  return st?.mode ?? fx.app.settings.store.editor.defaultMode;
}

export function MarkdownView(props: ViewProps & { fx: EditorFeatureContext }): JSX.Element {
  const fx = props.fx;
  const app = fx.app;
  const leaf = props.leaf;
  const file = createMemo(() => leaf.viewState().file ?? '');
  const mode = createMemo<MarkdownMode>(() => viewMode(props, fx));
  const [error, setError] = createSignal<string | null>(null);
  const [focused, setFocused] = createSignal(false);
  const [cmView, setCmView] = createSignal<EditorView | null>(null);
  // Text last rendered in reading view, for its inline title and properties.
  const [readingText, setReadingText] = createSignal('');
  const readingYaml = createMemo(() => frontmatterYaml(readingText()));
  const readingTitleShown = createMemo(() => app.settings.store.appearance.showInlineTitle
    && !firstHeadingRepeatsTitle(readingText().slice(0, TITLE_SCAN_CHARS), app.titles?.get()?.displayTitle(file()) ?? stem(file())));

  let root!: HTMLDivElement;
  let editorHost!: HTMLDivElement;
  let readingScroll!: HTMLDivElement;
  let readingHost!: HTMLDivElement;
  let readingPage!: HTMLDivElement;

  let model: DocModel | null = null;
  let view: EditorView | null = null;
  let focusFrame = 0;
  let reading: RenderHandle | null = null;
  let readingStale = true;
  let gutterObserver: ResizeObserver | null = null;
  const compartments = createCompartments();

  const path = () => model?.path ?? file();
  /** The handle of this tab's own editor, which an embed editor's handle stands in for while it has focus. */
  let ownHandle: EditorHandle | null = null;

  const finder = createReadingFindHost(leaf.id, {
    root: () => root, scroll: () => readingScroll, host: () => readingHost, text: readingText, reading: () => reading,
  });
  onCleanup(() => finder.dispose());

  let readingSlot: ReturnType<typeof attachReadingSurface> | null = null;
  onMount(() => {
    readingSlot = attachReadingSurface(app, {
      root, scroll: readingScroll, page: readingPage, host: readingHost, path, text: readingText,
      editAt: (target) => leaf.patchState('line' in target ? { mode: 'live', line: target.line } : { mode: 'live', select: { from: target.offset, to: target.offset } }),
    });
    onCleanup(() => readingSlot?.detach());
  });

  const ctx: LiveContext = {
    app,
    path,
    resolve: (linkpath) => app.metadata.resolve(linkpath, path()),
    properties: () => app.settings.store.editor.properties,
    showInlineTitle: () => app.settings.store.appearance.showInlineTitle,
    backlinksInDocument: () => app.settings.store.editor.backlinksInDocument,
    // Commands act on the focused embed editor, and save its note.
    setNestedEditor(nested, nestedPath) {
      if (mode() === 'reading' || !view) return;
      if (!nested) {
        if (leaf.editor !== ownHandle) leaf.editor = ownHandle;
        return;
      }
      const handle = createEditorHandle(nested, () => nestedPath);
      handle.save = () => fx.docs.get(nestedPath)?.flush() ?? Promise.resolve();
      leaf.editor = handle;
    },
  };

  /** Zero-based source line at the top of the reading view, from its rendered sections. */
  const readingTopLine = (): { line: number; offset: number } | null => {
    const top = readingScroll.getBoundingClientRect().top;
    for (const sec of readingHost.querySelectorAll<HTMLElement>(':scope > .md-section')) {
      const r = sec.getBoundingClientRect();
      if (r.bottom <= top + 1 || r.height === 0) continue;
      return { line: Number(sec.dataset.lineStart), offset: r.top - top };
    }
    return null;
  };

  /** Scrolls reading view so the section holding `line` sits `offset` px below the top. */
  const scrollReadingToLine = (line: number, offset = 0): void => {
    const el = reading?.ensureLine(line);
    if (!el) return;
    const top = readingScroll.getBoundingClientRect().top;
    readingScroll.scrollTop += el.getBoundingClientRect().top - top - offset;
  };

  // Throttled persistence of scroll and cursor into the tab's view state.
  let persistTimer: ReturnType<typeof setTimeout> | undefined;
  const persist = () => {
    clearTimeout(persistTimer);
    persistTimer = setTimeout(() => {
      const patch: Record<string, unknown> = {};
      if (mode() === 'reading') {
        patch.scroll = readingScroll.scrollTop;
        patch.scrollLine = readingTopLine()?.line;
      } else if (view) {
        patch.scroll = view.scrollDOM.scrollTop;
        patch.cursor = view.state.selection.main.head;
      }
      leaf.patchState(patch);
    }, 400);
  };

  let statsTimer: ReturnType<typeof setTimeout> | undefined;
  const updateStats = () => {
    if (app.workspace.noteLeaf() !== leaf) return;
    clearTimeout(statsTimer);
    statsTimer = setTimeout(() => {
      if (!model) return;
      const sel = view && mode() !== 'reading' ? view.state.selection.ranges.filter((r) => !r.empty) : [];
      if (sel.length) {
        const text = sel.map((r) => view!.state.sliceDoc(r.from, r.to)).join('\n');
        fx.setStats({ words: countWords(text), chars: text.length, selection: true });
      } else {
        const text = bodyText(model.text());
        fx.setStats({ words: countWords(text), chars: text.replace(/\s/g, '').length, selection: false });
      }
    }, 250);
  };

  const peer: DocPeer = {
    applyRemote(changes: ChangeSet) {
      view?.dispatch({ changes, annotations: [remote.of(true), Transaction.addToHistory.of(false)] });
      readingStale = true;
      scheduleReadingRefresh();
    },
    applyReload(changes: ChangeSet) {
      view?.dispatch({ changes, annotations: [remote.of(true), Transaction.addToHistory.of(false)] });
      readingStale = true;
      scheduleReadingRefresh();
    },
    onRename(newPath) {
      const vs = leaf.viewState();
      if (vs.file !== newPath) leaf.setViewState({ ...vs, file: newPath }, { replace: true });
      if (view) {
        view.dispatch({ effects: refreshLive.of(null) });
        refreshInlineTitle(view, newPath);
      }
    },
    onDelete() {
      leaf.close();
    },
  };

  let readingTimer: ReturnType<typeof setTimeout> | undefined;
  const scheduleReadingRefresh = () => {
    if (mode() !== 'reading') return;
    clearTimeout(readingTimer);
    readingTimer = setTimeout(renderReading, 250);
  };

  const renderReading = () => {
    if (!model || !readingStale) return;
    readingStale = false;
    const anchor = readingScroll.scrollTop > 0 ? readingTopLine() : null;
    reading?.dispose();
    readingHost.replaceChildren();
    const m = model;
    const text = m.text();
    setReadingText(text);
    // The properties block above the note shows frontmatter, so the renderer leaves it out.
    const propsVisible = ['visible', 'collapsed'].includes(app.settings.store.editor.properties) && frontmatterYaml(text) !== null;
    reading = renderMarkdown(app, text, m.path, readingHost, {
      scrollRoot: readingScroll,
      onEmbedEdit: app.settings.store.editor.editEmbedsInPlace ? editEmbedFromReading : undefined,
      frontmatter: propsVisible ? 'hidden' : undefined,
      onTaskToggle: (line, next) => {
        if (line + 1 > m.doc.lines) return;
        const l = m.doc.line(line + 1);
        const box = /\[(.)\]/.exec(l.text);
        if (!box) return;
        const at = l.from + box.index + 1;
        if (view) view.dispatch({ changes: { from: at, to: at + 1, insert: next }, userEvent: 'input.toggle' });
        else m.replace(at, at + 1, next);
      },
    });
    if (anchor) scrollReadingToLine(anchor.line, anchor.offset);
    finder.refresh();
    readingSlot?.rendered();
  };

  /**
   * Reading view's Edit button: switches the tab to live preview and opens the same embed there,
   * found by its section's lines and its position among the section's embeds of that link.
   */
  const editEmbedFromReading = (el: HTMLElement, linktext: string) => {
    const sec = el.closest<HTMLElement>('.md-section');
    if (!sec) return;
    const lineStart = Number(sec.dataset.lineStart);
    const lineEnd = Number(sec.dataset.lineEnd);
    const same = [...sec.querySelectorAll<HTMLElement>('.internal-embed[data-src]')]
      .filter((e) => e.dataset.src === linktext && !e.parentElement?.closest('.internal-embed'));
    const nth = Math.max(0, same.indexOf(el));
    leaf.patchState({ mode: 'live' });
    requestAnimationFrame(() => {
      const v = view;
      if (!v || Number.isNaN(lineStart) || lineStart + 1 > v.state.doc.lines) return;
      const from = v.state.doc.line(lineStart + 1).from;
      const to = v.state.doc.line(Math.min(v.state.doc.lines, Math.max(lineStart, lineEnd) + 1)).to;
      const span = embedsIn(v.state, from, to).filter((e) => e.linktext === linktext)[nth];
      if (!span) return;
      v.dispatch({ effects: EditorView.scrollIntoView(span.from, { y: 'center' }) });
      void beginEmbedEdit(v, span, 'start');
    });
  };

  const createEditor = (m: DocModel) => {
    const st = (leaf.viewState().state ?? {}) as MarkdownViewState;
    const editMode = mode() === 'source' ? 'source' : mode() === 'visual' ? 'visual' : 'live';
    const cursor = Math.min(st.cursor ?? initialCursor(m.doc), m.doc.length);
    view = new EditorView({
      parent: editorHost,
      doc: m.doc,
      selection: EditorSelection.cursor(cursor),
      extensions: createExtensions(app, ctx, app.settings.store, editMode, compartments, [
        EditorView.updateListener.of((u) => {
          if (u.docChanged && !u.transactions.some((tr) => tr.annotation(remote))) {
            model?.applyLocal(peer, u.changes, u.state.doc);
            readingStale = true;
          }
          if (u.docChanged || u.selectionSet) {
            updateStats();
            persist();
          }
          if (u.focusChanged) {
            setFocused(u.view.hasFocus);
            if (!u.view.hasFocus) void model?.flush();
          }
        }),
        EditorView.domEventHandlers({ scroll: () => persist() }),
        editorExtensionSlot(app),
        // Escape with nothing else to dismiss leaves the editor for the tab strip.
        Prec.lowest(keymap.of([{
          key: 'Escape',
          run: () => {
            const tab = document.querySelector<HTMLElement>(`.ws-tab[data-leaf="${CSS.escape(leaf.id)}"]`);
            if (!tab) return false;
            tab.focus();
            return true;
          },
        }])),
      ]),
    });
    setCmView(view);
    // The fold gutter sits left of the text; matching space on the right keeps the text column
    // centered exactly where reading view puts it.
    const v = view;
    const ro = new ResizeObserver(() => syncGutter(v));
    ro.observe(v.dom);
    const gutters = v.dom.querySelector('.cm-gutters');
    if (gutters) ro.observe(gutters);
    gutterObserver?.disconnect();
    gutterObserver = ro;
    if (st.scroll !== undefined) {
      const top = st.scroll;
      requestAnimationFrame(() => view && (view.scrollDOM.scrollTop = top));
    }
  };

  const applyNavigation = () => {
    const st = (leaf.viewState().state ?? {}) as MarkdownViewState;
    if (st.line === undefined && !st.subpath && !st.select) return;
    if (!model) return;
    leaf.patchState({ line: undefined, subpath: undefined, select: undefined });
    if (mode() === 'reading') {
      const el = st.subpath ? reading?.findSubpath(st.subpath) : st.line !== undefined ? reading?.ensureLine(st.line) : null;
      if (el) {
        el.scrollIntoView({ block: 'start' });
        el.classList.add('is-flashing');
        setTimeout(() => el.classList.remove('is-flashing'), 1200);
      }
      return;
    }
    if (!view) return;
    let anchor: number | null = null;
    let head: number | null = null;
    if (st.select) {
      anchor = Math.min(st.select.from, view.state.doc.length);
      head = Math.min(st.select.to, view.state.doc.length);
    } else if (st.subpath) {
      anchor = findSubpathOffset(view.state.doc.toString(), st.subpath);
    } else if (st.line !== undefined) {
      anchor = view.state.doc.line(Math.max(1, Math.min(view.state.doc.lines, st.line + 1))).from;
    }
    if (anchor === null) return;
    view.dispatch({ selection: EditorSelection.range(anchor, head ?? anchor), effects: EditorView.scrollIntoView(anchor, { y: 'start', yMargin: 80 }) });
    if (leaf.active() && !app.commands.contextFor(null)('modalOpen')) view.focus();
  };

  // Load the document whenever the tab shows a different file (not when ours was renamed).
  createEffect(
    on(file, (f) => {
      if (model && model.path === f) return;
      teardownDoc();
      if (!f) return;
      setError(null);
      const m = fx.docs.acquire(f);
      model = m;
      m.peers.add(peer);
      void m.loaded.then(() => {
        if (model !== m) return;
        if (m.loadError) {
          setError(m.loadError.message);
          return;
        }
        createEditor(m);
        readingStale = true;
        applyMode(untrack(mode));
        applyNavigation();
        updateStats();
      });
    }),
  );

  const teardownDoc = () => {
    cancelAnimationFrame(focusFrame); focusFrame = 0;
    if (!model) return;
    model.peers.delete(peer);
    fx.docs.release(model);
    model = null;
    gutterObserver?.disconnect();
    gutterObserver = null;
    view?.destroy();
    view = null;
    setCmView(null);
    reading?.dispose();
    reading = null;
    ownHandle = null;
    if (leaf.editor) leaf.editor = null;
  };

  /** Zero-based line at the top of the editor's viewport. */
  const editorTopLine = (v: EditorView): number => {
    const block = v.lineBlockAtHeight(v.scrollDOM.scrollTop - v.documentTop + v.scrollDOM.getBoundingClientRect().top);
    return v.state.doc.lineAt(block.from).number - 1;
  };

  const applyMode = (m: MarkdownMode, prev?: MarkdownMode) => {
    cancelAnimationFrame(focusFrame); focusFrame = 0;
    const hadFocus = view?.hasFocus;
    root.dataset.mode = m;
    if (!view || !model) return;
    if (m === 'reading') {
      // Switching from the editor keeps the same passage at the top.
      const fromLine = prev && prev !== 'reading' && view.scrollDOM.scrollTop > 0 ? editorTopLine(view) : null;
      void model.flush();
      leaf.editor = ownHandle = null;
      renderReading();
      const st = (leaf.viewState().state ?? {}) as MarkdownViewState;
      if (fromLine !== null) scrollReadingToLine(fromLine);
      else if (readingScroll.scrollTop === 0 && st.scrollLine !== undefined) scrollReadingToLine(st.scrollLine);
      else if (st.scroll !== undefined && readingScroll.scrollTop === 0) readingScroll.scrollTop = st.scroll;
      readingSlot?.rendered();
    } else {
      if (prev === 'reading' && readingScroll.scrollTop > 0) {
        const top = readingTopLine();
        if (top) {
          const pos = view.state.doc.line(Math.min(view.state.doc.lines, top.line + 1)).from;
          requestAnimationFrame(() => view?.dispatch({ effects: EditorView.scrollIntoView(pos, { y: 'start' }) }));
        }
      }
      if (prev !== undefined) view.dispatch({ effects: compartments.mode.reconfigure(modeExtension(m)) });
      const handle = createEditorHandle(view, path);
      handle.save = () => model?.flush() ?? Promise.resolve();
      leaf.editor = ownHandle = handle;
      syncGutter(view);
      view.requestMeasure();
      if (hadFocus && leaf.active() && !app.commands.contextFor(null)('modalOpen')) view.focus();
      const before = document.activeElement;
      if (leaf.active()) focusFrame = requestAnimationFrame(() => {
        focusFrame = 0;
        // A control in this note that took focus since the open (the properties header) keeps it.
        const now = document.activeElement;
        if (now && now !== before && now !== view?.contentDOM && root.contains(now)) return;
        if (leaf.active() && !app.commands.contextFor(null)('modalOpen')) view?.focus();
      });
    }
  };

  createEffect(on(mode, (m, prev) => {
    if (prev === undefined) return;
    void model?.flush();
    applyMode(m, prev);
    updateStats();
  }));

  // One-shot navigation targets can arrive while the tab is already open.
  createEffect(on(() => leaf.viewState().state, () => untrack(applyNavigation), { defer: true }));

  // Settings that change editor configuration.
  createEffect(() => {
    const s = app.settings.store;
    void [s.editor.lineNumbers, s.editor.spellcheck, s.editor.autoPairBrackets, s.editor.autoPairMarkdown, s.editor.tabSize, s.editor.indentWithTabs, s.editor.foldHeadings, s.editor.foldIndent, s.appearance.readableLineLength];
    const v = cmView();
    if (v) untrack(() => reconfigureSettings(v, s, compartments));
  });
  createEffect(() => {
    const s = app.settings.store;
    void [s.editor.properties, s.appearance.showInlineTitle, s.editor.backlinksInDocument, s.editor.editEmbedsInPlace, s.editor.renderTables, s.editor.detectCodeLanguage];
    const v = cmView();
    if (v) v.dispatch({ effects: refreshLive.of(null) });
    readingStale = true;
    untrack(scheduleReadingRefresh);
  });
  let hadTitles = false;
  createEffect(() => {
    const titles = app.titles?.get();
    if (!titles && !hadTitles) return;
    hadTitles = !!titles;
    titles?.version();
    app.settings.store.files.showTitlesForLinks;
    const view = cmView();
    if (view) untrack(() => {
      view.dispatch({ effects: refreshLive.of(null) });
      refreshInlineTitle(view, file());
      if (completionStatus(view.state) === 'active') {
        closeCompletion(view);
        startCompletion(view);
      }
    });
  });

  // `cssclasses` frontmatter becomes classes on the view container, in every mode.
  const [cssTick, setCssTick] = createSignal(0);
  onMount(() => {
    const bump = (p?: string) => {
      if (p === undefined || p === file()) setCssTick((n) => n + 1);
    };
    const offs = [app.metadata.on('changed', bump), app.metadata.on('resolved', () => bump())];
    onCleanup(() => offs.forEach((f) => f()));
  });
  let appliedClasses: string[] = [];
  createEffect(() => {
    void cssTick();
    const next = normalizeCssClasses(app.metadata.getCache(file())?.frontmatter?.cssclasses);
    if (next.join(' ') === appliedClasses.join(' ')) return;
    root.classList.remove(...appliedClasses);
    root.classList.add(...next);
    appliedClasses = next;
  });

  onMount(() => onCleanup(installHoverPreview(app, readingScroll, path)));
  onMount(() => onCleanup(installImageZoom(readingScroll, '.md-rendered img')));

  // Unresolved-link styling depends on the index; refresh after it settles.
  onMount(() => {
    const off = app.metadata.on('resolved', () => {
      cmView()?.dispatch({ effects: refreshLive.of(null) });
      restyleLinks(readingHost, (link) => !!app.metadata.resolve(link, file()));
    });
    onCleanup(off);
  });

  createEffect(() => {
    if (app.workspace.noteLeaf() === leaf) updateStats();
  });

  onCleanup(() => {
    clearTimeout(persistTimer);
    clearTimeout(statsTimer);
    clearTimeout(readingTimer);
    teardownDoc();
  });

  const showToolbar = () => app.workspace.isMobile() && mode() !== 'reading' && leaf.active() && !!cmView();

  return (
    <div class="md-view" ref={root} data-mode={untrack(mode)}>
      <Show when={error()}>
        <div class="md-view-error">Could not open "{file()}": {error()}</div>
      </Show>
      <div class="md-editor-host" ref={editorHost} />
      <div class="md-reading-scroll" ref={readingScroll} onScroll={() => persist()}>
        <div class={`md-reading${app.settings.store.appearance.readableLineLength ? ' is-readable' : ''}`} ref={readingPage}>
          <Show when={readingTitleShown()}>
            <div class="lp-inline-title md-reading-title">{app.titles?.get()?.displayTitle(file()) ?? stem(file())}</div>
          </Show>
          <Show when={['visible', 'collapsed'].includes(app.settings.store.editor.properties) && readingYaml() !== null}>
            <div class="md-reading-properties">
              <Properties document app={app} onEscape={() => { readingHost.tabIndex = -1; readingHost.focus({ preventScroll: true }); }} yaml={() => readingYaml() ?? ''} sourcePath={file} update={() => {}} readOnly />
            </div>
          </Show>
          <div class={`md-rendered${app.settings.store.appearance.readableLineLength ? ' is-readable' : ''}`} ref={readingHost} />
          <Show when={app.settings.store.editor.backlinksInDocument && mode() === 'reading' && file()}>
            {(p) => <div class="md-backlinks-in-doc"><LazyBacklinksInDocument app={app} path={p()} /></div>}
          </Show>
        </div>
      </div>
      <Show when={showToolbar()}>
        <ToolbarMount view={cmView()!} fx={fx} focused={focused()} />
      </Show>
    </div>
  );
}

function ToolbarMount(props: { view: EditorView; fx: EditorFeatureContext; focused: boolean }): JSX.Element {
  const slot = document.getElementById('mobile-toolbar-slot');
  if (slot) {
    return (
      <Portal mount={slot}>
        <MobileToolbar view={props.view} app={props.fx.app} floating={false} />
      </Portal>
    );
  }
  return (
    <Portal mount={document.body}>
      <MobileToolbar view={props.view} app={props.fx.app} floating />
    </Portal>
  );
}
