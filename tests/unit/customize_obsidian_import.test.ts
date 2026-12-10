import { describe, expect, it } from 'vitest';
import { HOTKEY_COMMAND_MAP, countBookmarks, mapObsidianConfig, mergeBookmarks, parseObsidianHotkey, type ImportContext } from '@/features/customize/obsidianImport/map';

let n = 0;
const ctx = (over: Partial<ImportContext> = {}): ImportContext => ({
  themes: ['Minimal'],
  snippets: ['wide', 'tags'],
  hasCommand: () => true,
  newId: () => `id${++n}`,
  ...over,
});

// Synthetic fixtures written for these tests, shaped like the recalled (unconfirmed) key names.
const APP = {
  newFileLocation: 'folder', newFileFolderPath: '/Inbox/', attachmentFolderPath: 'Assets/files',
  newLinkFormat: 'relative', useMarkdownLinks: true, alwaysUpdateLinks: false, trashOption: 'local',
  showUnsupportedFiles: true, strictLineBreaks: true, vimMode: true, useTab: false, tabSize: 2,
  readableLineLength: false, showInlineTitle: false, livePreview: false, propertiesInDocument: 'hidden',
  userIgnoreFilters: ['Archive/', '/^tmp.*/', 'Drafts (old)'], spellcheck: false, showLineNumber: true,
};

describe('Obsidian import: app.json', () => {
  const r = mapObsidianConfig({ app: APP }, ctx());
  it('maps file and link options', () => {
    expect(r.patch.files).toMatchObject({
      newFileLocation: 'folder', newFileFolder: 'Inbox', attachmentLocation: 'folder', attachmentFolder: 'Assets/files',
      newLinkFormat: 'relative', useWikilinks: false, alwaysUpdateLinks: false, trash: 'vault', showAllExtensions: true,
    });
  });
  it('maps editor and appearance options', () => {
    expect(r.patch.editor).toMatchObject({ strictLineBreaks: true, indentWithTabs: false, tabSize: 2, spellcheck: false, lineNumbers: true, defaultMode: 'source', properties: 'hidden' });
    expect(r.patch.appearance).toMatchObject({ readableLineLength: false, showInlineTitle: false });
  });
  it('reports Vim key bindings as skipped', () => {
    expect(r.patch.editor).not.toHaveProperty('vimMode');
    expect(r.skipped).toContainEqual({ item: 'app.json: Vim key bindings', reason: 'Tessera has no Vim mode' });
  });
  it('keeps plain exclude entries and reports pattern filters as skipped', () => {
    expect(r.patch.files.excluded).toEqual(['Archive']);
    expect(r.skipped.map((s) => s.item)).toEqual(expect.arrayContaining(['app.json: excluded file "/^tmp.*/"', 'app.json: excluded file "Drafts (old)"']));
  });

  it.each([
    ['', 'root', undefined], ['/', 'root', undefined], ['./', 'current', undefined],
    ['./media', 'subfolder', 'media'], ['Files', 'folder', 'Files'],
  ])('attachment path %j', (path, location, folder) => {
    const out = mapObsidianConfig({ app: { attachmentFolderPath: path } }, ctx());
    expect(out.patch.files.attachmentLocation).toBe(location);
    expect(out.patch.files.attachmentFolder).toBe(folder);
  });

  it('chooses the default mode from preview and live preview flags', () => {
    expect(mapObsidianConfig({ app: { defaultViewMode: 'preview', livePreview: true } }, ctx()).patch.editor.defaultMode).toBe('reading');
    expect(mapObsidianConfig({ app: { livePreview: true } }, ctx()).patch.editor.defaultMode).toBe('live');
    expect(mapObsidianConfig({ app: {} }, ctx()).patch.editor.defaultMode).toBeUndefined();
  });

  it('inverts the markdown links flag into the wikilinks setting', () => {
    expect(mapObsidianConfig({ app: { useMarkdownLinks: false } }, ctx()).patch.files.useWikilinks).toBe(true);
  });
});

describe('Obsidian import: defensive parsing', () => {
  it('produces nothing for missing files and treats every key as optional', () => {
    const r = mapObsidianConfig({}, ctx());
    expect(r.imported).toEqual([]);
    expect(r.skipped).toEqual([]);
    expect(r.patch).toEqual({ files: {}, editor: {}, appearance: {}, dailyNotes: {}, templates: {} });
  });

  it('skips wrong types and unknown values instead of throwing', () => {
    const r = mapObsidianConfig(
      { app: { newFileLocation: 'moon', tabSize: 'wide', vimMode: 'yes', trashOption: 'shredder', propertiesInDocument: 5, newLinkFormat: null }, appearance: { baseFontSize: '16', accentColor: 'purple' }, dailyNotes: [], templates: 'x', hotkeys: 3, bookmarks: { items: 'no' } },
      ctx(),
    );
    expect(r.imported).toEqual([]);
    expect(r.skipped.length).toBeGreaterThanOrEqual(8);
    expect(r.patch.files).toEqual({});
  });

  it('ignores non-object roots', () => {
    const r = mapObsidianConfig({ app: [], appearance: 'x', dailyNotes: null as unknown as undefined }, ctx());
    expect(r.skipped.map((s) => s.item)).toEqual(['app.json', 'appearance.json', 'daily-notes.json']);
  });

  it('clamps tab size and font size to the ranges Tessera supports', () => {
    const r = mapObsidianConfig({ app: { tabSize: 99 }, appearance: { baseFontSize: 40 } }, ctx());
    expect(r.patch.editor.tabSize).toBeUndefined();
    expect(r.patch.appearance.fontSize).toBe(24);
    expect(mapObsidianConfig({ appearance: { baseFontSize: 8 } }, ctx()).patch.appearance.fontSize).toBe(12);
  });
});

describe('Obsidian import: appearance.json', () => {
  const APPEARANCE = { theme: 'obsidian', cssTheme: 'Minimal', enabledCssSnippets: ['wide', 'ghost'], accentColor: '#d0463c', baseFontSize: 18, textFontFamily: ' Georgia ', interfaceFontFamily: '' };
  it('maps an explicit stock Obsidian theme to Vanilla and leaves an absent theme alone', () => {
    expect(mapObsidianConfig({ appearance: { cssTheme: '' } }, ctx()).patch.appearance?.themeName).toBe('');
    expect(mapObsidianConfig({ appearance: { theme: 'moonstone' } }, ctx()).patch.appearance?.themeName).toBeUndefined();
  });
  const r = mapObsidianConfig({ appearance: APPEARANCE }, ctx());

  it('maps scheme, accent, size, fonts and the read-only theme', () => {
    expect(r.patch.appearance).toMatchObject({ theme: 'dark', accent: '#d0463c', fontSize: 18, textFont: 'Georgia', themeName: 'obsidian:Minimal' });
    expect(r.patch.appearance.interfaceFont).toBeUndefined();
  });
  it('enables snippets that exist and reports the others', () => {
    expect(r.patch.appearance.snippets).toEqual(['obsidian:wide']);
    expect(r.skipped).toContainEqual({ item: 'appearance.json: snippet "ghost"', reason: 'file not found in .obsidian/snippets' });
  });
  it('skips a theme that is not installed', () => {
    const out = mapObsidianConfig({ appearance: { cssTheme: 'Absent' } }, ctx());
    expect(out.patch.appearance.themeName).toBeUndefined();
    expect(out.skipped[0].item).toContain('Absent');
  });
  it.each([['moonstone', 'light'], ['system', 'system'], ['obsidian', 'dark']])('color scheme %s', (v, want) => {
    expect(mapObsidianConfig({ appearance: { theme: v } }, ctx()).patch.appearance.theme).toBe(want);
  });
});

describe('Obsidian import: daily notes and templates', () => {
  it('maps daily note format, folder, template and startup', () => {
    const r = mapObsidianConfig({ dailyNotes: { format: 'YYYY/MM/DD', folder: '/Journal/', template: 'Templates/Daily', autorun: true } }, ctx());
    expect(r.patch.dailyNotes).toEqual({ format: 'YYYY/MM/DD', folder: 'Journal', template: 'Templates/Daily', openOnStartup: true });
  });
  it('maps template folder and formats', () => {
    const r = mapObsidianConfig({ templates: { folder: 'Templates', dateFormat: 'DD.MM.YYYY', timeFormat: 'HH:mm:ss' } }, ctx());
    expect(r.patch.templates).toEqual({ folder: 'Templates', dateFormat: 'DD.MM.YYYY', timeFormat: 'HH:mm:ss' });
  });
});

describe('Obsidian import: hotkeys', () => {
  const HOTKEYS = {
    'editor:toggle-bold': [{ modifiers: ['Mod'], key: 'B' }, { modifiers: ['Ctrl', 'Alt'], key: 'b' }],
    'switcher:open': [{ modifiers: ['Mod', 'Shift'], key: 'O' }],
    'plugin:some-community-thing': [{ modifiers: ['Mod'], key: 'J' }],
    'app:go-back': [{ modifiers: ['Hyper'], key: 'Left' }],
    'graph:open': [],
  };
  it('maps known commands through the table and reports the rest', () => {
    const r = mapObsidianConfig({ hotkeys: HOTKEYS }, ctx());
    expect(r.hotkeys).toEqual({ 'editor:toggle-bold': ['Mod+B', 'Ctrl+Alt+B'], 'switcher:open': ['Mod+Shift+O'] });
    expect(r.skipped).toEqual(expect.arrayContaining([
      { item: 'hotkey for plugin:some-community-thing', reason: 'no equivalent Tessera command' },
      { item: 'hotkey for app:go-back', reason: 'unrecognized key format' },
    ]));
    expect(r.imported).toContain('2 hotkeys');
  });
  it('skips a mapped command that Tessera does not have', () => {
    const r = mapObsidianConfig({ hotkeys: HOTKEYS }, ctx({ hasCommand: (id) => id !== 'switcher:open' }));
    expect(Object.keys(r.hotkeys)).toEqual(['editor:toggle-bold']);
    expect(r.skipped.some((s) => s.reason.includes('switcher:open is not available'))).toBe(true);
  });
  it('parses modifier spellings and rejects bad shapes', () => {
    expect(parseObsidianHotkey({ modifiers: ['Control', 'Shift'], key: 'k' })).toEqual({ modifiers: ['Ctrl', 'Shift'], key: 'k' });
    expect(parseObsidianHotkey({ modifiers: ['Cmd'], key: 'k' })?.modifiers).toEqual(['Meta']);
    expect(parseObsidianHotkey({ modifiers: [], key: '' })).toBeNull();
    expect(parseObsidianHotkey('Mod+K')).toBeNull();
  });
  it('maps only to distinct Tessera ids that follow the namespaced format', () => {
    for (const to of Object.values(HOTKEY_COMMAND_MAP)) expect(to).toMatch(/^[a-z-]+:[a-z-]+$/);
  });
});

describe('Obsidian import: bookmarks', () => {
  const BOOKMARKS = {
    items: [
      { type: 'file', path: 'Note.md', title: 'Pinned', ctime: 1700000000000 },
      { type: 'file', path: 'Note.md', subpath: '#Intro' },
      { type: 'folder', path: 'Projects' },
      { type: 'search', query: 'tag:#work' },
      { type: 'url', url: 'https://example.com' },
      { type: 'group', title: 'Reading', items: [{ type: 'file', path: 'Book.md' }, { type: 'hologram' }] },
      { type: 'file' },
      'junk',
    ],
  };
  const r = mapObsidianConfig({ bookmarks: BOOKMARKS }, ctx());

  it('keeps supported kinds with their fields, nests groups and assigns ids', () => {
    expect(r.bookmarks).toHaveLength(6);
    expect(r.bookmarks[0]).toMatchObject({ type: 'file', path: 'Note.md', title: 'Pinned', ctime: 1700000000000 });
    expect(r.bookmarks[1].subpath).toBe('#Intro');
    expect(r.bookmarks[5].items).toHaveLength(1);
    const ids = new Set<string>();
    const walk = (items: typeof r.bookmarks) => items.forEach((i) => (ids.add(i.id), walk(i.items ?? [])));
    walk(r.bookmarks);
    expect(ids.size).toBe(countBookmarks(r.bookmarks) + 1);
    expect(r.imported).toContain('6 bookmarks');
  });
  it('reports unsupported items', () => {
    expect(r.skipped.length).toBeGreaterThanOrEqual(3);
  });
  it('merges without duplicating items that exist', () => {
    const existing = [{ id: 'a', type: 'file', path: 'Note.md', title: 'Pinned' }, { id: 'g', type: 'group', title: 'Reading', items: [{ id: 'x', type: 'file', path: 'Book.md' }] }];
    const incoming = [
      { id: 'b', type: 'file', path: 'Note.md' },
      { id: 'c', type: 'file', path: 'Other.md' },
      { id: 'h', type: 'group', title: 'Reading', items: [{ id: 'y', type: 'file', path: 'Book.md' }, { id: 'z', type: 'file', path: 'Extra.md' }] },
    ] as typeof existing;
    const merged = mergeBookmarks(existing as never[], incoming as never[]) as typeof existing;
    expect(merged.map((m) => m.id)).toEqual(['a', 'g', 'c']);
    expect((merged[1].items ?? []).map((m: { id: string }) => m.id)).toEqual(['x', 'z']);
    expect(existing).toHaveLength(2);
  });
});
