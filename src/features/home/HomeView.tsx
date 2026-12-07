import { createEffect, createMemo, createSignal, For, onCleanup, Show, type JSX } from 'solid-js';
import type { App } from '@/core/app';
import { basename, dirname, isMarkdown, stem } from '@/core/path';
import { Icon } from '@/ui/Icon';
import { KeyCombo } from '@/ui/KeyCombo';
import type { Leaf, MenuItem, OpenOptions } from '@/ui/api';
import { copyText, wsOf } from '@/ui/shell/leafMenu';
import { duplicate, pickFolderAndMove, renamePrompt, revealInOs } from '@/features/core/fileActions';
import { iconForBookmark, openBookmark } from '@/features/panes/bookmarks/open';
import { bookmarkStore } from '@/features/panes/bookmarks/store';
import { addItem, bookmarkTitle, findByTarget, removeItem, type BookmarkItem } from '@/features/panes/bookmarks/tree';
import { glazeOf } from '@/features/skin/panes/folderColorState';
import { homeActivity } from './activity';
import { HOME_ROWS, selectEdited, selectRecent, showGettingStarted } from './data';
import './home.css';

const ACTIONS = [
  { id: 'app:new-note', label: 'New note', icon: 'square-pen' },
  { id: 'switcher:open', label: 'Open note', icon: 'file-search' },
  { id: 'global-search:open', label: 'Search', icon: 'search' },
  { id: 'daily-notes:open-today', label: 'Today’s daily note', icon: 'calendar' },
  { id: 'random-note:open', label: 'Random note', icon: 'dices' },
];

type Where = 'current' | 'tab' | 'split-right';

const targetFor = (ev: MouseEvent | KeyboardEvent): Where =>
  ev.metaKey || ev.ctrlKey ? (ev.altKey ? 'split-right' : 'tab') : 'current';

function relativeTime(format: Intl.RelativeTimeFormat, time: number, now: number): string {
  const minutes = Math.max(0, now - time) / 60_000;
  if (minutes < 1) return 'Just now';
  if (minutes < 60) return format.format(-Math.floor(minutes), 'minute');
  const hours = minutes / 60;
  if (hours < 24) return format.format(-Math.floor(hours), 'hour');
  const days = hours / 24;
  if (days < 30) return format.format(-Math.floor(days), 'day');
  if (days < 365) return format.format(-Math.floor(days / 30), 'month');
  return format.format(-Math.floor(days / 365), 'year');
}

interface HomeRowProps {
  path?: string;
  folder?: boolean;
  icon: string;
  label: string;
  detail: string;
  time?: JSX.Element;
  open: (target: Where, focus?: boolean) => void;
  menu: (at: MouseEvent | { x: number; y: number }) => void;
  select: () => void;
}

function HomeRow(props: HomeRowProps) {
  const glaze = () => props.path && glazeOf(props.path, props.folder);
  return (
    <li>
      <button type="button" class="home-row" data-glaze={glaze() || undefined} data-path={props.path}
        aria-keyshortcuts="Shift+F10" onFocus={props.select}
        onClick={(ev) => props.open(targetFor(ev))}
        onAuxClick={(ev) => { if (ev.button === 1) props.open('tab', false); }}
        onContextMenu={(ev) => { ev.preventDefault(); props.select(); props.menu(ev); }}
        onKeyDown={(ev) => {
          if (ev.key === 'Enter') {
            ev.preventDefault();
            if (!ev.repeat) props.open(targetFor(ev));
          } else if (ev.key === 'ContextMenu' || (ev.shiftKey && ev.key === 'F10')) {
            ev.preventDefault();
            const box = ev.currentTarget.getBoundingClientRect();
            props.menu({ x: box.left, y: box.bottom });
          }
        }}
      >
        <span class="home-row-icon" aria-hidden="true"><Icon name={props.icon} /></span>
        <span class="home-row-text">
          <span class="home-row-name" title={props.label}>{props.label}</span>
          <span class="home-row-detail" title={props.detail}>{props.detail}</span>
        </span>
        {props.time}
      </button>
    </li>
  );
}

function moveFocus(ev: KeyboardEvent & { currentTarget: HTMLElement }): void {
  const row = (ev.target as HTMLElement).closest<HTMLButtonElement>('.home-row');
  if (!row || ev.metaKey || ev.ctrlKey || ev.altKey || ev.shiftKey) return;
  let next: HTMLButtonElement | undefined;
  if (ev.key === 'ArrowUp' || ev.key === 'ArrowDown') {
    const rows = [...ev.currentTarget.querySelectorAll<HTMLButtonElement>('.home-row')];
    next = rows[rows.indexOf(row) + (ev.key === 'ArrowUp' ? -1 : 1)];
  } else if (ev.key === 'ArrowLeft' || ev.key === 'ArrowRight') {
    const sections = [...ev.currentTarget.querySelectorAll('section')].filter((section) => section.querySelector('.home-row'));
    const section = row.closest('section')!;
    const peer = sections[sections.indexOf(section) + (ev.key === 'ArrowLeft' ? -1 : 1)];
    if (peer) {
      const index = [...section.querySelectorAll('.home-row')].indexOf(row);
      const rows = peer.querySelectorAll<HTMLButtonElement>('.home-row');
      next = rows[Math.min(index, rows.length - 1)];
    }
  } else return;
  ev.preventDefault();
  next?.focus();
}

export function HomeView(props: { app: App; leaf: Leaf }) {
  const { app } = props;
  const ws = wsOf(app);
  const activity = homeActivity(app);
  const ready = createMemo(() => !!activity());
  const store = () => bookmarkStore(app);
  const bookmarksEnabled = !!app.commands.get('bookmarks:show');
  const [selection, setSelection] = createSignal<string>();
  const [pathsVersion, setPathsVersion] = createSignal(0);
  const [now, setNow] = createSignal(Date.now());
  const date = new Intl.DateTimeFormat(undefined, { dateStyle: 'full' });
  const relative = new Intl.RelativeTimeFormat(undefined, { style: 'short', numeric: 'auto' });
  const number = new Intl.NumberFormat();

  let midnight: ReturnType<typeof setTimeout>;
  const refreshClock = () => {
    const today = new Date();
    setNow(today.getTime());
    today.setHours(24, 0, 0, 0);
    clearTimeout(midnight);
    midnight = setTimeout(refreshClock, today.getTime() - Date.now());
  };
  createEffect(() => { props.leaf.active(); refreshClock(); });
  window.addEventListener('focus', refreshClock);

  let pathChange = false;
  let disposed = false;
  const invalidatePaths = () => {
    if (pathChange) return;
    pathChange = true;
    queueMicrotask(() => {
      pathChange = false;
      if (!disposed) setPathsVersion((v) => v + 1);
    });
  };
  const off = [
    app.vault.on('delete', invalidatePaths),
    app.vault.on('create', invalidatePaths),
    app.vault.on('loaded', invalidatePaths),
    app.vault.on('rename', (_, old) => {
      if (selection() === old) setSelection(undefined);
      invalidatePaths();
    }),
  ];
  onCleanup(() => {
    disposed = true;
    clearTimeout(midnight);
    window.removeEventListener('focus', refreshClock);
    off.forEach((stop) => stop());
  });

  const name = (path: string) => app.titles?.get()?.displayTitle(path) ?? (isMarkdown(path) ? stem(path) : basename(path));
  const recent = createMemo(() => {
    if (!ready()) return [];
    return selectRecent(app.workspace.recentFiles(), (path) => {
      const entry = app.vault.get(path);
      return !!entry && !entry.isFolder && isMarkdown(path);
    });
  });
  const edited = createMemo(() => selectEdited(activity()?.edited ?? [], recent()));
  const pinned = createMemo(() => {
    pathsVersion();
    if (!ready()) return [];
    const rows: BookmarkItem[] = [];
    const collect = (items: BookmarkItem[]) => {
      for (const item of items) {
        if (item.type === 'group') collect(item.items ?? []);
        else if (item.path === undefined || app.vault.exists(item.path)) rows.push(item);
        if (rows.length > HOME_ROWS) return;
      }
    };
    collect(store()?.items() ?? []);
    return rows;
  });
  const gettingStarted = () => {
    const status = activity();
    return status && showGettingStarted(status.notes, recent().length, app.settings.data('home:gettingStartedDismissed', false));
  };

  const run = (id: string) => app.commands.execute(id);
  const openFile = (path: string, target: Where, focus?: boolean, subpath?: string) => {
    const options: OpenOptions = { target, origin: 'explorer', focus, state: subpath ? { subpath } : undefined };
    void app.workspace.openFile(path, options).catch((err) => app.ui.notice(`Could not open the file: ${(err as Error).message}`, { kind: 'error' }));
  };
  const pinMenu = (ev: MouseEvent) => {
    const bookmarks = store();
    if (!bookmarks?.loaded()) return;
    const entry = app.vault.get(selection() ?? '') ?? app.vault.get(ws.selectedInExplorer?.() ?? '') ?? app.vault.get(app.workspace.activeFile() ?? '');
    const items: MenuItem[] = [];
    if (entry) {
      const target = { type: entry.isFolder ? 'folder' as const : 'file' as const, path: entry.path };
      const exists = !!findByTarget(bookmarks.items(), target);
      items.push({
        label: exists ? `Already pinned: ${name(entry.path)}` : `Pin ${name(entry.path)}`,
        icon: 'bookmark-plus', disabled: exists,
        onClick: () => {
          if (!app.vault.exists(entry.path) || findByTarget(bookmarks.items(), target)) return;
          bookmarks.update((list) => addItem(list, target));
        },
      }, { type: 'separator' });
    } else {
      items.push({ label: 'Select a note or folder to pin', disabled: true }, { type: 'separator' });
    }
    items.push({ label: 'Show bookmarks', icon: 'bookmark', onClick: () => app.workspace.revealPane('bookmarks') });
    app.ui.menu(items, ev);
  };

  const rowMenu = (at: MouseEvent | { x: number; y: number }, path?: string, item?: BookmarkItem) => {
    const items: MenuItem[] = [];
    const entry = path ? app.vault.get(path) : undefined;
    if (entry) {
      if (!entry.isFolder) {
        items.push(
          { label: 'Open in new tab', icon: 'file-plus', onClick: () => openFile(entry.path, 'tab', true, item?.subpath) },
          { label: 'Open to the right', icon: 'columns-2', onClick: () => openFile(entry.path, 'split-right', true, item?.subpath) },
          { type: 'separator' },
        );
      }
      items.push(
        { label: 'Rename', icon: 'pencil', onClick: () => void renamePrompt(app, entry.path) },
        { label: 'Duplicate', icon: 'copy', disabled: entry.isFolder, onClick: () => void duplicate(app, entry.path) },
        { label: 'Move to...', icon: 'folder-input', onClick: () => pickFolderAndMove(app, [entry.path]) },
        ...ws.fileMenuItems([entry.path]),
        { type: 'separator' },
        { label: 'Reveal in file explorer', icon: 'files', onClick: () => ws.revealInExplorer?.(entry.path) },
        { label: 'Copy path', icon: 'clipboard', onClick: () => void copyText(app, entry.path, 'Path copied') },
      );
      const reveal = revealInOs(app, entry.path);
      if (reveal) items.push({ label: app.platform.isMac ? 'Reveal in Finder' : 'Show in system explorer', icon: 'external-link', onClick: reveal });
    }
    if (item || entry) {
      if (items.length) items.push({ type: 'separator' });
      if (item) items.push({ label: 'Unpin', icon: 'bookmark', onClick: () => store()?.update((list) => removeItem(list, item.id)) });
      if (entry) items.push({ label: 'Delete', icon: 'trash-2', danger: true, onClick: () => void app.files.delete(entry.path) });
      app.ui.menu(items, at);
    }
  };

  const timestamp = (read: () => number | undefined) => {
    const stamp = createMemo(() => new Date(read() ?? NaN));
    return (
      <Show when={Number.isFinite(stamp().getTime())} fallback={<span class="home-row-time">Opened earlier</span>}>
        <time class="home-row-time" dateTime={stamp().toJSON() ?? undefined} title={stamp().toLocaleString()}>{relativeTime(relative, stamp().getTime(), now())}</time>
      </Show>
    );
  };
  const noteRow = (path: string, time: () => number | undefined) => (
    <HomeRow path={path} icon="file-text" label={name(path)} detail={dirname(path) || 'Vault root'} time={timestamp(time)}
      select={() => setSelection(path)} open={(where, focus) => openFile(path, where, focus)} menu={(at) => rowMenu(at, path)} />
  );
  const linkHelp = () => app.ui.modal({
    title: 'Link two notes',
    content: (close) => (
      <div class="home-link-help">
        <p>Open a note and type <code>[[</code> in the editor. Choose a note from the suggestions to insert a link.</p>
        <button type="button" class="home-action" onClick={() => { close(); run(activity()?.notes ? 'switcher:open' : 'app:new-note'); }}>
          {activity()?.notes ? 'Open a note' : 'Create a note'}
        </button>
      </div>
    ),
  });

  return (
    <div class="home" onFocusOut={(ev) => {
      if (ev.relatedTarget instanceof Node && !ev.currentTarget.contains(ev.relatedTarget)) setSelection(undefined);
    }}>
      <div class="home-content">
        <header class="home-header">
          <div class="home-identity">
            <span class="home-mark" aria-hidden="true"><Icon name="house" /></span>
            <div>
              <time class="home-date" dateTime={new Date(now()).toISOString()}>{date.format(now())}</time>
              <h1 title={app.vault.name}>{app.vault.name}</h1>
              <p class="home-count">
                <Show when={activity()} fallback="Indexing notes…">
                  {(a) => <>{number.format(a().notes)} {a().notes === 1 ? 'note' : 'notes'}<Show when={a().tags}> · {number.format(a().tags)} {a().tags === 1 ? 'tag' : 'tags'}</Show></>}
                </Show>
              </p>
            </div>
          </div>
          <nav class="home-actions" aria-label="Quick actions">
            <For each={ACTIONS.filter((action) => !!app.commands.get(action.id))}>
              {(action) => (
                <Show when={action.id !== 'daily-notes:open-today' || app.settings.store.periodicNotes?.daily?.enabled !== false}>
                  <button type="button" class="home-action" onClick={() => run(action.id)}>
                    <Icon name={action.icon} />
                    <span>{action.label}</span>
                    <Show when={app.commands.primaryBinding(action.id)}>{(binding) => <KeyCombo commands={app.commands} sequence={binding().key} />}</Show>
                  </button>
                </Show>
              )}
            </For>
          </nav>
        </header>
        <Show when={ready()} fallback={<div class="home-loading" aria-hidden="true"><span /><span /><span /></div>}>
          <div class="home-grid" onKeyDown={moveFocus}>
            <section class="home-section" aria-label="Recent">
              <div class="home-section-head"><h2>Recent</h2></div>
              <Show when={recent().length} fallback={<p class="home-empty">Notes you open appear here.</p>}>
                <ul class="home-list" role="list">
                  <For each={recent()}>{(path) => noteRow(path, () => app.workspace.recentOpenedAt?.(path))}</For>
                </ul>
              </Show>
            </section>
            <div class="home-side">
              <Show when={bookmarksEnabled}>
                <section class="home-section" aria-label="Pinned">
                  <div class="home-section-head">
                    <h2>Pinned</h2>
                    <button type="button" class="home-inline" aria-haspopup="menu" disabled={!store()?.loaded()} onClick={pinMenu}>
                      <Icon name="bookmark-plus" /> Pin item
                    </button>
                  </div>
                  <Show when={pinned().length} fallback={<p class="home-empty">{store()?.loaded() ? 'Select a row and choose Pin item, or bookmark it from its menu.' : 'Loading bookmarks…'}</p>}>
                    <ul class="home-list" role="list">
                      <For each={pinned().slice(0, HOME_ROWS)}>{(item) => (
                        <HomeRow path={item.path} folder={item.type === 'folder'} icon={iconForBookmark(item)}
                          label={bookmarkTitle(item, item.type === 'file' && item.path ? name(item.path) : undefined)}
                          detail={item.type === 'file' ? (dirname(item.path ?? '') || 'Vault root') : item.type === 'folder' ? 'Folder' : item.type === 'search' ? 'Saved search' : item.type === 'graph' ? 'View' : 'Web link'}
                          select={() => setSelection(item.path)} menu={(at) => rowMenu(at, item.path, item)}
                          open={(where, focus) => {
                            if (item.type === 'file' && item.path) openFile(item.path, where, focus, item.subpath);
                            else if (focus !== false) openBookmark(app, item, where);
                          }} />
                      )}</For>
                    </ul>
                    <Show when={pinned().length > HOME_ROWS}>
                      <button type="button" class="home-inline home-all" onClick={() => app.workspace.revealPane('bookmarks')}>Show all bookmarks <Icon name="arrow-right" /></button>
                    </Show>
                  </Show>
                </section>
              </Show>
              <section class="home-section" aria-label="Recently edited">
                <div class="home-section-head"><h2>Recently edited</h2></div>
                <Show when={edited().length} fallback={<p class="home-empty">Edits to other notes appear here.</p>}>
                  <ul class="home-list" role="list">
                    <For each={edited()}>{({ path, mtime }) => noteRow(path, () => mtime)}</For>
                  </ul>
                </Show>
              </section>
            </div>
          </div>
          <Show when={gettingStarted()}>
            <section class="home-getting-started" aria-label="Getting started">
              <div class="home-section-head">
                <h2>Getting started</h2>
                <button type="button" class="home-inline" onClick={() => app.settings.setData('home:gettingStartedDismissed', true)}>Dismiss</button>
              </div>
              <div class="home-actions">
                <button type="button" class="home-action" onClick={() => run('app:new-note')}><Icon name="square-pen" /> Create a note</button>
                <button type="button" class="home-action" onClick={linkHelp}><Icon name="link-2" /> Link two notes</button>
                <button type="button" class="home-action" onClick={() => run('command-palette:open')}><Icon name="command" /> Open command palette</button>
                <Show when={app.commands.get('obsidian-import:run')}>
                  <button type="button" class="home-action" onClick={() => app.ui.openSettings('obsidian-import')}><Icon name="import" /> Import from Obsidian</button>
                </Show>
              </div>
            </section>
          </Show>
        </Show>
      </div>
    </div>
  );
}
