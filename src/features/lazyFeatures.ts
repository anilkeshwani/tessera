import type { App, Feature } from '@/core/app';
import { isMarkdown } from '@/core/path';
import { canOpenFolder } from './customize/shared';
import { lazyFeature, type CommandSpec } from './lazyFeature';
import { isHttpUrl } from './workflow/webviewer/url';
import '@/styles/panes.css';
import '@/styles/workflow.css';

/**
 * Eager stubs for the features that load on first use. Each manifest lists the ids, names, icons
 * and hotkeys the real feature registers; `tests/unit/lazy_features_manifest.test.ts` keeps the two
 * in step. Do not import a feature module statically here.
 */

const reveal = (id: string, name: string, icon: string, pane: string): CommandSpec => ({ id, name, icon, run: (app) => app.workspace.revealPane(pane) });
const hasFile = (app: App) => !!app.workspace.activeFile();
const hasEditor = (app: App) => !!app.workspace.activeEditor();
const hasMarkdownFile = (app: App) => {
  const f = app.workspace.activeFile();
  return !!f && isMarkdown(f);
};
const never = () => false;

export const homeLazyFeature = lazyFeature(
  { id: 'home', name: 'Home', description: 'Open recent notes and bookmarks.', core: true },
  () => import('./home').then((m) => m.homeFeature),
  {
    commands: [{ id: 'home:open', name: 'Open home', icon: 'house', run: (app) => { app.workspace.openView('home'); } }],
    views: [{ type: 'home', icon: 'house', title: () => 'Home', afterPaint: true }],
    ribbon: [{ id: 'home', title: 'Open home', icon: 'house' }],
  },
);

export const attachmentsLazyFeature = lazyFeature(
  { id: 'attachments', name: 'Attachments', description: 'Find unused and missing attachments.' },
  () => import('./attachments').then((m) => m.attachmentsFeature),
  {
    commands: [{ id: 'attachments:find-unused', name: 'Attachments: find unused attachments', icon: 'paperclip' }],
    views: [{ type: 'attachments', icon: 'paperclip', title: () => 'Attachments' }],
  },
);

export const searchLazyFeature = lazyFeature(
  { id: 'search', name: 'Search', description: 'Search the vault with operators, regular expressions and property filters.' },
  () => import('./panes/search').then((m) => m.searchFeature),
  {
    commands: [
      { id: 'global-search:open', name: 'Search: search in all files', icon: 'search', hotkeys: [{ modifiers: ['Mod', 'Shift'], key: 'f' }] },
      { id: 'global-search:replace', name: 'Search: replace in all notes', icon: 'replace', hotkeys: [{ modifiers: ['Mod', 'Alt', 'Shift'], key: 'f' }] },
      { id: 'global-search:undo-replace', name: 'Search: undo last replace', icon: 'undo-2', available: never, conditional: true },
    ],
    panes: [{ id: 'search', title: 'Search', icon: 'search', side: 'left', order: 10 }],
    // The URI handler and tag links dispatch this event; replay it once the pane code has loaded.
    eager(_app, lazy) {
      const onSearch = (e: Event) => {
        if (lazy.ready()) return;
        const detail = (e as CustomEvent).detail;
        void lazy.ensure().then(() => window.dispatchEvent(new CustomEvent('tessera:search', { detail })), () => {});
      };
      window.addEventListener('tessera:search', onSearch);
      return () => window.removeEventListener('tessera:search', onSearch);
    },
  },
);

/**
 * Desktop only: `index.ts` adds it when building for Electron, so the web bundle carries none of it.
 * The real feature registers its commands itself once it loads after startup.
 */
export const gitLazyFeature = (): Feature => {
  const f = lazyFeature(
    { id: 'git', name: 'Source control', description: 'Stage, commit, push and review changes with the system git.', defaultOn: true },
    () => import('./git').then((m) => m.gitFeature),
    {
      panes: [{ id: 'git', title: 'Source control', icon: 'git-branch', side: 'left', order: 40 }],
      // Restored diff and history tabs wait for the feature instead of showing an unknown view.
      views: [
        { type: 'git-diff', icon: 'git-compare', title: (s) => (s.state?.spec as { title?: string } | undefined)?.title ?? 'Changes' },
        { type: 'git-history', icon: 'history', title: (s) => (typeof s.state?.path === 'string' && s.state.path ? `History of ${s.state.path.replace(/^.*\//, '')}` : 'History') },
      ],
      background: true,
    },
  );
  return { ...f, setup: (app) => (window.tesseraNative?.git ? f.setup(app) : undefined) };
};

export const bookmarksLazyFeature = lazyFeature(
  { id: 'bookmarks', name: 'Bookmarks', description: 'Bookmark notes, folders, searches, headings and blocks, and organize them in groups.' },
  () => import('./panes/bookmarks').then((m) => m.bookmarksFeature),
  {
    commands: [
      { id: 'bookmarks:bookmark-current-file', name: 'Bookmarks: bookmark current file', icon: 'bookmark-plus', available: hasFile },
      { id: 'bookmarks:bookmark-current-search', name: 'Bookmarks: bookmark current search', icon: 'search', available: never },
      { id: 'bookmarks:bookmark-heading', name: 'Bookmarks: bookmark heading under cursor', icon: 'heading', available: hasEditor },
      { id: 'bookmarks:bookmark-block', name: 'Bookmarks: bookmark block under cursor', icon: 'hash', available: hasEditor },
      { id: 'bookmarks:bookmark-all-tabs', name: 'Bookmarks: bookmark all tabs', icon: 'bookmark-plus', available: (app) => app.workspace.leaves().some((l) => !!l.viewState().file) },
      { id: 'bookmarks:open', name: 'Bookmarks: open bookmark', icon: 'bookmark' },
      reveal('bookmarks:show', 'Bookmarks: show bookmarks pane', 'bookmark', 'bookmarks'),
    ],
    panes: [{ id: 'bookmarks', title: 'Bookmarks', icon: 'bookmark', side: 'left', order: 20 }],
    // The "Bookmark" entry of the file menu needs the store, so the feature loads after startup.
    fileMenu: true,
    background: true,
  },
);

export const backlinksLazyFeature = lazyFeature(
  { id: 'backlinks', name: 'Backlinks', description: 'See which notes link to the current note, and link plain-text mentions.' },
  () => import('./panes/backlinks').then((m) => m.backlinksFeature),
  {
    commands: [reveal('backlinks:open', 'Backlinks: show backlinks pane', 'link', 'backlinks')],
    panes: [{ id: 'backlinks', title: 'Backlinks', icon: 'link', side: 'right', order: 10 }],
    // The status bar count has to exist without a trigger.
    status: [{ id: 'backlinks:count', order: 40 }],
    background: true,
  },
);

export const outgoingLazyFeature = lazyFeature(
  { id: 'outgoing-links', name: 'Outgoing links', description: 'Lists the links in the current note, unresolved links and mentions of other notes.' },
  () => import('./panes/outgoing').then((m) => m.outgoingLinksFeature),
  {
    commands: [reveal('outgoing-links:open', 'Outgoing links: show outgoing links pane', 'link-2', 'outgoing-links')],
    panes: [{ id: 'outgoing-links', title: 'Outgoing links', icon: 'link-2', side: 'right', order: 20 }],
  },
);

export const tagsLazyFeature = lazyFeature(
  { id: 'tags-view', name: 'Tags view', description: 'Browse every tag in the vault, search by tag, and rename, merge, nest or delete tags across notes.' },
  () => import('./panes/tags').then((m) => m.tagsFeature),
  {
    commands: [
      reveal('tags-view:open', 'Tags view: show tags', 'tags', 'tags'),
      { id: 'tags-view:rename-tag', name: 'Tags: Rename tag...', icon: 'pencil' },
      { id: 'tags-view:merge-tags', name: 'Tags: Merge tags...', icon: 'tags' },
      { id: 'tags-view:delete-tag', name: 'Tags: Delete tag...', icon: 'trash-2' },
    ],
    panes: [{ id: 'tags', title: 'Tags', icon: 'tags', side: 'left', order: 30 }],
  },
);

export const outlineLazyFeature = lazyFeature(
  { id: 'outline', name: 'Outline', description: 'Shows the headings of the current note and lets you jump to or reorder sections.' },
  () => import('./panes/outline').then((m) => m.outlineFeature),
  {
    commands: [reveal('outline:open', 'Outline: show outline', 'document-outline', 'outline')],
    panes: [{ id: 'outline', title: 'Outline', icon: 'document-outline', side: 'right', order: 40 }],
  },
);

export const tasksLazyFeature = lazyFeature(
  { id: 'tasks', name: 'Tasks', description: 'Lists the tasks in every note by due date, and toggles tasks or sets due dates in place.' },
  () => import('./panes/tasks').then((m) => m.tasksFeature),
  {
    commands: [
      reveal('tasks:open', 'Tasks: open pane', 'list-checks', 'tasks'),
      { id: 'tasks:set-due', name: 'Tasks: set due date on current line', icon: 'calendar' },
      { id: 'tasks:toggle-done', name: 'Tasks: toggle done', icon: 'check' },
    ],
    panes: [{ id: 'tasks', title: 'Tasks', icon: 'list-checks', side: 'right', order: 35 }],
  },
);

export const propertiesLazyFeature = lazyFeature(
  { id: 'properties-view', name: 'Properties view', description: 'Edit the properties of the current note and manage property names and types across the vault.' },
  () => import('./panes/properties').then((m) => m.propertiesFeature),
  {
    commands: [
      reveal('properties:open', 'Properties view: show file properties', 'file-properties', 'file-properties'),
      reveal('properties:open-vault', 'Properties view: show all properties', 'properties', 'all-properties'),
    ],
    panes: [
      { id: 'file-properties', title: 'File properties', icon: 'file-properties', side: 'right', order: 50 },
      { id: 'all-properties', title: 'All properties', icon: 'properties', side: 'right', order: 60 },
    ],
  },
);

export const footnotesLazyFeature = lazyFeature(
  { id: 'footnotes-view', name: 'Footnotes view', description: 'Lists the footnotes of the current note and jumps to their references.' },
  () => import('./panes/footnotes').then((m) => m.footnotesFeature),
  {
    commands: [reveal('footnotes:open', 'Footnotes view: show footnotes', 'text-quote', 'footnotes')],
    panes: [{ id: 'footnotes', title: 'Footnotes', icon: 'text-quote', side: 'right', order: 70 }],
  },
);

export const basesLazyFeature = lazyFeature(
  { id: 'bases', name: 'Databases', description: 'Table, board, gallery and list views over the properties of your notes, saved as .base files or base code blocks.', defaultOn: true },
  () => import('./bases').then((m) => m.basesLazyImpl),
  {
    commands: [
      { id: 'bases:new', name: 'Databases: Create new database', icon: 'table-2' },
      { id: 'bases:insert', name: 'Databases: Insert database into note', icon: 'table-2', available: hasEditor },
    ],
    views: [{ type: 'base', extensions: ['base'], icon: 'table-2' }],
    // The block processor is a few lines; the database engine loads when the first block renders.
    eager: (app) => {
      let off: (() => void) | null = null;
      let disposed = false;
      void import('./bases/codeblock').then((m) => {
        if (!disposed) off = m.registerBaseCodeBlock(app);
      });
      return () => {
        disposed = true;
        off?.();
      };
    },
  },
);

export const canvasLazyFeature = lazyFeature(
  { id: 'canvas', name: 'Canvas', description: 'Lay out notes, media and links on an infinite board saved as JSON Canvas.', defaultOn: true },
  () => import('./canvas').then((m) => m.canvasFeature),
  {
    commands: [
      { id: 'canvas:new', name: 'Create new canvas', icon: 'layout-dashboard' },
      // A canvas tab loads the feature, so before it loads no canvas is active.
      { id: 'canvas:convert-to-file', name: 'Convert card to file', icon: 'file-plus', available: never },
      { id: 'canvas:zoom-to-fit', name: 'Zoom canvas to fit', icon: 'maximize-2', available: never },
      { id: 'canvas:undo', name: 'Undo canvas change', icon: 'undo-2', available: never },
      { id: 'canvas:redo', name: 'Redo canvas change', icon: 'redo-2', available: never },
      { id: 'canvas:select-all', name: 'Select all canvas cards', icon: 'box-select', available: never },
      { id: 'canvas:duplicate', name: 'Duplicate canvas selection', icon: 'copy', available: never },
      { id: 'canvas:group', name: 'Group canvas selection', icon: 'group', available: never },
      { id: 'canvas:delete', name: 'Delete canvas selection', icon: 'trash-2', available: never },
      { id: 'canvas:clear-selection', name: 'Clear canvas selection', icon: 'x', available: never },
      { id: 'canvas:zoom-to-selection', name: 'Zoom canvas to selection', icon: 'scan', available: never },
      { id: 'canvas:zoom-in', name: 'Zoom canvas in', icon: 'zoom-in', available: never },
      { id: 'canvas:zoom-out', name: 'Zoom canvas out', icon: 'zoom-out', available: never },
    ],
    views: [{ type: 'canvas', extensions: ['canvas'], icon: 'layout-dashboard' }],
  },
);

const syncStub = lazyFeature(
  { id: 'sync', name: 'Sync', description: 'Syncs the vault between devices through a private git repository you own (GitHub, GitLab, Gitea or any HTTPS git server).', defaultOn: false },
  () => import('./sync').then((m) => m.syncFeature),
  {
    commands: [
      { id: 'sync:now', name: 'Sync: Sync now', icon: 'refresh-cw' },
      { id: 'sync:setup', name: 'Sync: Set up or edit connection', icon: 'refresh-cw' },
      { id: 'sync:activity', name: 'Sync: Show activity', icon: 'activity', available: never },
      { id: 'sync:file-history', name: 'Sync: Show history of the current note', icon: 'history', available: never },
    ],
    tabs: [{ id: 'sync', title: 'Sync', icon: 'refresh-cw', section: 'features', order: 5 }],
    status: [{ id: 'sync:status', order: 20 }],
    fileMenu: true,
    // The controller watches the vault and syncs in the background.
    background: true,
  },
);

/** Sync credentials are keyed by an id that the main process cannot tie to a remote vault, so a remote vault gets no sync at all. */
export const syncLazyFeature: Feature = { ...syncStub, setup: (app) => (app.fs.kind === 'remote' ? undefined : syncStub.setup(app)) };

// One generated set of commands per period, in step with `workflow/periodic/commands.ts`.
const periodCommands = ['Dai', 'Week', 'Month', 'Quarter', 'Year'].flatMap((P, i) => {
  const p = P.toLowerCase();
  const c = (id: string, name: string, icon: string) => ({ id: `daily-notes:open-${id}${i ? '-' + p : ''}`, name: `${P}ly notes: Open ${name}`, icon });
  return [
    ...(i ? [c('this', `this ${p}'s note`, 'calendar')] : [c('today', "today's daily note", 'calendar'), c('yesterday', "yesterday's daily note", 'arrow-left'), c('tomorrow', "tomorrow's daily note", 'arrow-right')]),
    c('previous', `previous ${p}ly note`, 'chevron-left'),
    c('next', `next ${p}ly note`, 'chevron-right'),
  ];
});
export const dailyLazyFeature = lazyFeature(
  { id: 'daily-notes', name: 'Periodic notes', description: 'Daily, weekly, monthly, quarterly and yearly notes, with a calendar.', defaultOn: true },
  () => import('./workflow/daily').then((m) => m.dailyNotesFeature),
  {
    commands: periodCommands,
    panes: [{ id: 'calendar', title: 'Calendar', icon: 'calendar-days', side: 'right', order: 30 }],
    tabs: [{ id: 'daily-notes', title: 'Periodic notes', icon: 'calendar', section: 'features', order: 10 }],
    background: (app) => !!app.settings.store.dailyNotes?.openOnStartup,
  },
);

export const templatesLazyFeature = lazyFeature(
  { id: 'templates', name: 'Templates', description: 'Inserts snippets of note text from a template folder, with date, time and title variables.', defaultOn: true },
  () => import('./workflow/templates').then((m) => m.templatesFeature),
  {
    commands: [
      { id: 'templates:insert', name: 'Templates: Insert template', icon: 'layout-template' },
      { id: 'templates:insert-date', name: 'Templates: Insert current date', icon: 'calendar' },
      { id: 'templates:insert-time', name: 'Templates: Insert current time', icon: 'clock' },
    ],
    tabs: [{ id: 'templates', title: 'Templates', icon: 'layout-template', section: 'features', order: 20 }],
    eager: (app) => {
      let active = true;
      const off = app.vault.on('rename', (entry, oldPath) => {
        void import('./workflow/templates/defaultRules').then((m) => {
          if (active) m.renameTemplateRules(app.settings, oldPath, entry.path);
        });
      });
      return () => { active = false; off(); };
    },
  },
);

export const uniqueNoteLazyFeature = lazyFeature(
  { id: 'unique-note', name: 'Unique note creator', description: 'Creates a note named with a timestamp, for Zettelkasten-style ids.', defaultOn: false },
  () => import('./workflow/unique').then((m) => m.uniqueNoteFeature),
  {
    commands: [{ id: 'unique-note:create', name: 'Unique note creator: Create new unique note', icon: 'file-plus' }],
    tabs: [{ id: 'unique-note', title: 'Unique note creator', icon: 'file-plus', section: 'features', order: 30 }],
  },
);

export const composerLazyFeature = lazyFeature(
  { id: 'note-composer', name: 'Note composer', description: 'Merges notes and splits a selection or a heading section into other notes.', defaultOn: true },
  () => import('./workflow/composer').then((m) => m.noteComposerFeature),
  {
    commands: [
      { id: 'note-composer:merge', name: 'Note composer: Merge current note into another file', icon: 'files' },
      { id: 'note-composer:extract-selection', name: 'Note composer: Extract current selection', icon: 'scissors' },
      { id: 'note-composer:extract-heading', name: 'Note composer: Extract current heading', icon: 'scissors' },
    ],
    tabs: [{ id: 'note-composer', title: 'Note composer', icon: 'files', section: 'features', order: 40 }],
  },
);

export const randomNoteLazyFeature = lazyFeature(
  { id: 'random-note', name: 'Random note', description: 'Opens a random note from the vault.', defaultOn: true },
  () => import('./workflow/random').then((m) => m.randomNoteFeature),
  {
    commands: [{ id: 'random-note:open', name: 'Random note: Open random note', icon: 'dices' }],
  },
);

export const recoveryLazyFeature = lazyFeature(
  { id: 'file-recovery', name: 'File recovery', description: 'Keeps recent snapshots of your notes so you can compare and restore earlier text.', defaultOn: true },
  () => import('./workflow/recovery').then((m) => m.fileRecoveryFeature),
  {
    commands: [{ id: 'file-recovery:open', name: 'File recovery: Open snapshots', icon: 'history' }],
    tabs: [{ id: 'file-recovery', title: 'File recovery', icon: 'history', section: 'features', order: 50 }],
    // Snapshots follow edits, so the feature has to watch the vault from the start.
    background: true,
  },
);

export const workspacesLazyFeature = lazyFeature(
  { id: 'workspaces', name: 'Workspaces', description: 'Saves the arrangement of tabs and panes under a name and loads it later.', defaultOn: false },
  () => import('./workflow/workspaces').then((m) => m.workspacesFeature),
  {
    commands: [
      { id: 'workspaces:save', name: 'Workspaces: Save workspace layout', icon: 'save' },
      { id: 'workspaces:load', name: 'Workspaces: Load workspace layout', icon: 'layout-dashboard' },
      { id: 'workspaces:manage', name: 'Workspaces: Manage workspace layouts', icon: 'layout-list' },
    ],
  },
);

export const slidesLazyFeature = lazyFeature(
  { id: 'slides', name: 'Slides', description: 'Presents a note as full-screen slides separated by --- lines.', defaultOn: true },
  () => import('./workflow/slides').then((m) => m.slidesFeature),
  { commands: [{ id: 'slides:start', name: 'Slides: Start presentation', icon: 'presentation' }] },
);

export const audioLazyFeature = lazyFeature(
  { id: 'audio-recorder', name: 'Audio recorder', description: 'Records audio from the microphone and embeds it in the active note.', defaultOn: false },
  () => import('./workflow/audio').then((m) => m.audioRecorderFeature),
  {
    commands: [
      // Nothing records before the feature loads.
      { id: 'audio-recorder:start', name: 'Audio recorder: Start recording', icon: 'mic', conditional: true },
      { id: 'audio-recorder:stop', name: 'Audio recorder: Stop recording', icon: 'square', available: never },
    ],
    status: [{ id: 'audio-recorder:status', order: 5 }],
  },
);

const hostOf = (href: string) => {
  try {
    return new URL(href).hostname;
  } catch {
    return href;
  }
};
export const webViewerLazyFeature = lazyFeature(
  { id: 'web-viewer', name: 'Web viewer', description: 'Opens web pages in a tab, with an address bar and a way to save links to notes.', defaultOn: false },
  () => import('./workflow/webviewer').then((m) => m.webViewerFeature),
  {
    commands: [{ id: 'web-viewer:open', name: 'Web viewer: Open web page', icon: 'globe' }],
    views: [{ type: 'webview', icon: 'globe', title: (s) => (isHttpUrl(s.state?.url) ? hostOf(s.state.url) : 'Web viewer') }],
  },
);

export const importExportLazyFeature = lazyFeature(
  { id: 'import-export', name: 'Import and export', description: 'Imports a folder of Markdown files, converts link styles, and exports the vault as a ZIP or a note as HTML.', defaultOn: true },
  () => import('./workflow/importexport').then((m) => m.importExportFeature),
  {
    commands: [
      { id: 'import:markdown-folder', name: 'Importer: Import a folder of Markdown files', icon: 'folder-input' },
      { id: 'import:convert-links', name: 'Importer: Convert links between Markdown and wikilink styles', icon: 'replace' },
      { id: 'import:convert-links-to-wikilinks', name: 'Importer: Convert Markdown links to wikilinks in this note', icon: 'replace', available: hasMarkdownFile },
      { id: 'import:convert-links-to-markdown', name: 'Importer: Convert wikilinks to Markdown links in this note', icon: 'replace', available: hasMarkdownFile },
      { id: 'import:convert-vault-links-to-wikilinks', name: 'Importer: Convert Markdown links to wikilinks in the whole vault', icon: 'replace' },
      { id: 'import:convert-vault-links-to-markdown', name: 'Importer: Convert wikilinks to Markdown links in the whole vault', icon: 'replace' },
      { id: 'export:vault-zip', name: 'Export: Download the vault as a ZIP file', icon: 'archive' },
      { id: 'export:note-html', name: 'Export: Download this note as HTML', icon: 'file-code', available: hasMarkdownFile },
      { id: 'export:note-html-toc', name: 'Export: Download this note as HTML with contents', icon: 'file-code', available: hasMarkdownFile },
      { id: 'export:copy-rich-text', name: 'Copy as rich text', icon: 'clipboard-copy', available: hasMarkdownFile },
      { id: 'export:copy-html-source', name: 'Copy as HTML source', icon: 'code', available: hasMarkdownFile },
    ],
  },
);

export const pluginsLazyFeature = lazyFeature(
  { id: 'plugins', name: 'Plugins', description: 'Loads plugins from the vault. Off until the user enables plugins.', core: true },
  () => import('./customize/plugins').then((m) => m.pluginsFeature),
  {
    commands: [
      { id: 'plugins:reload', name: 'Plugins: reload all plugins', icon: 'refresh-cw' },
      { id: 'plugins:open-folder', name: 'Plugins: open plugins folder', icon: 'folder-open', available: canOpenFolder },
    ],
    tabs: [{ id: 'plugins', title: 'Plugins', icon: 'puzzle', order: 33, section: 'options' }],
    // Enabled plugins start with the vault.
    background: true,
  },
);

export const obsidianImportLazyFeature = lazyFeature(
  { id: 'obsidian-import', name: 'Obsidian settings import', description: 'Imports documented settings from the .obsidian folder, once.', core: true },
  () => import('./customize/obsidianImport').then((m) => m.obsidianImportFeature),
  {
    commands: [{ id: 'obsidian-import:run', name: 'Import settings from Obsidian', icon: 'import' }],
    tabs: [{ id: 'obsidian-import', title: 'Import from Obsidian', icon: 'import', order: 34, section: 'options' }],
    // Offers the import shortly after the vault opens.
    background: true,
  },
);
