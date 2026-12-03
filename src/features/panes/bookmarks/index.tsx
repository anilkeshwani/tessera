import { createComponent } from 'solid-js';
import type { App, Feature } from '@/core/app';
import { stripHeadingForLink } from '@/core/links';
import { parseMarkdown } from '@/core/metadata/parse';
import { Icon } from '@/ui/Icon';
import { searchState } from '../search/state';
import { headingAtLine } from '../outline/section';
import { BookmarksPane } from './BookmarksPane';
import { openBookmark, iconForBookmark } from './open';
import { createBookmarkStore, toggleBookmark } from './store';
import { addItem, bookmarkTitle, findByTarget, removeItem, walk, type BookmarkItem } from './tree';

export { toggleBookmark, isBookmarked, bookmarkSearch } from './store';

export const bookmarksFeature: Feature = {
  id: 'bookmarks',
  name: 'Bookmarks',
  description: 'Bookmark notes, folders, searches, headings and blocks, and organize them in groups.',
  setup(app) {
    const store = createBookmarkStore(app);
    const offs: (() => void)[] = [];

    offs.push(
      app.workspace.registerPane({ id: 'bookmarks', title: 'Bookmarks', icon: 'bookmark', side: 'left', order: 20, component: () => createComponent(BookmarksPane, { app, store }) }),
      app.workspace.registerFileMenu((paths) => {
        const path = paths[0];
        if (paths.length !== 1 || !path || app.vault.get(path)?.isFolder) {
          if (paths.length !== 1 || !path) return [];
          const exists = !!findByTarget(store.items(), { type: 'folder', path });
          return [{ label: exists ? 'Remove bookmark' : 'Bookmark', icon: 'bookmark', onClick: () => toggleFolder(app, store, path) }];
        }
        const on = !!findByTarget(store.items(), { type: 'file', path, subpath: '' });
        return [{ label: on ? 'Remove bookmark' : 'Bookmark', icon: 'bookmark', onClick: () => void toggleBookmark(app, path) }];
      }),
      app.commands.register({
        id: 'bookmarks:bookmark-current-file',
        name: 'Bookmarks: bookmark current file',
        icon: 'bookmark-plus',
        check(checking) {
          const p = app.workspace.activeFile();
          if (!p) return false;
          if (!checking) {
            const on = toggleBookmark(app, p);
            app.ui.notice(on ? 'Bookmarked' : 'Bookmark removed');
          }
          return true;
        },
      }),
      app.commands.register({
        id: 'bookmarks:bookmark-current-search',
        name: 'Bookmarks: bookmark current search',
        icon: 'search',
        check(checking) {
          const q = searchState(app).query().trim();
          if (!q) return false;
          if (!checking) {
            if (findByTarget(store.items(), { type: 'search', query: q })) app.ui.notice('This search is already bookmarked');
            else {
              store.update((l) => addItem(l, { type: 'search', query: q }));
              app.ui.notice('Search bookmarked');
            }
          }
          return true;
        },
      }),
      app.commands.register({
        id: 'bookmarks:bookmark-heading',
        name: 'Bookmarks: bookmark heading under cursor',
        icon: 'heading',
        check(checking) {
          const ed = app.workspace.activeEditor();
          if (!ed) return false;
          if (!checking) {
            const hs = parseMarkdown(ed.getValue()).headings;
            const h = hs[headingAtLine(hs, ed.getCursor().line)];
            if (!h) app.ui.notice('The cursor is not under a heading');
            else addSubpath(app, store, ed.path, `#${stripHeadingForLink(h.heading)}`);
          }
          return true;
        },
      }),
      app.commands.register({
        id: 'bookmarks:bookmark-block',
        name: 'Bookmarks: bookmark block under cursor',
        icon: 'hash',
        check(checking) {
          const ed = app.workspace.activeEditor();
          if (!ed) return false;
          if (!checking) {
            const offset = ed.posToOffset(ed.getCursor());
            const block = Object.values(parseMarkdown(ed.getValue()).blocks).find((b) => b.pos.start <= offset && offset <= b.pos.end);
            if (!block) app.ui.notice('Give the block an id such as ^my-block first');
            else addSubpath(app, store, ed.path, `#^${block.id}`);
          }
          return true;
        },
      }),
      app.commands.register({
        id: 'bookmarks:bookmark-all-tabs',
        name: 'Bookmarks: bookmark all tabs',
        icon: 'bookmark-plus',
        check(checking) {
          const files = openFiles(app);
          if (!files.length) return false;
          if (!checking) {
            const title = `Tabs ${new Date().toISOString().slice(0, 16).replace('T', ' ')}`;
            store.update((l) => addItem(l, { type: 'group', title, items: files.map((path) => ({ id: `${path}:${Date.now()}`, type: 'file', path })) }));
            app.ui.notice(`Bookmarked ${files.length} ${files.length === 1 ? 'tab' : 'tabs'}`);
          }
          return true;
        },
      }),
      app.commands.register({
        id: 'bookmarks:open',
        name: 'Bookmarks: open bookmark',
        icon: 'bookmark',
        run() {
          const all: BookmarkItem[] = [];
          walk(store.items(), (it) => it.type !== 'group' && all.push(it));
          if (!all.length) {
            app.workspace.revealPane('bookmarks');
            return;
          }
          app.ui.suggest<BookmarkItem>({
            placeholder: 'Open bookmark',
            emptyText: 'No matching bookmarks',
            items: (q) => {
              const s = q.trim().toLowerCase();
              return all.filter((i) => !s || bookmarkTitle(i).toLowerCase().includes(s) || (i.path ?? '').toLowerCase().includes(s));
            },
            render: (i) => (
              <span class="bk-suggest">
                <Icon name={iconForBookmark(i)} size={15} />
                <span>{bookmarkTitle(i)}</span>
              </span>
            ),
            onChoose: (i, ev) => openBookmark(app, i, ev.mod ? 'tab' : 'current'),
          });
        },
      }),
      app.commands.register({ id: 'bookmarks:show', name: 'Bookmarks: show bookmarks pane', icon: 'bookmark', run: () => app.workspace.revealPane('bookmarks') }),
      () => store.dispose(),
    );
    return () => offs.reverse().forEach((o) => o());
  },
};

function openFiles(app: App): string[] {
  const seen = new Set<string>();
  for (const leaf of app.workspace.leaves()) {
    const f = leaf.viewState().file;
    if (f) seen.add(f);
  }
  return [...seen];
}

function toggleFolder(app: App, store: ReturnType<typeof createBookmarkStore>, path: string): void {
  const existing = findByTarget(store.items(), { type: 'folder', path });
  if (existing) store.update((l) => removeItem(l, existing.id));
  else store.update((l) => addItem(l, { type: 'folder', path }));
  void app;
}

function addSubpath(app: App, store: ReturnType<typeof createBookmarkStore>, path: string, subpath: string): void {
  if (findByTarget(store.items(), { type: 'file', path, subpath })) {
    app.ui.notice('Already bookmarked');
    return;
  }
  store.update((l) => addItem(l, { type: 'file', path, subpath }));
  app.ui.notice('Bookmarked');
}
