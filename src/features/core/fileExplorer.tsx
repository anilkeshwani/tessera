import { createEffect, createMemo, createSignal, For, on, onCleanup, onMount, Show } from 'solid-js';
import type { JSX } from 'solid-js';
import type { App, Feature } from '@/core/app';
import { folderNote, hiddenFolderNote } from '@/core/folderNotes';
import { dirname, IMAGE_EXTS, isInside, joinPath } from '@/core/path';
import { EXPLORER_ORDER_FILE } from '@/core/settings';
import type { VaultEntry } from '@/core/vault';
import type { MenuItem } from '@/ui/api';
import { fileDecor } from '@/core/fileDecor';
import { Icon } from '@/ui/Icon';
import { IconButton } from '@/ui/primitives/controls';
import { longPress } from '@/ui/primitives/gestures';
import { VirtualList, type VirtualListHandle } from '@/ui/primitives/VirtualList';
import { PATHS_MIME } from '@/ui/shell/Layout';
import { wsOf } from '@/ui/shell/leafMenu';
import type { UiImpl } from '@/ui/primitives/ui';
import {
  deletePaths, displayName, importFiles, moveInto, newFolder, newNote,
} from './fileActions';
import type { ManualOrder } from './explorerManual';
import { sorter, type SortKey } from './explorerSort';
import type { NameSplit } from './explorerName';
import { buildStickyModel, computeStickyStack, MAX_STICKY } from './stickyFolders';


interface Row {
  entry: VaultEntry;
  depth: number;
  note: string | null;
}

const AUDIO = new Set(['mp3', 'wav', 'm4a', 'ogg', 'flac', 'aac']);
const VIDEO = new Set(['mp4', 'mov', 'webm', 'mkv', 'avi']);
const CODE = new Set(['js', 'ts', 'tsx', 'jsx', 'json', 'css', 'html', 'py', 'sh', 'yaml', 'yml', 'toml', 'xml', 'csv', 'tsv']);

/** Icon for a file by extension; folders use the open or closed folder. */
function iconOf(e: VaultEntry, open: boolean): string {
  if (e.isFolder) return open ? 'folder-open' : 'folder';
  const ext = e.ext.toLowerCase();
  if (ext === 'md' || ext === 'txt') return 'file-text';
  if (ext === 'drawio' || ext === 'dio' || /\.drawio\.\w+$/i.test(e.path)) return 'workflow';
  if (IMAGE_EXTS.has(ext)) return 'file-image';
  if (AUDIO.has(ext)) return 'file-audio';
  if (VIDEO.has(ext)) return 'file-video';
  if (ext === 'base') return 'database';
  if (ext === 'canvas') return 'layout-dashboard';
  if (CODE.has(ext)) return 'file-code';
  return 'file';
}

/** Names longer than this are measured and shortened in the middle when they overflow the row. */
const MIDDLE_AT = 26;

// Measuring is only needed once a long name is on screen, so it stays out of the startup bundle.
type NameLib = typeof import('./explorerName');
let nameLib: NameLib | null = null;
let nameLibLoad: Promise<void> | null = null;
const [nameLibReady, setNameLibReady] = createSignal(false);
function loadNameLib(): void {
  nameLibLoad ??= import('./explorerName').then((m) => {
    nameLib = m;
    setNameLibReady(true);
  });
}

interface SavedExplorer {
  expanded: string[];
  sort: SortKey;
  autoReveal: boolean;
}

/** Explorer state lives in the feature, so reveal works even while the pane is hidden. */
function createExplorerState(app: App) {
  const saved = app.settings.data<Partial<SavedExplorer>>('file-explorer', {});
  const [expanded, setExpanded] = createSignal(new Set(saved.expanded ?? []), { equals: false });
  const [sort, setSort] = createSignal<SortKey>(saved.sort ?? 'name-asc');
  const [autoReveal, setAutoReveal] = createSignal(saved.autoReveal ?? true);
  const [selected, setSelected] = createSignal(new Set<string>(), { equals: false });
  const [focused, setFocused] = createSignal<string | null>(null);
  const [renaming, setRenaming] = createSignal<string | null>(null);
  const [version, setVersion] = createSignal(0);
  const [manual, setManual] = createSignal<ManualOrder | null>(null);
  const [scrollReq, setScrollReq] = createSignal<{ path: string; align: 'auto' | 'center' } | null>(null);
  let anchor: string | null = null;

  let saveTimer: ReturnType<typeof setTimeout> | undefined;
  const persist = () => {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => app.settings.setData('file-explorer', { expanded: [...expanded()], sort: sort(), autoReveal: autoReveal() }), 500);
  };

  // Batch bursts of vault events (a folder move emits one per file) into one rebuild per frame.
  let raf = 0;
  const bump = () => {
    if (raf) return;
    raf = requestAnimationFrame(() => {
      raf = 0;
      setVersion((v) => v + 1);
    });
  };
  // The manual order code loads on first use: when the sort is manual, or when an order file exists
  // so that renames and deletes keep it tidy while another sort is active.
  let manualLoad: Promise<void> | undefined;
  const loadManual = () =>
    (manualLoad ??= import('./explorerManual').then(async (m) => {
      setManual(await m.createManualOrder(app, self));
    }));
  const needManual = (stat?: unknown) => (stat || sort() === 'manual') && loadManual();
  app.fs.stat(EXPLORER_ORDER_FILE).then(needManual, needManual);

  const offs = [
    app.vault.on('create', bump),
    app.vault.on('delete', (e) => {
      const sel = selected();
      for (const p of [...sel]) if (isInside(p, e.path)) sel.delete(p);
      setSelected(sel);
      bump();
    }),
    app.vault.on('rename', (e, old) => {
      const ex = expanded();
      let changed = false;
      for (const p of [...ex]) {
        if (isInside(p, old)) {
          ex.delete(p);
          ex.add(e.path + p.slice(old.length));
          changed = true;
        }
      }
      if (changed) setExpanded(ex);
      const sel = selected();
      if (sel.has(old)) {
        sel.delete(old);
        sel.add(e.path);
        setSelected(sel);
      }
      if (focused() === old) setFocused(e.path);
      bump();
    }),
    app.vault.on('loaded', bump),
  ];

  // Row objects are reused while their entry and depth stay the same, so the virtual list keeps
  // the DOM of rows that are still in view when the tree changes.
  let rowCache = new Map<string, Row>();
  const rows = createMemo<Row[]>(() => {
    version();
    const ex = expanded();
    const titles = app.titles?.get();
    titles?.version();
    const cmp = sorter(sort(), titles && ((path) => titles.peek(path)?.text));
    const man = sort() === 'manual' ? manual() : null;
    const out: Row[] = [];
    const next = new Map<string, Row>();
    const walk = (folder: string, depth: number) => {
      const hidden = app.settings.store.files.hideFolderNote !== false ? folderNote(app.vault, app.settings.store.files, folder) : null;
      const kids = man ? man.sorted(folder, app.vault.childrenOf(folder)) : app.vault.childrenOf(folder).sort(cmp);
      for (const e of kids) {
        if (e.path === hidden) continue;
        const note = e.isFolder ? folderNote(app.vault, app.settings.store.files, e.path) : null;
        const prev = rowCache.get(e.path);
        const row = prev && prev.entry === e && prev.depth === depth && prev.note === note ? prev : { entry: e, depth, note };
        next.set(e.path, row);
        out.push(row);
        if (e.isFolder && ex.has(e.path)) walk(e.path, depth + 1);
      }
    };
    walk('', 0);
    rowCache = next;
    return out;
  });

  const expandTo = (path: string) => {
    const ex = expanded();
    let changed = false;
    for (let p = dirname(path); p; p = dirname(p)) {
      if (!ex.has(p)) {
        ex.add(p);
        changed = true;
      }
    }
    if (changed) {
      setExpanded(ex);
      persist();
    }
  };

  const reveal = (path: string, scroll: 'auto' | 'center' | false = 'center') => {
    if (hiddenFolderNote(app.vault, app.settings.store.files, path)) path = dirname(path);
    expandTo(path);
    setSelected(new Set([path]));
    setFocused(path);
    anchor = path;
    if (scroll) setScrollReq({ path, align: scroll });
  };

  const toggle = (path: string, open?: boolean) => {
    const ex = expanded();
    const want = open ?? !ex.has(path);
    if (want === ex.has(path)) return;
    if (want) ex.add(path);
    else ex.delete(path);
    setExpanded(ex);
    persist();
  };

  const select = (path: string, mode: 'single' | 'toggle' | 'range') => {
    if (mode === 'single' || !anchor) {
      setSelected(new Set([path]));
      anchor = path;
    } else if (mode === 'toggle') {
      const s = selected();
      if (s.has(path)) s.delete(path);
      else s.add(path);
      setSelected(s);
      anchor = path;
    } else {
      const list = rows().map((r) => r.entry.path);
      const a = list.indexOf(anchor);
      const b = list.indexOf(path);
      if (a < 0 || b < 0) return select(path, 'single');
      setSelected(new Set(list.slice(Math.min(a, b), Math.max(a, b) + 1)));
    }
    setFocused(path);
  };

  const self = {
    rows, expanded, sort, manual,
    /** Rebuilds the rows now, for changes that are not vault events. */
    touch: () => setVersion((v) => v + 1), autoReveal, selected, focused, renaming, scrollReq,
    setSort: (s: SortKey) => (setSort(s), persist(), needManual()),
    setAutoReveal: (v: boolean) => (setAutoReveal(v), persist()),
    setFocused, setRenaming, setScrollReq, setSelected, reveal, toggle, select, expandTo,
    collapseAll: () => (setExpanded(new Set<string>()), persist()),
    expandAll: () => (setExpanded(new Set(app.vault.folders().map((f) => f.path))), persist()),
    dispose: () => {
      offs.forEach((o) => o());
      manual()?.dispose();
      cancelAnimationFrame(raf);
      clearTimeout(saveTimer);
    },
  };
  return self;
}

export type ExplorerState = ReturnType<typeof createExplorerState>;

/** Folder new items go into: the focused folder, the focused file's folder, or the root. */
function targetFolder(app: App, st: ExplorerState): string {
  const f = st.focused();
  const e = f ? app.vault.get(f) : null;
  if (!e) return '';
  return e.isFolder ? e.path : dirname(e.path);
}

const showExplorerMenu = (...args: Parameters<typeof import('./explorerMenu').showExplorerMenu>) =>
  import('./explorerMenu').then((m) => m.showExplorerMenu(...args));

/** Creates a note in `folder` and makes sure the explorer shows it, selected, even when auto-reveal is off. */
export async function newNoteHere(app: App, st: ExplorerState, folder: string): Promise<void> {
  const e = await newNote(app, folder);
  if (e) st.reveal(e.path);
}

export async function createFolderInline(app: App, st: ExplorerState, parent: string) {
  const e = await newFolder(app, parent);
  if (!e) return;
  st.reveal(e.path);
  st.setRenaming(e.path);
}

/** Padding of the explorer's virtual list; the sticky math must match it. */
const LIST_PADDING = 4;

function ExplorerRow(props: {
  app: App; st: ExplorerState; row: Row; rowHeight: number; dropTarget: string | null; setDropTarget: (p: string | null) => void;
  /** Row is a pinned copy in the sticky layer. */
  sticky?: boolean;
  onStickyToggle?: (path: string) => void;
}) {
  const app = props.app;
  const st = props.st;
  const e = () => props.row.entry;
  const active = () => app.workspace.activeFile() === (props.row.note ?? e().path);
  const isSel = () => st.selected().has(e().path);
  const isOpen = () => st.expanded().has(e().path);
  const decor = () => fileDecor(e().path, e().isFolder);
  const showExt = () => !e().isFolder && e().ext !== 'md' && e().ext !== '' && !decor();
  const name = () => decor()?.name || (!e().isFolder && app.titles?.get()?.record(e().path)?.text) || displayName(e(), app.settings.store.files.showAllExtensions);
  const long = () => name().length > MIDDLE_AT;
  const [split, setSplit] = createSignal<NameSplit | null>(null);
  const [nameWidth, setNameWidth] = createSignal(0);
  let nameEl: HTMLElement | undefined;
  let nameObserver: ResizeObserver | undefined;
  // The row's own computed font gives the widths, and a font or theme change re-measures.
  const nameRef = (el: HTMLElement) => {
    nameEl = el;
    nameObserver?.disconnect();
    nameObserver = new ResizeObserver(() => setNameWidth(el.clientWidth));
    nameObserver.observe(el);
  };
  onCleanup(() => nameObserver?.disconnect());
  createEffect(() => {
    const full = name();
    const width = nameWidth();
    if (!long()) return void setSplit(null);
    if (!nameLibReady()) return void loadNameLib();
    nameLib!.fontEpoch();
    setSplit(nameEl && width > 0 ? nameLib!.splitName(full, width - 1, nameLib!.measurerFor(nameEl)) : null);
  });
  // Folder item count, recomputed when the tree rebuilds; only visible rows pay for it.
  const count = createMemo(() => (e().isFolder ? (st.rows(), app.vault.childrenOf(e().path).length - (props.row.note && app.settings.store.files.hideFolderNote !== false ? 1 : 0)) : 0));

  const open = (expand = false) => {
    if (e().isFolder && (expand || !props.row.note)) {
      st.toggle(e().path);
      if (props.sticky) props.onStickyToggle?.(e().path);
      return;
    }
    void app.workspace.openFile(props.row.note ?? e().path, { origin: 'explorer' });
  };

  const menu = (at: MouseEvent | { x: number; y: number }) => {
    if (at instanceof MouseEvent) at.preventDefault();
    void showExplorerMenu(app, st, e(), at);
  };

  const press = longPress((p) => menu(p));

  return (
    <div
      class="fx-row"
      classList={{
        'is-sticky': props.sticky,
        'is-folder': e().isFolder,
        'has-folder-note': !!props.row.note,
        'is-active': active(),
        'is-selected': isSel(),
        'is-focused': st.focused() === e().path,
        'is-drop': props.dropTarget === e().path,
      }}
      style={{ '--depth': props.row.depth }}
      role="treeitem"
      aria-level={props.row.depth + 1}
      aria-expanded={e().isFolder ? isOpen() : undefined}
      aria-selected={isSel()}
      aria-label={props.row.note ? `${e().name}, folder note` : !e().isFolder ? name() : undefined}
      data-path={e().path}
      draggable={st.renaming() !== e().path}
      title={!e().isFolder ? e().name : long() ? name() : undefined}
      onClick={(ev) => {
        if (st.renaming() === e().path) return;
        if (ev.shiftKey) return st.select(e().path, 'range');
        // Mod-click opens a file in a new tab (Mod-Alt to the right); Alt-click toggles selection.
        if ((ev.metaKey || ev.ctrlKey) && (!e().isFolder || props.row.note)) {
          st.select(e().path, 'single');
          return void app.workspace.openFile(props.row.note ?? e().path, { target: ev.altKey ? 'split-right' : 'tab' });
        }
        if (ev.metaKey || ev.ctrlKey || ev.altKey) return st.select(e().path, 'toggle');
        st.select(e().path, 'single');
        open();
      }}
      onAuxClick={(ev) => ev.button === 1 && !e().isFolder && void app.workspace.openFile(e().path, { target: 'tab', focus: false })}
      onContextMenu={(ev) => menu(ev)}
      {...press}
      onDragStart={(ev) => {
        const sel = st.selected();
        const paths = sel.has(e().path) ? [...sel] : [e().path];
        ev.dataTransfer!.setData(PATHS_MIME, JSON.stringify(paths));
        ev.dataTransfer!.setData('text/plain', paths.join('\n'));
        ev.dataTransfer!.effectAllowed = 'copyMove';
        // The dragged rows dim until the drop; the count says how many move.
        const el = ev.currentTarget as HTMLElement;
        el.classList.add('is-dragging');
        el.addEventListener('dragend', () => el.classList.remove('is-dragging'), { once: true });
      }}
    >
      <span class="fx-indent" />
      <Show when={e().isFolder} fallback={<span class="fx-chevron" />}>
        <button type="button" class="fx-chevron fx-folder-toggle" tabIndex={props.sticky ? -1 : 0}
          aria-label={`${isOpen() ? 'Collapse' : 'Expand'} ${e().name}`}
          onFocus={() => st.setFocused(e().path)}
          onKeyDown={(ev) => { if (ev.key === 'Enter' || ev.key === ' ') ev.stopPropagation(); }}
          onClick={(ev) => {
            ev.stopPropagation();
            st.select(e().path, 'single');
            open(true);
          }}>
          <Icon name="chevron-right" size={14} strokeWidth={2} class={isOpen() ? 'is-open' : ''} />
        </button>
      </Show>
      <Icon name={decor()?.icon ?? iconOf(e(), isOpen())} size={14} class="fx-icon" />
      <Show
        when={st.renaming() === e().path && !props.sticky}
        fallback={
          <>
            <span class="fx-name" classList={{ 'is-split': split() !== null }} ref={nameRef}>
              <Show when={split()} fallback={name()}>
                {(s) => (
                  <>
                    <span class="fx-name-head">{s().head}</span>
                    <span class="fx-name-tail">{s().tail}</span>
                  </>
                )}
              </Show>
            </span>
            <Show when={showExt()}>
              <span class="fx-ext">{e().ext}</span>
            </Show>
            <Show when={decor()?.badge}>
              {(b) => <span class={`fx-badge ${decor()?.tone}`} title={decor()?.tip}><Icon name={b()} size={11} strokeWidth={2} /></span>}
            </Show>
            <Show when={e().isFolder && count() > 0}>
              <span class="fx-count" title={`${count()} ${count() === 1 ? 'item' : 'items'}`}>{count()}</span>
            </Show>
          </>
        }
      >
        <RenameInput app={app} st={st} entry={e()} />
      </Show>
    </div>
  );
}

function RenameInput(props: { app: App; st: ExplorerState; entry: VaultEntry }) {
  let input!: HTMLInputElement;
  let done = false;
  const initial = props.entry.isFolder || props.entry.ext !== 'md' ? props.entry.name : props.entry.stem;
  const finish = async (save: boolean) => {
    if (done) return;
    done = true;
    props.st.setRenaming(null);
    const v = input.value.trim();
    if (!save || !v || v === initial) return;
    const e = props.entry;
    const newName = e.isFolder || e.ext !== 'md' ? v : `${v}.md`;
    const dest = joinPath(dirname(e.path), newName);
    try {
      await props.app.files.rename(e.path, dest);
      props.st.reveal(props.app.vault.exists(dest) ? dest : props.st.focused() ?? dest, false);
    } catch (err) {
      props.app.ui.notice(`Could not rename: ${(err as Error).message}`, { kind: 'error' });
    }
  };
  onMount(() => {
    input.focus();
    const dot = input.value.lastIndexOf('.');
    input.setSelectionRange(0, !props.entry.isFolder && props.entry.ext !== 'md' && dot > 0 ? dot : input.value.length);
  });
  return (
    <input
      ref={input}
      class="fx-rename"
      value={initial}
      spellcheck={false}
      aria-label="New name"
      onClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === 'Enter') void finish(true);
        else if (e.key === 'Escape') void finish(false);
      }}
      onBlur={() => void finish(true)}
    />
  );
}

/** Walks up to the first opaque background, so the stack matches the sidebar in every theme (Border draws cards). */
function backdropOf(el: HTMLElement): string {
  for (let n = el.parentElement; n; n = n.parentElement) {
    const c = getComputedStyle(n).backgroundColor;
    const alpha = /\/\s*([\d.]+%?)\s*\)$/.exec(c)?.[1] ?? /^rgba\(.*,\s*([\d.]+)\)$/.exec(c)?.[1];
    if (c !== 'transparent' && (alpha === undefined || parseFloat(alpha) >= 1)) return c;
  }
  return '';
}

function StickyLayer(props: { height: number; children: JSX.Element }) {
  let el!: HTMLDivElement;
  onMount(() => {
    let raf = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const sync = () => el.style.setProperty('--fx-sticky-bg', backdropOf(el));
    // A theme stylesheet can finish loading after the mutation, so sample again once it has applied.
    const later = () => {
      cancelAnimationFrame(raf);
      clearTimeout(timer);
      raf = requestAnimationFrame(sync);
      timer = setTimeout(sync, 400);
    };
    sync();
    // Theme switches rewrite the theme stylesheet and the body classes. Theme and snippet styles live
    // in a hidden root at the end of <body>, which may appear only after the explorer mounts.
    const watched = new Set<Node>();
    const watchStyleRoot = () => {
      const root = document.getElementById('tessera-custom-css');
      if (root && !watched.has(root)) {
        watched.add(root);
        mo.observe(root, { childList: true, subtree: true, characterData: true });
      }
    };
    const mo = new MutationObserver(() => {
      watchStyleRoot();
      later();
    });
    mo.observe(document.head, { childList: true, subtree: true, characterData: true });
    mo.observe(document.body, { childList: true });
    watchStyleRoot();
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'style'] });
    mo.observe(document.body, { attributes: true, attributeFilter: ['class', 'style'] });
    onCleanup(() => {
      mo.disconnect();
      cancelAnimationFrame(raf);
      clearTimeout(timer);
    });
  });
  return (
    <div class="fx-sticky" ref={el} aria-hidden="true" data-testid="fx-sticky" style={{ height: `${props.height}px` }}>
      {props.children}
    </div>
  );
}

function FileExplorerPane(props: { app: App; st: ExplorerState }) {
  const app = props.app;
  const st = props.st;
  const ws = wsOf(app);
  const rowHeight = () => (ws.isMobile() ? 40 : 26);
  const [dropTarget, setDropTarget] = createSignal<string | null>(null);
  let list: VirtualListHandle | undefined;
  let tree!: HTMLDivElement;

  const stickyOn = () => app.settings.store.files.stickyFolders;
  const stickyModel = createMemo(() => buildStickyModel(Int32Array.from(st.rows(), (r) => r.depth)));
  /** Height of the sticky stack a row gets once scrolled to the top: its own ancestors. */
  const inset = (i: number) => (stickyOn() ? Math.min(st.rows()[i]?.depth ?? 0, MAX_STICKY) * rowHeight() : 0);
  const reveal = (i: number, align: 'auto' | 'center' | 'start') => list?.scrollToIndex(i, align, inset(i));

  // A new entry reaches `rows` a frame after the vault event, so the request waits for it.
  createEffect(
    on([st.scrollReq, st.rows], ([req]) => {
      if (!req || !list) return;
      const i = st.rows().findIndex((r) => r.entry.path === req.path);
      if (i >= 0) reveal(i, req.align);
      if (i >= 0 || !app.vault.get(req.path)) st.setScrollReq(null);
    }),
  );

  // The rename input lives in the real row, which can be far above a sticky copy.
  createEffect(
    on(st.renaming, (path) => {
      if (!path) return;
      const i = st.rows().findIndex((r) => r.entry.path === path);
      if (i >= 0) reveal(i, 'auto');
    }),
  );

  const stickyLayer = (scrollTop: () => number) => {
    const items = createMemo(() => (stickyOn() ? computeStickyStack(stickyModel(), scrollTop(), rowHeight(), LIST_PADDING) : []));
    const rows = createMemo(
      () => items().map((it) => st.rows()[it.index]),
      [],
      { equals: (a, b) => a.length === b.length && a.every((r, i) => r === b[i]) },
    );
    const height = () => {
      const last = items()[items().length - 1];
      return last ? last.top + rowHeight() : 0;
    };
    // After collapsing a pinned folder, keep its own row on screen below its ancestors.
    const afterToggle = (path: string) => {
      const i = st.rows().findIndex((r) => r.entry.path === path);
      if (i >= 0) reveal(i, 'start');
    };
    return (
      <Show when={rows().length}>
        <StickyLayer height={height()}>
          <For each={rows()}>
            {(row, i) => (
              <div class="fx-sticky-row" style={{ transform: `translateY(${items()[i()]?.top ?? 0}px)`, height: `${rowHeight()}px` }}>
                <ExplorerRow app={app} st={st} row={row} rowHeight={rowHeight()} dropTarget={dropTarget()} setDropTarget={setDropTarget} sticky onStickyToggle={afterToggle} />
              </div>
            )}
          </For>
        </StickyLayer>
      </Show>
    );
  };

  const sortMenu = (ev: MouseEvent) => {
    const opts: [SortKey, string][] = [
      ['manual', 'Manual order'],
      ['name-asc', 'File name (A to Z)'], ['name-desc', 'File name (Z to A)'],
      ['mtime-desc', 'Modified time (new to old)'], ['mtime-asc', 'Modified time (old to new)'],
      ['ctime-desc', 'Created time (new to old)'], ['ctime-asc', 'Created time (old to new)'],
    ];
    const r = (ev.currentTarget as HTMLElement).getBoundingClientRect();
    (app.ui as UiImpl).menu(
      [
        ...opts.map(([k, label]): MenuItem => ({ label, checked: st.sort() === k, onClick: () => st.setSort(k) })),
        { type: 'separator' },
        { label: 'Auto-reveal current file', checked: st.autoReveal(), onClick: () => st.setAutoReveal(!st.autoReveal()) },
      ],
      { x: r.left, y: r.bottom + 4 },
      'Sort by',
    );
  };

  const dropFolderFor = (ev: DragEvent): string => {
    const row = (ev.target as HTMLElement).closest<HTMLElement>('.fx-row');
    if (!row) return '';
    const e = app.vault.get(row.dataset.path!);
    if (!e) return '';
    return e.isFolder ? e.path : dirname(e.path);
  };

  const onDragOver = (ev: DragEvent) => {
    const types = [...(ev.dataTransfer?.types ?? [])];
    if (!types.includes(PATHS_MIME) && !types.includes('Files')) return;
    ev.preventDefault();
    ev.dataTransfer!.dropEffect = types.includes('Files') ? 'copy' : 'move';
    setDropTarget(dropFolderFor(ev));
  };
  const onDrop = async (ev: DragEvent) => {
    const folder = dropTarget() ?? '';
    setDropTarget(null);
    if (!ev.dataTransfer) return;
    ev.preventDefault();
    if (ev.dataTransfer.files.length) return importFiles(app, ev.dataTransfer.files, folder);
    const raw = ev.dataTransfer.getData(PATHS_MIME);
    if (raw) await moveInto(app, JSON.parse(raw), folder);
  };

  const onKey = (ev: KeyboardEvent) => {
    if (st.renaming()) return;
    const rows = st.rows();
    const cur = st.focused();
    let i = rows.findIndex((r) => r.entry.path === cur);
    const go = (n: number) => {
      const r = rows[Math.max(0, Math.min(rows.length - 1, n))];
      if (!r) return;
      st.select(r.entry.path, ev.shiftKey ? 'range' : 'single');
      reveal(rows.indexOf(r), 'auto');
    };
    const e = rows[i]?.entry;
    switch (ev.key) {
      case 'ContextMenu':
      case 'F10': {
        if (!e || (ev.key === 'F10' && !ev.shiftKey)) return;
        const rect = tree.querySelector<HTMLElement>('.fx-row.is-focused')?.getBoundingClientRect() ?? tree.getBoundingClientRect();
        void showExplorerMenu(app, st, e, { x: rect.left, y: rect.bottom });
        break;
      }
      case 'ArrowDown': go(i + 1); break;
      case 'ArrowUp': go(i < 0 ? 0 : i - 1); break;
      case 'Home': go(0); break;
      case 'End': go(rows.length - 1); break;
      case 'ArrowRight':
        if (e?.isFolder) st.expanded().has(e.path) ? go(i + 1) : st.toggle(e.path, true);
        break;
      case 'ArrowLeft':
        if (e?.isFolder && st.expanded().has(e.path)) st.toggle(e.path, false);
        else if (e) {
          const parent = dirname(e.path);
          i = rows.findIndex((r) => r.entry.path === parent);
          if (i >= 0) go(i);
        }
        break;
      case 'Enter':
        if (!e) return;
        if (e.isFolder && !rows[i].note) st.toggle(e.path);
        else void app.workspace.openFile(rows[i].note ?? e.path, { target: ev.metaKey || ev.ctrlKey ? (ev.altKey ? 'split-right' : 'tab') : 'current', origin: 'explorer' });
        break;
      case 'F2':
        if (e) st.setRenaming(e.path);
        break;
      case 'Delete':
      case 'Backspace':
        if (!(ev.key === 'Backspace' && !(ev.metaKey || ev.ctrlKey))) {
          void deletePaths(app, st.selected().size ? [...st.selected()] : e ? [e.path] : []);
          break;
        }
        return;
      case 'a':
        if (ev.metaKey || ev.ctrlKey) {
          st.setSelected(new Set(rows.map((r) => r.entry.path)));
          break;
        }
        return;
      default:
        return;
    }
    ev.preventDefault();
    ev.stopPropagation();
  };

  return (
    <div class="fx" ref={tree}
      onPointerDown={() => tree.classList.add('fx-pointer-focus')}
      onKeyDown={() => tree.classList.remove('fx-pointer-focus')}
      onFocusOut={(e) => { if (!tree.contains(e.relatedTarget as Node | null)) tree.classList.remove('fx-pointer-focus'); }}>
      <div class="fx-toolbar">
        <IconButton icon="square-pen" label="New note" onClick={() => void newNoteHere(app, st, targetFolder(app, st))} data-testid="fx-new-note" />
        <IconButton icon="folder-plus" label="New folder" onClick={() => void createFolderInline(app, st, targetFolder(app, st))} />
        <span class="fx-toolbar-fill" />
        <IconButton
          icon="locate-fixed"
          label="Reveal current file"
          disabled={!app.workspace.activeFile()}
          onClick={() => {
            const f = app.workspace.activeFile();
            if (f) st.reveal(f, 'center');
          }}
        />
        <IconButton icon="arrow-up-down" label="Change sort order" onClick={sortMenu} />
        <IconButton
          icon={st.expanded().size ? 'chevrons-down-up' : 'chevrons-up-down'}
          label={st.expanded().size ? 'Collapse all' : 'Expand all'}
          onClick={() => (st.expanded().size ? st.collapseAll() : st.expandAll())}
        />
      </div>
      <div
        class="fx-tree"
        classList={{ 'is-drop-root': dropTarget() === '' }}
        onDragOver={onDragOver}
        onDragLeave={(e) => !(e.currentTarget as HTMLElement).contains(e.relatedTarget as Node) && setDropTarget(null)}
        onDrop={(e) => void onDrop(e)}
        onContextMenu={(e) => {
          if ((e.target as HTMLElement).closest('.fx-row')) return;
          (app.ui as UiImpl).menu([
            { label: 'New note', icon: 'square-pen', onClick: () => void newNoteHere(app, st, '') },
            { label: 'New folder', icon: 'folder-plus', onClick: () => void createFolderInline(app, st, '') },
            ...(st.manual()?.folderMenu('') ?? []),
          ], e);
        }}
      >
        <Show
          when={st.rows().length}
          fallback={
            <div class="fx-empty">
              <Icon name="folder-open" size={28} strokeWidth={1.4} />
              <p class="fx-empty-title">This vault is empty</p>
              <p class="fx-empty-text">Create a note, or drop files here to import them.</p>
              <div class="fx-empty-actions">
                <button type="button" class="btn btn-primary" onClick={() => void newNoteHere(app, st, '')}>Create a note</button>
                <button type="button" class="btn" onClick={() => void createFolderInline(app, st, '')}>New folder</button>
              </div>
            </div>
          }
        >
          <VirtualList
            items={st.rows()}
            rowHeight={rowHeight()}
            padding={LIST_PADDING}
            overlay={stickyLayer}
            class="fx-list"
            role="tree"
            aria-label="Files"
            tabIndex={0}
            onKeyDown={onKey}
            ref={(h) => {
              list = h;
              const f = st.focused();
              if (f) queueMicrotask(() => st.setScrollReq({ path: f, align: 'center' }));
            }}
          >
            {(row) => <ExplorerRow app={app} st={st} row={row} rowHeight={rowHeight()} dropTarget={dropTarget()} setDropTarget={setDropTarget} />}
          </VirtualList>
        </Show>
      </div>
    </div>
  );
}

export const fileExplorerFeature: Feature = {
  id: 'file-explorer',
  name: 'File explorer',
  core: true,
  setup(app) {
    const st = createExplorerState(app);
    const ws = wsOf(app);
    ws.selectedInExplorer = () => st.selected().size === 1 ? st.selected().values().next().value : undefined;
    ws.revealInExplorer = (path) => {
      ws.revealPane('file-explorer');
      if (app.vault.get(path)?.isFolder) st.toggle(path, true);
      st.reveal(path);
    };
    createEffect(
      on(
        () => app.workspace.activeFile(),
        (f) => {
          if (f && st.autoReveal()) st.reveal(f, 'auto');
        },
      ),
    );
    const offs = [
      app.workspace.registerPane({ id: 'file-explorer', title: 'Files', icon: 'files', side: 'left', order: 0, component: () => <FileExplorerPane app={app} st={st} /> }),
      app.commands.register({ id: 'file-explorer:reveal-active-file', name: 'Reveal current file in navigation', icon: 'files', check: (checking) => {
        const f = app.workspace.activeFile();
        if (!f) return false;
        if (!checking) ws.revealInExplorer?.(f);
        return true;
      } }),
      app.commands.register({ id: 'file-explorer:open', name: 'Show file explorer', icon: 'files', run: () => ws.revealPane('file-explorer') }),
      app.commands.register({ id: 'file-explorer:new-folder', name: 'Create new folder', icon: 'folder-plus', run: () => void createFolderInline(app, st, targetFolder(app, st)) }),
    ];
    return () => {
      offs.forEach((o) => o());
      st.dispose();
      if (ws.revealInExplorer) ws.revealInExplorer = null;
      ws.selectedInExplorer = undefined;
    };
  },
};
