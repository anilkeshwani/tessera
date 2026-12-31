import type { App, Feature } from '@/core/app';
import { isMarkdown } from '@/core/path';
import { AGENT_VIEW_SPEC, agentPane, placementStore, SIDE_COMMANDS } from './agent/placementStore';
import { canOpenFolder } from './customize/shared';
import { DIAGRAM_COMMANDS } from './diagrams/commandTable';
import { lazyFeature, type CommandSpec } from './lazyFeature';
import { isHttpUrl } from './workflow/webviewer/url';
import '@/styles/panes.css';
import '@/styles/workflow.css';

/**
 * Eager stubs for the features that load on first use. Each manifest lists the ids, names, icons
 * and hotkeys the real feature registers; `tests/unit/lazy_features_manifest.test.ts` keeps the two
 * in step. Do not import a feature module statically here.
 */

const reveal = (id: string, icon: string, pane: string): CommandSpec => ({ id, icon, run: (app) => app.workspace.revealPane(pane) });
const hasFile = (app: App) => !!app.workspace.activeFile();
const hasEditor = (app: App) => !!app.workspace.activeEditor();
const hasMarkdownFile = (app: App) => {
  const f = app.workspace.activeFile();
  return !!f && isMarkdown(f);
};
const never = () => false;

export const homeLazyFeature = lazyFeature(
  { id: 'home', name: 'Home', core: true },
  () => import('./home').then((m) => m.homeFeature),
  {
    commands: [{ id: 'home:open', icon: 'house', run: (app) => { app.workspace.openView('home'); } }],
    views: [{ type: 'home', icon: 'house', title: () => 'Home', afterPaint: true }],
    ribbon: [{ id: 'home', title: 'Open home', icon: 'house' }],
  },
);

// The reader's commands act on an open PDF tab, and opening one loads the reader.
const pdfTab = (id: string, icon: string): CommandSpec => ({ id: `pdf:${id}`, icon, available: never });

export const pdfLazyFeature = lazyFeature(
  { id: 'pdf', name: 'PDF reader', core: true },
  () => import('./pdf').then((m) => m.pdfFeature),
  {
    commands: [
      { id: 'pdf:toggle-vault-search', icon: 'search' },
      pdfTab('find', 'search'),
      pdfTab('toggle-dark-pages', 'moon'),
      pdfTab('rotate-clockwise', 'rotate-cw'),
      pdfTab('rotate-counterclockwise', 'rotate-ccw'),
      pdfTab('toggle-pages', 'panel-left'),
      pdfTab('toggle-annotations', 'panel-right'),
      pdfTab('extract-highlights', 'file-plus'),
      pdfTab('undo', 'undo-2'),
      pdfTab('redo', 'redo-2'),
      pdfTab('copy-page-link', 'link'),
    ],
    views: [{ type: 'pdf', extensions: ['pdf'], icon: 'file-text' }],
    tabs: [{ id: 'pdf', icon: 'file-text', section: 'features', order: 55 }],
    // Vault search over PDF text runs without a trigger while the setting is on.
    background: (app) => !!app.settings.data<{ indexText?: boolean }>('pdf', {}).indexText,
  },
);

export const attachmentsLazyFeature = lazyFeature(
  { id: 'attachments', name: 'Attachments' },
  () => import('./attachments').then((m) => m.attachmentsFeature),
  {
    commands: [{ id: 'attachments:find-unused', icon: 'paperclip' }],
    views: [{ type: 'attachments', icon: 'paperclip', title: () => 'Attachments' }],
  },
);

export const searchLazyFeature = lazyFeature(
  { id: 'search', name: 'Search' },
  () => import('./panes/search').then((m) => m.searchFeature),
  {
    commands: [
      { id: 'global-search:open', icon: 'search', hotkeys: [{ modifiers: ['Mod', 'Shift'], key: 'f' }] },
      { id: 'global-search:replace', icon: 'replace', hotkeys: [{ modifiers: ['Mod', 'Alt', 'Shift'], key: 'f' }] },
      { id: 'global-search:undo-replace', icon: 'undo-2', available: never, conditional: true },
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
    { id: 'git', name: 'Source control', defaultOn: true },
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

/** Desktop only, like Git: `index.ts` adds it when building for Electron. */
export const agentLazyFeature = (): Feature => {
  const meta = { id: 'agent', name: 'Agent', defaultOn: false };
  // The stubs depend on where the user put the agent on this device, so they are built per app.
  const stub = (app: App) =>
    lazyFeature(meta, () => import('./agent').then((m) => m.agentFeature), {
      commands: [
        { id: 'agent:open', icon: 'sparkles' },
        { id: 'agent:new-tab', icon: 'plus' },
        { id: 'agent:move-to-tab', icon: 'maximize-2', conditional: true },
        // A tab that shows an agent loads the feature.
        { id: 'agent:move-to-sidebar', icon: 'panel-right', available: never },
        ...SIDE_COMMANDS.map(({ id, icon, side }) => ({ id, icon, available: (a: App) => placementStore(a).side() !== side })),
        { id: 'agent:new-conversation', icon: 'square-pen' },
        // No turn runs before the feature loads.
        { id: 'agent:stop', icon: 'square', available: never },
        { id: 'agent:show-history', icon: 'history' },
        // No conversation is shown before the feature loads.
        { id: 'agent:open-conversation-note', icon: 'file-text', available: never },
        { id: 'agent:add-selection', icon: 'text-select', available: (a) => !!a.workspace.activeEditor()?.getSelection().trim() },
      ],
      panes: [agentPane(placementStore(app).side())],
      // A restored review or agent tab waits for the feature instead of showing an unknown view.
      views: [
        { type: 'agent-review', icon: 'git-compare', title: (s) => (typeof s.state?.path === 'string' ? `Review ${s.state.path.replace(/^.*\//, '')}` : 'Review') },
        AGENT_VIEW_SPEC,
      ],
      tabs: [{ id: 'agent', icon: 'sparkles', section: 'features', order: 46 }],
    });
  return { ...meta, setup: (app) => (window.tesseraNative?.agent ? stub(app).setup(app) : undefined) };
};

export const bookmarksLazyFeature = lazyFeature(
  { id: 'bookmarks', name: 'Bookmarks' },
  () => import('./panes/bookmarks').then((m) => m.bookmarksFeature),
  {
    commands: [
      { id: 'bookmarks:bookmark-current-file', icon: 'bookmark-plus', available: hasFile },
      { id: 'bookmarks:bookmark-current-search', icon: 'search', available: never },
      { id: 'bookmarks:bookmark-heading', icon: 'heading', available: hasEditor },
      { id: 'bookmarks:bookmark-block', icon: 'hash', available: hasEditor },
      { id: 'bookmarks:bookmark-all-tabs', icon: 'bookmark-plus', available: (app) => app.workspace.leaves().some((l) => !!l.viewState().file) },
      { id: 'bookmarks:open', icon: 'bookmark' },
      reveal('bookmarks:show', 'bookmark', 'bookmarks'),
    ],
    panes: [{ id: 'bookmarks', title: 'Bookmarks', icon: 'bookmark', side: 'left', order: 20 }],
    // The "Bookmark" entry of the file menu needs the store, so the feature loads after startup.
    fileMenu: true,
    background: true,
  },
);

export const backlinksLazyFeature = lazyFeature(
  { id: 'backlinks', name: 'Backlinks' },
  () => import('./panes/backlinks').then((m) => m.backlinksFeature),
  {
    commands: [reveal('backlinks:open', 'link', 'backlinks')],
    panes: [{ id: 'backlinks', title: 'Backlinks', icon: 'link', side: 'right', order: 10 }],
    // The status bar count has to exist without a trigger.
    status: [{ id: 'backlinks:count', order: 40 }],
    background: true,
  },
);

export const outgoingLazyFeature = lazyFeature(
  { id: 'outgoing-links', name: 'Outgoing links' },
  () => import('./panes/outgoing').then((m) => m.outgoingLinksFeature),
  {
    commands: [reveal('outgoing-links:open', 'link-2', 'outgoing-links')],
    panes: [{ id: 'outgoing-links', title: 'Outgoing links', icon: 'link-2', side: 'right', order: 20 }],
  },
);

export const tagsLazyFeature = lazyFeature(
  { id: 'tags-view', name: 'Tags view' },
  () => import('./panes/tags').then((m) => m.tagsFeature),
  {
    commands: [
      reveal('tags-view:open', 'tags', 'tags'),
      { id: 'tags-view:rename-tag', icon: 'pencil' },
      { id: 'tags-view:merge-tags', icon: 'tags' },
      { id: 'tags-view:delete-tag', icon: 'trash-2' },
    ],
    panes: [{ id: 'tags', title: 'Tags', icon: 'tags', side: 'left', order: 30 }],
  },
);

export const outlineLazyFeature = lazyFeature(
  { id: 'outline', name: 'Outline' },
  () => import('./panes/outline').then((m) => m.outlineFeature),
  {
    commands: [reveal('outline:open', 'document-outline', 'outline')],
    panes: [{ id: 'outline', title: 'Outline', icon: 'document-outline', side: 'right', order: 40 }],
  },
);

export const tasksLazyFeature = lazyFeature(
  { id: 'tasks', name: 'Tasks' },
  () => import('./panes/tasks').then((m) => m.tasksFeature),
  {
    commands: [
      reveal('tasks:open', 'list-checks', 'tasks'),
      { id: 'tasks:set-due', icon: 'calendar' },
      { id: 'tasks:toggle-done', icon: 'check' },
      { id: 'tasks:set-scheduled', icon: 'calendar', available: hasEditor },
      { id: 'tasks:set-status', icon: 'circle', available: hasEditor },
      { id: 'tasks:cycle-priority', icon: 'flag', available: hasEditor },
      { id: 'tasks:insert-query', icon: 'list-checks', available: hasEditor },
      { id: 'tasks:show-missed', icon: 'clock' },
    ],
    panes: [{ id: 'tasks', title: 'Tasks', icon: 'list-checks', side: 'right', order: 35 }],
    tabs: [{ id: 'tasks', icon: 'list-checks', section: 'features', order: 25 }],
    // Reminders, editor chips and the `tasks` block need the feature without a trigger.
    background: true,
  },
);

export const propertiesLazyFeature = lazyFeature(
  { id: 'properties-view', name: 'Properties view' },
  () => import('./panes/properties').then((m) => m.propertiesFeature),
  {
    commands: [
      reveal('properties:open', 'file-properties', 'file-properties'),
      reveal('properties:open-vault', 'properties', 'all-properties'),
    ],
    panes: [
      { id: 'file-properties', title: 'File properties', icon: 'file-properties', side: 'right', order: 50 },
      { id: 'all-properties', title: 'All properties', icon: 'properties', side: 'right', order: 60 },
    ],
  },
);

export const footnotesLazyFeature = lazyFeature(
  { id: 'footnotes-view', name: 'Footnotes view' },
  () => import('./panes/footnotes').then((m) => m.footnotesFeature),
  {
    commands: [reveal('footnotes:open', 'text-quote', 'footnotes')],
    panes: [{ id: 'footnotes', title: 'Footnotes', icon: 'text-quote', side: 'right', order: 70 }],
  },
);

export const basesLazyFeature = lazyFeature(
  { id: 'bases', name: 'Databases', defaultOn: true },
  () => import('./bases').then((m) => m.basesLazyImpl),
  {
    commands: [
      { id: 'bases:new', icon: 'table-2' },
      { id: 'bases:insert', icon: 'table-2', available: hasEditor },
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

export const graphLazyFeature = lazyFeature(
  { id: 'graph', name: 'Graph view', defaultOn: true },
  () => import('./graph/feature').then((m) => m.graphFeature),
  {
    commands: [
      { id: 'graph:open', icon: 'waypoints', run: (app) => void app.workspace.openView('graph') },
      { id: 'graph:show-settings', icon: 'sliders-horizontal', run: (app) => app.workspace.revealPane('graph-settings') },
      { id: 'graph:open-local', icon: 'local-graph', available: hasFile },
      { id: 'graph:preset-apply' },
      { id: 'graph:preset-save' },
      { id: 'graph:preset-next' },
      { id: 'graph:preset-previous' },
    ],
    views: [
      { type: 'graph', icon: 'waypoints', title: () => 'Graph view' },
      {
        type: 'localgraph',
        icon: 'local-graph',
        title: (s, app) => {
          const c = typeof s.state?.center === 'string' ? s.state.center : null;
          return c ? `Local graph of ${app.titles?.get()?.displayTitle(c) ?? c.replace(/^.*\//, '').replace(/\.md$/i, '')}` : 'Local graph';
        },
      },
    ],
    panes: [
      { id: 'localgraph', title: 'Local graph', icon: 'local-graph', side: 'right', order: 40 },
      { id: 'graph-settings', title: 'Graph settings', icon: 'sliders-horizontal', side: 'right', order: 50 },
    ],
  },
);

export const canvasLazyFeature = lazyFeature(
  { id: 'canvas', name: 'Canvas', defaultOn: true },
  () => import('./canvas').then((m) => m.canvasFeature),
  {
    commands: [
      { id: 'canvas:new', icon: 'layout-dashboard' },
      // A canvas tab loads the feature, so before it loads no canvas is active.
      { id: 'canvas:convert-to-file', icon: 'file-plus', available: never },
      { id: 'canvas:zoom-to-fit', icon: 'maximize-2', available: never },
      { id: 'canvas:undo', icon: 'undo-2', available: never },
      { id: 'canvas:redo', icon: 'redo-2', available: never },
      { id: 'canvas:select-all', icon: 'box-select', available: never },
      { id: 'canvas:duplicate', icon: 'copy', available: never },
      { id: 'canvas:group', icon: 'group', available: never },
      { id: 'canvas:delete', icon: 'trash-2', available: never },
      { id: 'canvas:clear-selection', icon: 'x', available: never },
      { id: 'canvas:zoom-to-selection', icon: 'scan', available: never },
      { id: 'canvas:zoom-in', icon: 'zoom-in', available: never },
      { id: 'canvas:zoom-out', icon: 'zoom-out', available: never },
    ],
    views: [{ type: 'canvas', extensions: ['canvas'], icon: 'layout-dashboard' }],
  },
);

export const diagramsLazyFeature = lazyFeature(
  { id: 'diagrams', name: 'Diagrams', defaultOn: true },
  () => import('./diagrams').then((m) => m.diagramsFeature),
  {
    commands: [
      { id: 'diagrams:new', icon: 'workflow' },
      // A diagram tab loads the feature, so before it loads no diagram is active.
      ...DIAGRAM_COMMANDS.map((c) => ({ ...c, available: never })),
    ],
    views: [{ type: 'diagram', extensions: ['drawio', 'dio', 'drawio.xml', 'drawio.svg', 'drawio.png'], icon: 'workflow' }, { type: 'diagram-compare', icon: 'git-compare', title: () => 'Compare diagrams' }],
  },
);

const syncStub = lazyFeature(
  { id: 'sync', name: 'Sync', defaultOn: false },
  () => import('./sync').then((m) => m.syncFeature),
  {
    commands: [
      { id: 'sync:now', icon: 'refresh-cw' },
      { id: 'sync:setup', icon: 'refresh-cw' },
      { id: 'sync:activity', icon: 'activity', available: never },
      { id: 'sync:file-history', icon: 'history', available: never },
    ],
    tabs: [{ id: 'sync', icon: 'refresh-cw', section: 'features', order: 5 }],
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
  { id: 'daily-notes', name: 'Periodic notes', defaultOn: true },
  () => import('./workflow/daily').then((m) => m.dailyNotesFeature),
  {
    commands: periodCommands,
    panes: [{ id: 'calendar', title: 'Calendar', icon: 'calendar-days', side: 'right', order: 30 }],
    tabs: [{ id: 'daily-notes', icon: 'calendar', section: 'features', order: 10 }],
    background: (app) => !!app.settings.store.dailyNotes?.openOnStartup,
  },
);

export const templatesLazyFeature = lazyFeature(
  { id: 'templates', name: 'Templates', defaultOn: true },
  () => import('./workflow/templates').then((m) => m.templatesFeature),
  {
    commands: [
      { id: 'templates:insert', icon: 'layout-template' },
      { id: 'templates:insert-date', icon: 'calendar' },
      { id: 'templates:insert-time', icon: 'clock' },
    ],
    tabs: [{ id: 'templates', icon: 'layout-template', section: 'features', order: 20 }],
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
  { id: 'unique-note', name: 'Unique note creator', defaultOn: false },
  () => import('./workflow/unique').then((m) => m.uniqueNoteFeature),
  {
    commands: [{ id: 'unique-note:create', icon: 'file-plus' }],
    tabs: [{ id: 'unique-note', icon: 'file-plus', section: 'features', order: 30 }],
  },
);

export const composerLazyFeature = lazyFeature(
  { id: 'note-composer', name: 'Note composer', defaultOn: true },
  () => import('./workflow/composer').then((m) => m.noteComposerFeature),
  {
    commands: [
      { id: 'note-composer:merge', icon: 'files' },
      { id: 'note-composer:extract-selection', icon: 'scissors' },
      { id: 'note-composer:extract-heading', icon: 'scissors' },
    ],
    tabs: [{ id: 'note-composer', icon: 'files', section: 'features', order: 40 }],
  },
);

export const randomNoteLazyFeature = lazyFeature(
  { id: 'random-note', name: 'Random note', defaultOn: true },
  () => import('./workflow/random').then((m) => m.randomNoteFeature),
  {
    commands: [{ id: 'random-note:open', icon: 'dices' }],
  },
);

export const recoveryLazyFeature = lazyFeature(
  { id: 'file-recovery', name: 'File recovery', defaultOn: true },
  () => import('./workflow/recovery').then((m) => m.fileRecoveryFeature),
  {
    commands: [{ id: 'file-recovery:open', icon: 'history' }],
    tabs: [{ id: 'file-recovery', icon: 'history', section: 'features', order: 50 }],
    // Snapshots follow edits, so the feature has to watch the vault from the start.
    background: true,
  },
);

export const workspacesLazyFeature = lazyFeature(
  { id: 'workspaces', name: 'Workspaces', defaultOn: false },
  () => import('./workflow/workspaces').then((m) => m.workspacesFeature),
  {
    commands: [
      { id: 'workspaces:save', icon: 'save' },
      { id: 'workspaces:load', icon: 'layout-dashboard' },
      { id: 'workspaces:manage', icon: 'layout-list' },
    ],
  },
);

export const slidesLazyFeature = lazyFeature(
  { id: 'slides', name: 'Slides', defaultOn: true },
  () => import('./workflow/slides').then((m) => m.slidesFeature),
  { commands: [{ id: 'slides:start', icon: 'presentation' }] },
);

export const audioLazyFeature = lazyFeature(
  { id: 'audio-recorder', name: 'Audio recorder', defaultOn: false },
  () => import('./workflow/audio').then((m) => m.audioRecorderFeature),
  {
    commands: [
      // Nothing records before the feature loads.
      { id: 'audio-recorder:start', icon: 'mic', conditional: true },
      { id: 'audio-recorder:stop', icon: 'square', available: never },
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
  { id: 'web-viewer', name: 'Web viewer', defaultOn: false },
  () => import('./workflow/webviewer').then((m) => m.webViewerFeature),
  {
    commands: [{ id: 'web-viewer:open', icon: 'globe' }],
    views: [{ type: 'webview', icon: 'globe', title: (s) => (isHttpUrl(s.state?.url) ? hostOf(s.state.url) : 'Web viewer') }],
  },
);

export const importExportLazyFeature = lazyFeature(
  { id: 'import-export', name: 'Import and export', defaultOn: true },
  () => import('./workflow/importexport').then((m) => m.importExportFeature),
  {
    commands: [
      { id: 'import:markdown-folder', icon: 'folder-input' },
      { id: 'import:convert-links', icon: 'replace' },
      { id: 'import:convert-links-to-wikilinks', icon: 'replace', available: hasMarkdownFile },
      { id: 'import:convert-links-to-markdown', icon: 'replace', available: hasMarkdownFile },
      { id: 'import:convert-vault-links-to-wikilinks', icon: 'replace' },
      { id: 'import:convert-vault-links-to-markdown', icon: 'replace' },
      { id: 'export:vault-zip', icon: 'archive' },
      { id: 'export:note-html', icon: 'file-code', available: hasMarkdownFile },
      { id: 'export:note-html-toc', icon: 'file-code', available: hasMarkdownFile },
      { id: 'export:copy-rich-text', icon: 'clipboard-copy', available: hasMarkdownFile },
      { id: 'export:copy-html-source', icon: 'code', available: hasMarkdownFile },
    ],
  },
);

export const pluginsLazyFeature = lazyFeature(
  { id: 'plugins', name: 'Plugins', core: true },
  () => import('./customize/plugins').then((m) => m.pluginsFeature),
  {
    commands: [
      { id: 'plugins:reload', icon: 'refresh-cw' },
      { id: 'plugins:open-folder', icon: 'folder-open', available: canOpenFolder },
    ],
    tabs: [{ id: 'plugins', icon: 'puzzle', order: 33, section: 'options' }],
    // Enabled plugins start with the vault.
    background: true,
  },
);

export const obsidianImportLazyFeature = lazyFeature(
  { id: 'obsidian-import', name: 'Obsidian settings import', core: true },
  () => import('./customize/obsidianImport').then((m) => m.obsidianImportFeature),
  {
    commands: [{ id: 'obsidian-import:run', icon: 'import' }],
    tabs: [{ id: 'obsidian-import', icon: 'import', order: 34, section: 'options' }],
    // Offers the import shortly after the vault opens.
    background: true,
  },
);

export const readAloudLazyFeature = lazyFeature(
  { id: 'read-aloud', name: 'Read aloud' },
  () => import('./readAloud').then((m) => m.readAloudFeature),
  {
    commands: [
      { id: 'read-aloud:read-note', icon: 'audio-lines', conditional: true },
      { id: 'read-aloud:read-from-cursor', icon: 'audio-lines', conditional: true },
      { id: 'read-aloud:read-section', icon: 'heading', conditional: true },
      { id: 'read-aloud:read-selection', icon: 'text-select', conditional: true },
      { id: 'read-aloud:toggle', icon: 'play', conditional: true },
      { id: 'read-aloud:stop', icon: 'square', conditional: true },
      { id: 'read-aloud:next-sentence', icon: 'skip-forward', conditional: true },
      { id: 'read-aloud:previous-sentence', icon: 'skip-back', conditional: true },
      { id: 'read-aloud:faster', icon: 'fast-forward', conditional: true },
      { id: 'read-aloud:slower', icon: 'rewind', conditional: true },
      { id: 'read-aloud:go-to-note', icon: 'locate', conditional: true },
      { id: 'read-aloud:choose-voice', icon: 'mic-vocal' },
      { id: 'read-aloud:rate-voice', icon: 'star', conditional: true },
      { id: 'read-aloud:export-ratings', icon: 'file-down' },
      { id: 'read-aloud:measure-engines', icon: 'gauge', conditional: true },
      { id: 'read-aloud:toggle-developer-options', hidden: true },
      { id: 'read-aloud:read-from-here', icon: 'audio-lines', hidden: true },
      { id: 'read-aloud:read-section-here', icon: 'heading', hidden: true },
    ],
    tabs: [{ id: 'read-aloud', icon: 'audio-lines', section: 'features', order: 45 }],
    status: [{ id: 'read-aloud:status', order: 4 }],
    fileMenu: true,
    // The desktop app's native context menu needs the feature's listener before the first trigger.
    background: true,
  },
);

export { encryptionLazyFeature } from './encryption/manifest';
