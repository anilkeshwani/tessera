import { createEffect, createMemo, createSignal, For, onCleanup, Show, type Accessor, type JSX } from 'solid-js';
import type { App } from '@/core/app';
import { basename, dirname, isMarkdown, MARKDOWN_EXTS, stem } from '@/core/path';
import { Icon } from '@/ui/Icon';
import { KeyCombo } from '@/ui/KeyCombo';
import type { MenuItem, OpenOptions } from '@/ui/api';
import { copyText, wsOf } from '@/ui/shell/leafMenu';
import { duplicate, pickFolderAndMove, renamePrompt, revealInOs } from '@/features/core/fileActions';
import { measurerFor, splitName } from '@/features/core/explorerName';
import { iconForBookmark, openBookmark } from '@/features/panes/bookmarks/open';
import { bookmarkStore } from '@/features/panes/bookmarks/store';
import { addItem, bookmarkTitle, findByTarget, removeItem, type BookmarkItem } from '@/features/panes/bookmarks/tree';
import { glazeOf } from '@/features/skin/panes/folderColorState';
import type { homeActivity } from './activity';
import { EDITED_CANDIDATES, HOME_ROWS, hasResolvedLink, onboardingSteps, selectEdited, selectRecent, showGettingStarted } from './data';
import './home.css';

const ACTIONS = [
  { id: 'app:new-note', label: 'New note', icon: 'square-pen' },
  { id: 'switcher:open', label: 'Open note', icon: 'file-search', needsNotes: true },
  { id: 'global-search:open', label: 'Search', icon: 'search', feature: 'search' },
  { id: 'daily-notes:open-today', label: 'Daily note', icon: 'calendar', feature: 'daily-notes' },
  { id: 'random-note:open', label: 'Random note', icon: 'dices', feature: 'random-note', needsNotes: true, minNotes: 3 },
];

type Where = 'current' | 'tab' | 'split-right';

const targetFor = (ev: MouseEvent | KeyboardEvent): Where =>
  ev.metaKey || ev.ctrlKey ? (ev.altKey ? 'split-right' : 'tab') : 'current';

function relativeTime(format: Intl.RelativeTimeFormat, time: number, now: number): string {
  if (time > now) return new Date(time).toLocaleDateString();
  const minutes = (now - time) / 60_000;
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
  icon?: string;
  label: string;
  detail: string;
  time?: JSX.Element;
  open: (target: Where, focus?: boolean) => void;
  menu: (at: MouseEvent | { x: number; y: number }) => void;
  select: () => void;
  tabStop: boolean;
  fontEpoch: Accessor<unknown>;
}

function MiddleName(props: { name: string; fontEpoch: Accessor<unknown> }) {
  const [width, setWidth] = createSignal(0);
  let label!: HTMLSpanElement;
  const observe = (el: HTMLSpanElement) => {
    label = el;
    const observer = new ResizeObserver(() => setWidth(el.clientWidth));
    observer.observe(el);
    onCleanup(() => observer.disconnect());
  };
  const split = createMemo(() => {
    props.fontEpoch();
    return width() > 0 ? splitName(props.name, width() - 1, measurerFor(label)) : null;
  });
  return (
    <span class="home-row-name fx-name" classList={{ 'is-split': !!split() }} title={props.name} ref={observe}>
      <Show when={split()} fallback={props.name}>
        {(parts) => <><span class="fx-name-head">{parts().head}</span><span class="fx-name-tail">{parts().tail}</span></>}
      </Show>
    </span>
  );
}

function HomeRow(props: HomeRowProps) {
  const glaze = () => props.path && glazeOf(props.path, props.folder);
  return (
    <li>
      <button type="button" class="home-row" data-glaze={glaze() || undefined} data-path={props.path}
        tabindex={props.tabStop ? 0 : -1} aria-keyshortcuts="Shift+F10" onFocus={props.select}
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
        <span class="home-row-icon" aria-hidden="true"><Show when={!glaze() && props.icon}>{(icon) => <Icon name={icon()} />}</Show></span>
        <span class="home-row-text">
          <span class="home-row-accessible-name">{props.label}</span>
          <span class="home-row-label" aria-hidden="true">
            <Show when={props.label.length > 26} fallback={<span class="home-row-name" title={props.label}>{props.label}</span>}>
              <MiddleName name={props.label} fontEpoch={props.fontEpoch} />
            </Show>
          </span>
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
  const section = row.closest('section')!;
  if (ev.key === 'Home' || ev.key === 'End') {
    const rows = section.querySelectorAll<HTMLButtonElement>('.home-row');
    next = rows[ev.key === 'Home' ? 0 : rows.length - 1];
  } else if (ev.key === 'ArrowUp' || ev.key === 'ArrowDown') {
    const rows = [...ev.currentTarget.querySelectorAll<HTMLButtonElement>('.home-row')];
    next = rows[rows.indexOf(row) + (ev.key === 'ArrowUp' ? -1 : 1)];
  } else if (ev.key === 'ArrowLeft' || ev.key === 'ArrowRight') {
    const from = section.getBoundingClientRect();
    const rowBox = row.getBoundingClientRect();
    const y = (rowBox.top + rowBox.bottom) / 2;
    let horizontal = Infinity;
    let vertical = Infinity;
    for (const peer of ev.currentTarget.querySelectorAll('section')) {
      const rect = peer.getBoundingClientRect();
      const gap = ev.key === 'ArrowLeft' ? from.left - rect.right : rect.left - from.right;
      if (gap < 0 || gap > horizontal) continue;
      for (const candidate of peer.querySelectorAll<HTMLButtonElement>('.home-row')) {
        const box = candidate.getBoundingClientRect();
        const distance = Math.abs((box.top + box.bottom) / 2 - y);
        if (gap === horizontal && distance >= vertical) continue;
        horizontal = gap;
        vertical = distance;
        next = candidate;
      }
    }
  } else return;
  ev.preventDefault();
  next?.focus();
}

export function HomeView(props: { app: App; activity: ReturnType<typeof homeActivity> }) {
  const { app } = props;
  const ws = wsOf(app);
  const activity = props.activity.snapshot;
  const [commandVersion, setCommandVersion] = createSignal(0);
  const [keymapVersion, setKeymapVersion] = createSignal(0);
  const available = (id: string, feature?: string) => {
    commandVersion();
    return (!feature || app.settings.store.features[feature] !== false) && !!app.commands.get(id);
  };
  const store = () => available('bookmarks:show', 'bookmarks') ? bookmarkStore(app) : undefined;
  const [selection, setSelection] = createSignal<string>();
  const [focused, setFocused] = createSignal<Partial<Record<'recent' | 'edited' | 'bookmarks', string>>>({});
  const [pathsVersion, setPathsVersion] = createSignal(0);
  const [now, setNow] = createSignal(Date.now());
  const [fontVersion, setFontVersion] = createSignal(0);
  const date = new Intl.DateTimeFormat(undefined, { dateStyle: 'full' });
  const relative = new Intl.RelativeTimeFormat(undefined, { style: 'short', numeric: 'auto' });
  const number = new Intl.NumberFormat();

  const refreshClock = () => setNow(Date.now());
  createEffect(() => { activity(); refreshClock(); });
  const clock = setInterval(refreshClock, 60_000);
  window.addEventListener('focus', refreshClock);
  const refreshFonts = () => setFontVersion((v) => v + 1);
  document.fonts.addEventListener('loadingdone', refreshFonts);
  const fontEpoch = createMemo(() => {
    const { themeName, theme, interfaceFont } = app.settings.store.appearance;
    return { themeName, theme, interfaceFont, version: fontVersion() };
  });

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
    app.commands.on('changed', () => setCommandVersion((v) => v + 1)),
    app.commands.on('keymap', () => setKeymapVersion((v) => v + 1)),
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
    clearInterval(clock);
    window.removeEventListener('focus', refreshClock);
    document.fonts.removeEventListener('loadingdone', refreshFonts);
    off.forEach((stop) => stop());
  });

  const name = (path: string) => app.titles?.get()?.displayTitle(path) ?? (isMarkdown(path) ? stem(path) : basename(path));
  const recent = createMemo(() => {
    pathsVersion();
    return selectRecent(app.workspace.recentFiles(), (path) => {
      const entry = app.vault.get(path);
      return !!entry && !entry.isFolder && isMarkdown(path);
    });
  });
  const edited = createMemo(() => selectEdited(activity()?.edited ?? [], recent()));
  const editedTimes = createMemo(() => new Map(edited().map(({ path, mtime }) => [path, mtime])));
  const bookmarks = createMemo(() => {
    pathsVersion();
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
  const noteCount = createMemo(() => {
    const indexed = activity();
    if (indexed) return indexed.notes;
    pathsVersion();
    // A small vault can show onboarding before indexing. Bound the work for attachment-heavy vaults.
    let seen = 0;
    let count = 0;
    for (const entry of app.vault.all()) {
      if (!entry.isFolder && MARKDOWN_EXTS.has(entry.ext) && ++count === EDITED_CANDIDATES) return count;
      if (++seen === 128) return;
    }
    return count;
  });
  const pendingEdits = () => activity() === undefined;
  const reservedEditRows = () => Math.max(1, Math.min(HOME_ROWS, (noteCount() ?? EDITED_CANDIDATES) - recent().length));
  const gettingStarted = () => showGettingStarted(noteCount(), app.settings.data('home:gettingStartedDismissed', false));
  const steps = createMemo(() => {
    if (!gettingStarted()) return [];
    activity();
    const notes = noteCount() ?? 0;
    const only = notes === 1 ? activity()?.edited[0]?.path ?? recent()[0] : undefined;
    return onboardingSteps(notes, notes > 1 && hasResolvedLink(app.metadata.resolvedLinks), only && name(only));
  });
  const actions = createMemo(() => ACTIONS.filter((action) =>
    available(action.id, action.feature) && (!action.needsNotes || !!noteCount()) && (noteCount() ?? 0) >= (action.minNotes ?? 0) &&
    (action.feature !== 'daily-notes' || app.settings.store.periodicNotes?.daily?.enabled !== false)));

  const showBookmarks = () => available('bookmarks:show', 'bookmarks') && (!gettingStarted() || bookmarkRows().length > 0);
  const recentStop = () => recent().find((path) => path === focused().recent) ?? recent()[0];
  const editedStop = () => (edited().find(({ path }) => path === focused().edited) ?? edited()[0])?.path;
  const bookmarkRows = createMemo(() => bookmarks().slice(0, HOME_ROWS));
  const bookmarkStop = () => (bookmarkRows().find(({ id }) => id === focused().bookmarks) ?? bookmarkRows()[0])?.id;
  const select = (section: keyof ReturnType<typeof focused>, id: string, path?: string) => {
    setFocused((last) => last[section] === id ? last : { ...last, [section]: id });
    setSelection(path);
  };

  const run = (id: string) => app.commands.execute(id);
  const openFile = (path: string, target: Where, focus?: boolean, subpath?: string) => {
    const options: OpenOptions = { target, origin: 'explorer', focus, state: subpath ? { subpath } : undefined };
    void app.workspace.openFile(path, options).catch((err) => app.ui.notice(`Could not open the file: ${(err as Error).message}`, { kind: 'error' }));
  };
  const addBookmarkMenu = (ev: MouseEvent) => {
    const bookmarks = store();
    if (!bookmarks?.loaded()) return;
    const entry = app.vault.get(selection() ?? '') ?? app.vault.get(ws.selectedInExplorer?.() ?? '') ?? app.vault.get(app.workspace.activeFile() ?? '');
    const items: MenuItem[] = [];
    if (entry) {
      const target = { type: entry.isFolder ? 'folder' as const : 'file' as const, path: entry.path };
      const exists = !!findByTarget(bookmarks.items(), target);
      items.push({
        label: exists ? `Already bookmarked: ${name(entry.path)}` : `Bookmark ${name(entry.path)}`,
        icon: 'bookmark-plus', disabled: exists,
        onClick: () => {
          if (!app.vault.exists(entry.path) || findByTarget(bookmarks.items(), target)) return;
          bookmarks.update((list) => addItem(list, target));
        },
      }, { type: 'separator' });
    } else {
      items.push({ label: 'Select a note or folder to bookmark', disabled: true }, { type: 'separator' });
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
        ...ws.fileMenuItems([entry.path]).filter((action) =>
          action.type === 'separator' || (action.label !== 'Bookmark' && action.label !== 'Remove bookmark') ||
          (!item && available('bookmarks:show', 'bookmarks'))),
        { type: 'separator' },
        { label: 'Reveal in file explorer', icon: 'files', onClick: () => ws.revealInExplorer?.(entry.path) },
        { label: 'Copy path', icon: 'clipboard', onClick: () => void copyText(app, entry.path, 'Path copied') },
      );
      const reveal = revealInOs(app, entry.path);
      if (reveal) items.push({ label: app.platform.isMac ? 'Reveal in Finder' : 'Show in system explorer', icon: 'external-link', onClick: reveal });
    }
    if (item || entry) {
      if (items.length) items.push({ type: 'separator' });
      if (item) items.push({ label: 'Remove bookmark', icon: 'bookmark', onClick: () => store()?.update((list) => removeItem(list, item.id)) });
      if (entry) items.push({ label: 'Delete', icon: 'trash-2', danger: true, onClick: () => void app.files.delete(entry.path) });
      app.ui.menu(items, at);
    }
  };

  const timestamp = (read: () => number | undefined, repeat: () => boolean) => {
    const stamp = createMemo(() => new Date(read() ?? NaN));
    const text = () => relativeTime(relative, stamp().getTime(), now());
    return (
      <Show when={Number.isFinite(stamp().getTime())} fallback={<span class="home-row-time">Opened earlier</span>}>
        <time class="home-row-time" dateTime={stamp().toJSON() ?? undefined} title={stamp().toLocaleString()}>{repeat() && text() === 'Just now' ? '' : text()}</time>
      </Show>
    );
  };
  const noteRow = (section: 'recent' | 'edited', path: string, time: () => number | undefined, previous: () => number | undefined) => (
    <HomeRow path={path} label={name(path)} detail={dirname(path) || 'Vault root'} fontEpoch={fontEpoch}
      time={timestamp(time, () => { const last = previous(); return last !== undefined && now() - last < 60_000 && last <= now(); })}
      tabStop={(section === 'recent' ? recentStop() : editedStop()) === path}
      select={() => select(section, path, path)} open={(where, focus) => openFile(path, where, focus)} menu={(at) => rowMenu(at, path)} />
  );
  const linkHelp = () => app.ui.modal({
    title: 'Link two notes',
    content: (close) => (
      <div class="home-link-help">
        <p>Open a note and type <code>[[</code> in the editor. Choose a note from the suggestions to insert a link.</p>
        <Show when={noteCount()}><button type="button" class="home-action" onClick={() => { close(); run('switcher:open'); }}>Open note</button></Show>
      </div>
    ),
  });

  return (
    <div class="home" onFocusOut={(ev) => {
      if (ev.relatedTarget instanceof Node && !ev.currentTarget.contains(ev.relatedTarget)) setSelection(undefined);
    }}>
      <div class="home-content">
        <header class="home-header">
          <time class="home-date" dateTime={new Date(now()).toISOString()}>{date.format(now())}</time>
          <h1 title={app.vault.name}>{app.vault.name}</h1>
          <p class="home-count">
            <Show when={activity()} fallback={<Show when={noteCount() === 0}>0 notes</Show>}>
              {(a) => <>{number.format(a().notes)} {a().notes === 1 ? 'note' : 'notes'}<Show when={a().tags}> · {number.format(a().tags)} {a().tags === 1 ? 'tag' : 'tags'}</Show></>}
            </Show>
          </p>
          <nav class="home-actions" aria-label="Quick actions">
            <For each={actions()}>
              {(action) => {
                const binding = () => (keymapVersion(), app.commands.primaryBinding(action.id));
                return (
                  <button type="button" class="home-action" classList={{ 'is-primary': gettingStarted() && action.id === 'app:new-note' }}
                    title={binding() ? `${action.label} (${app.commands.label(binding()!.key)})` : undefined}
                    onClick={() => run(action.id)}>
                    <Icon name={action.icon} />
                    <span>{action.label}</span>
                    <Show when={binding()}>{(current) => (
                      <span class="home-key-hint" aria-hidden="true"><KeyCombo commands={app.commands} sequence={current().key} /></span>
                    )}</Show>
                  </button>
                );
              }}
            </For>
          </nav>
        </header>
        <Show when={gettingStarted()}>
          <section class="home-getting-started" aria-label="Getting started">
            <div class="home-section-head">
              <h2>Getting started</h2>
              <button type="button" class="home-inline" onClick={() => app.settings.setData('home:gettingStartedDismissed', true)}>Dismiss</button>
            </div>
            <ol class="home-actions home-steps">
              <For each={steps()}>{(step, i) => (
                <li class="home-step" classList={{ 'is-done': step.done }} data-step={step.id}>
                  <span class="home-step-mark" aria-hidden="true">{step.done ? <Icon name="check" /> : i() + 1}</span>
                  <span class="home-step-text">
                    <span class="home-step-label">{step.label}<span class="home-row-accessible-name">{step.done ? ', done' : ', to do'}</span></span>
                    <span class="home-step-help">{step.help}</span>
                  </span>
                </li>
              )}</For>
            </ol>
            <div class="home-step-links">
              <button type="button" class="home-inline" onClick={linkHelp}><Icon name="link-2" /> How linking works</button>
              <Show when={available('obsidian-import:run')}>
                <button type="button" class="home-inline" onClick={() => app.ui.openSettings('obsidian-import')}><Icon name="import" /> Import from Obsidian</button>
              </Show>
              <Show when={available('command-palette:open')}>
                <button type="button" class="home-inline" onClick={() => run('command-palette:open')}><Icon name="command" /> Open the command palette</button>
              </Show>
            </div>
          </section>
        </Show>
        <div class="home-grid" onKeyDown={moveFocus}>
          <Show when={recent().length || !gettingStarted()}>
            <section class="home-section" aria-label="Recent">
              <div class="home-section-head"><h2>Recent</h2></div>
              <Show when={recent().length} fallback={<p class="home-empty">Notes you open appear here.</p>}>
                <ul class="home-list" role="list">
                  <For each={recent()}>{(path, i) => noteRow('recent', path, () => app.workspace.recentOpenedAt?.(path),
                    () => i() ? app.workspace.recentOpenedAt?.(recent()[i() - 1]) : undefined)}</For>
                </ul>
              </Show>
            </section>
          </Show>
          <Show when={showBookmarks() || edited().length || !gettingStarted()}>
            <div class="home-side">
              <Show when={showBookmarks()}>
                <section class="home-section" aria-label="Bookmarks">
                  <div class="home-section-head">
                    <h2>Bookmarks</h2>
                    <button type="button" class="home-inline" aria-haspopup="menu" disabled={!store()?.loaded()} onClick={addBookmarkMenu}>
                      <Icon name="bookmark-plus" /> Add bookmark
                    </button>
                  </div>
                  <Show when={bookmarkRows().length} fallback={<p class="home-empty">Bookmark notes you return to. Right-click a note and choose Bookmark.</p>}>
                    <ul class="home-list" role="list">
                      <For each={bookmarkRows()}>{(item) => (
                        <HomeRow path={item.path} folder={item.type === 'folder'} icon={item.type === 'file' ? undefined : iconForBookmark(item)}
                          label={bookmarkTitle(item, item.type === 'file' && item.path ? name(item.path) : undefined)}
                          detail={item.type === 'file' ? (dirname(item.path ?? '') || 'Vault root') : item.type === 'folder' ? 'Folder' : item.type === 'search' ? 'Saved search' : item.type === 'graph' ? 'View' : 'Web link'}
                          fontEpoch={fontEpoch} tabStop={bookmarkStop() === item.id}
                          select={() => select('bookmarks', item.id, item.path)} menu={(at) => rowMenu(at, item.path, item)}
                          open={(where, focus) => {
                            if (item.type === 'file' && item.path) openFile(item.path, where, focus, item.subpath);
                            else if (focus !== false) openBookmark(app, item, where);
                          }} />
                      )}</For>
                    </ul>
                    <Show when={bookmarks().length > HOME_ROWS}>
                      <button type="button" class="home-inline home-all" onClick={() => app.workspace.revealPane('bookmarks')}>Show all bookmarks <Icon name="arrow-right" /></button>
                    </Show>
                  </Show>
                </section>
              </Show>
              <Show when={edited().length || !gettingStarted()}>
                <section class="home-section" aria-label="Recently edited" aria-busy={pendingEdits()}
                  style={{ '--home-section-rows': pendingEdits() ? reservedEditRows() : undefined }}>
                  <div class="home-section-head"><h2>Recently edited</h2></div>
                  <Show when={edited().length} fallback={
                    <p class="home-empty">{activity() === null ? 'Recent edits are unavailable.' : activity() ? 'Edits to other notes appear here.' : 'Finding recent edits…'}</p>
                  }>
                    <ul class="home-list" role="list">
                      <For each={edited().map(({ path }) => path)}>{(path, i) => noteRow('edited', path, () => editedTimes().get(path),
                        () => i() ? edited()[i() - 1]?.mtime : undefined)}</For>
                    </ul>
                  </Show>
                </section>
              </Show>
            </div>
          </Show>
        </div>
      </div>
    </div>
  );
}
