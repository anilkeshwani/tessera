// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createRoot, createEffect } from 'solid-js';
import type { App } from '@/core/app';
import { CommandRegistry } from '@/core/commands';
import { Emitter } from '@/core/events';
import { DisplayTitles, installDisplayTitles } from '@/core/displayTitles';
import { replaceTitleHeading, editDisplayTitle } from '@/core/editDisplayTitle';
import { parseMarkdown } from '@/core/metadata/parse';
import type { MetadataEvents } from '@/core/metadata/types';
import { MemoryFS } from '@/core/fs/memory';
import { Vault } from '@/core/vault';
import { SettingsStore } from '@/core/settings';
import { sorter } from '@/features/core/explorerSort';
import { createNotesProvider } from '@/features/core/palette/notesProvider';
import { EditorState, EditorSelection } from '@codemirror/state';
import { CompletionContext, type CompletionResult } from '@codemirror/autocomplete';
import { linkSource } from '@/editor/complete/sources';
import { liveContext } from '@/editor/live/context';
import { DocRegistry } from '@/editor/doc/registry';
import { setOpenDocs } from '@/editor/doc/openDocs';

const cleanups: (() => void)[] = [];
afterEach(() => { for (const off of cleanups.splice(0)) off(); vi.useRealTimers(); });

async function fixture(source: 'filename' | 'property' | 'heading' | 'property-heading' = 'property', files: Record<string, string> = {
  'A.md': '---\ntitle: Zebra\naliases: [Other]\n---\n# **Heading** `code` and [link](https://example.invalid)\n',
  'B.md': '# Alpha\n',
  'C.md': '---\ntitle: "  "\n---\n## Not H1\n',
}) {
  const fs = new MemoryFS();
  const vault = new Vault(fs);
  await vault.load();
  for (const [path, text] of Object.entries(files)) await vault.create(path, text);
  const caches = new Map(Object.entries(files).map(([p, text]) => [p, parseMarkdown(text)]));
  const events = new Emitter<MetadataEvents>();
  const settings = new SettingsStore(fs);
  settings.set('files', 'displayTitleSource', source);
  const app = {
    vault, fs, settings, commands: new CommandRegistry({ os: 'mac' }),
    metadata: { on: events.on.bind(events), ready: Promise.resolve(), getCache: (p: string) => caches.get(p), aliases: () => [], resolve: () => undefined, unresolvedLinks: new Map(), generateLink: (p: string, _s: string, _h: string, alias?: string) => `[[${p.replace(/\.md$/, '')}${alias ? '|' + alias : ''}]]` },
    workspace: { recentFiles: () => [], activeFile: () => null, openFile: vi.fn(), leavesForFile: () => [], registerFileMenu: () => () => {} },
    platform: { isApple: true }, ui: { prompt: vi.fn(), notice: vi.fn() },
  } as unknown as App;
  const docs = new DocRegistry(app);
  setOpenDocs(app, docs);
  cleanups.push(() => { setOpenDocs(app, null); docs.dispose(); vault.dispose(); });
  vi.useFakeTimers();
  const titles = new DisplayTitles(app);
  let active: DisplayTitles | undefined = titles;
  app.titles = { get: () => active, set: (value) => { active = value; } };
  cleanups.push(() => titles.dispose(), () => { void settings.flush(); });
  await vi.runAllTimersAsync();
  const change = async (path: string, text: string) => {
    const cache = parseMarkdown(text); caches.set(path, cache); events.emit('changed', path, cache);
    await vi.runAllTimersAsync();
  };
  return { app, titles, events, change, docs };
}

describe('display title resolver', () => {
  it.each([
    ['filename', 'A', 'B'], ['property', 'Zebra', 'B'],
    ['heading', 'Heading code and link', 'Alpha'], ['property-heading', 'Zebra', 'Alpha'],
  ] as const)('resolves %s with file name fallbacks', async (source, a, b) => {
    const { titles } = await fixture(source);
    expect(titles.displayTitle('A.md')).toBe(a);
    expect(titles.displayTitle('B.md')).toBe(b);
    expect(titles.displayTitle('C.md')).toBe('C');
    expect(titles.displayTitle('missing.md')).toBe('missing');
  });

  it('uses the configured property and ignores objects, arrays and aliases', async () => {
    const { app, titles, change } = await fixture('property');
    await change('A.md', '---\ntitle: [Bad]\naliases: Nice\n---\n# Heading');
    expect(titles.displayTitle('A.md')).toBe('A');
    titles.dispose();
    app.settings.set('files', 'displayTitleProperty', 'caption');
    const custom = new DisplayTitles(app); cleanups.push(() => custom.dispose());
    await change('A.md', '---\ncaption: " Custom "\ntitle: Ignored\n---');
    expect(custom.displayTitle('A.md')).toBe('Custom');
  });

  it('strips inline Markdown while keeping literal code, escapes and link labels', async () => {
    const { titles } = await fixture();
    expect(titles.stripMarkdown('**Bold** _italic_ ~~gone~~ `a_b` [a **link**](https://example.invalid/a_(b))')).toBe('Bold italic gone a_b a link');
    expect(titles.stripMarkdown('[[Target|Label]] &amp; <em>text</em> \\*literal\\*')).toBe('Label & text *literal*');
    expect(titles.stripMarkdown('`[[literal]]` [[Target|Label]]')).toBe('[[literal]] Label');
  });

  it('invalidates changed and deleted titles without file reads or unchanged-title notifications', async () => {
    const { app, titles, change, events } = await fixture();
    const read = vi.spyOn(app.fs, 'readText');
    const changed = vi.fn(); cleanups.push(titles.onChange(changed));
    const observed: string[] = [];
    createRoot((dispose) => { cleanups.push(dispose); createEffect(() => observed.push(titles.displayTitle('A.md'))); });
    await change('A.md', '---\ntitle: Updated\n---\n# Different');
    expect(observed).toEqual(['Zebra', 'Updated']);
    const folded = titles.peek('A.md')!.prepared;
    await change('A.md', '---\ntitle: Updated\n---\n# Another body');
    expect(changed).toHaveBeenCalledTimes(1);
    expect(titles.peek('A.md')!.prepared).toBe(folded);
    events.emit('deleted', 'A.md'); await vi.runAllTimersAsync();
    expect(titles.displayTitle('A.md')).toBe('A');
    expect(read).not.toHaveBeenCalled();
    titles.dispose();
    await change('A.md', '---\ntitle: After disposal\n---');
    expect(titles.peek('A.md')).toBeUndefined();
  });

  it('sorts note names by title while keeping folders first and time sorts unchanged', async () => {
    const { app, titles } = await fixture('property-heading');
    await app.vault.createFolder('ZZ folder');
    const entries = [...app.vault.all()];
    const title = (p: string) => titles.displayTitle(p);
    expect(entries.slice().sort(sorter('name-asc', title)).map((e) => e.path)).toEqual(['ZZ folder', 'B.md', 'C.md', 'A.md']);
    expect(entries.slice().sort(sorter('name-desc', title)).map((e) => e.path)).toEqual(['ZZ folder', 'A.md', 'C.md', 'B.md']);
    expect(entries.slice().sort(sorter('mtime-desc', title))).toEqual(entries.slice().sort(sorter('mtime-desc')));
    expect(entries.slice().sort(sorter('manual', title))).toEqual(entries.slice().sort(sorter('manual')));
  });

  it('fills restored metadata after readiness and releases the resolver when disabled', async () => {
    const { app, titles } = await fixture();
    titles.dispose();
    let ready!: () => void;
    Object.defineProperty(app.metadata, 'ready', { value: new Promise<void>((resolve) => { ready = resolve; }) });
    const off = installDisplayTitles(app, app.titles!.set); cleanups.push(off);
    expect(app.titles!.get()!.displayTitle('A.md')).toBe('A');
    ready(); await vi.runAllTimersAsync();
    expect(app.titles!.get()!.displayTitle('A.md')).toBe('Zebra');
    app.settings.set('files', 'displayTitleSource', 'filename');
    expect(app.titles!.get()).toBeUndefined();
    await vi.runAllTimersAsync();
  });
});

describe('title matching and editing', () => {
  it('matches title and file name and invalidates narrowed results after a visible title changes', async () => {
    const { app, change } = await fixture('property-heading');
    const provider = createNotesProvider(app); cleanups.push(() => provider.dispose?.());
    const matches = (q: string) => provider.query(q).sections.flatMap((s) => s.items).filter((i) => i.kind === 'file').map((i) => i.entry.path);
    expect(matches('Zebra')).toEqual(['A.md']);
    expect(matches('B')).toContain('B.md');
    expect(matches('Oak')).toEqual([]);
    await change('A.md', '---\ntitle: Oak tree\n---');
    expect(matches('Oak tree')).toEqual(['A.md']);
  });

  it('autocomplete matches both names and inserts titles only when enabled', async () => {
    const { app, change } = await fixture();
    const source = linkSource(app);
    const complete = (query: string) => {
      const doc = '[[' + query;
      const state = EditorState.create({ doc, selection: EditorSelection.cursor(doc.length), extensions: [liveContext.of({ app, path: () => 'B.md', resolve: () => null, properties: () => 'visible', showInlineTitle: () => false })] });
      return { state, result: source(new CompletionContext(state, doc.length, false)) as CompletionResult };
    };
    expect(complete('Zeb').result.options[0].label).toBe('Zebra');
    const { state, result } = complete('A');
    const option = result.options.find((o) => o.label === 'Zebra')!;
    const dispatch = vi.fn();
    const apply = option.apply as Function;
    apply({ state, dispatch }, option, 2, state.doc.length);
    expect(dispatch.mock.calls[0][0].changes.insert).toBe('[[A]]');
    app.settings.set('files', 'insertTitleAsLinkText', true);
    apply({ state, dispatch }, option, 2, state.doc.length);
    expect(dispatch.mock.calls[1][0].changes.insert).toBe('[[A|Zebra]]');
    await change('A.md', '---\ntitle: "Reef [survey]"\n---');
    apply({ state, dispatch }, option, 2, state.doc.length);
    expect(dispatch.mock.calls[2][0].changes.insert).toBe('[Reef \\[survey\\]](A.md)');
  });

  it('edits the property surgically without renaming the file', async () => {
    const { app } = await fixture('property', { 'A.md': '---\n# Keep\ntitle: "Before" # comment\ntags: [one, two]\n---\n# Heading\nBody\n' });
    vi.mocked(app.ui.prompt).mockResolvedValue('After');
    await editDisplayTitle(app, 'A.md');
    expect(await app.vault.read('A.md')).toBe('---\n# Keep\ntitle: "After" # comment\ntags: [one, two]\n---\n# Heading\nBody\n');
  });

  it.each(['property', 'heading'] as const)('preserves a concurrent body edit while loading a closed note for a %s title edit', async (source) => {
    const before = '---\r\ntitle: Before\r\n---\r\n# Before\r\n\r\nOriginal body.\r\n';
    const remote = before.replace('Original body.', 'Newer body from sync.');
    const { app, docs } = await fixture(source, { 'A.md': before });
    const read = app.vault.read.bind(app.vault);
    vi.spyOn(app.vault, 'read').mockImplementationOnce(async (path) => {
      const snapshot = await read(path);
      await app.fs.writeText(path, remote);
      return snapshot;
    });
    const acquire = vi.spyOn(docs, 'acquire');
    vi.mocked(app.ui.prompt).mockResolvedValue('After');
    expect(docs.get('A.md')).toBeUndefined();
    await editDisplayTitle(app, 'A.md');
    const target = source === 'property' ? 'title: Before' : '# Before';
    expect(await read('A.md')).toBe(remote.replace(target, target.replace('Before', 'After')));
    expect(app.vault.markdownFiles().map((file) => file.path)).toEqual(['A.md']);
    expect(app.ui.notice).not.toHaveBeenCalled();
    await vi.runAllTimersAsync();
    expect(acquire).toHaveBeenCalledTimes(1);
    expect(acquire.mock.results[0].value.disposed).toBe(true);
    expect(docs.get('A.md')).toBeUndefined();
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each(['property', 'heading'] as const)('saves a conflict copy when a closed note receives an overlapping %s title edit', async (source) => {
    const before = '---\ntitle: Before\n---\n# Before\n\nOriginal body.\n';
    const target = source === 'property' ? 'title: Before' : '# Before';
    const remote = before.replace(target, target.replace('Before', 'Remote')).replace('Original body.', 'Newer body from sync.');
    const { app, docs } = await fixture(source, { 'A.md': before });
    const read = app.vault.read.bind(app.vault);
    vi.spyOn(app.vault, 'read').mockImplementationOnce(async (path) => {
      const snapshot = await read(path);
      await app.fs.writeText(path, remote);
      return snapshot;
    });
    vi.mocked(app.ui.prompt).mockResolvedValue('After');
    await editDisplayTitle(app, 'A.md');
    const copies = app.vault.markdownFiles().filter((file) => file.path !== 'A.md');
    expect(copies).toHaveLength(1);
    expect(copies[0].path).toMatch(/^A \(conflict .+\)\.md$/);
    expect(await read(copies[0].path)).toBe(remote);
    expect(await read('A.md')).toBe(before.replace(target, target.replace('Before', 'After')));
    expect(app.ui.notice).toHaveBeenCalledWith(expect.stringContaining('changes overlap'), expect.anything());
    await vi.runAllTimersAsync();
    expect(docs.get('A.md')).toBeUndefined();
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each(['read', 'heading'] as const)('releases a closed note without writing when its %s fails', async (failure) => {
    const { app, docs } = await fixture('heading', { 'A.md': '# Before\n\nBody\n' });
    const acquire = vi.spyOn(docs, 'acquire');
    const modify = vi.spyOn(app.vault, 'modify');
    if (failure === 'read') vi.spyOn(app.vault, 'read').mockRejectedValueOnce(new Error('Read failed'));
    else await app.fs.writeText('A.md', 'Heading removed\n');
    vi.mocked(app.ui.prompt).mockResolvedValue('After');
    await editDisplayTitle(app, 'A.md');
    expect(modify).not.toHaveBeenCalled();
    expect(app.ui.notice).toHaveBeenCalledWith(`Could not edit title: ${failure === 'read' ? 'Read failed' : 'The first H1 no longer exists'}`, { kind: 'error' });
    await vi.runAllTimersAsync();
    expect(acquire).toHaveBeenCalledTimes(1);
    expect(acquire.mock.results[0].value.disposed).toBe(true);
    expect(docs.get('A.md')).toBeUndefined();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('keeps an existing shared model and its unsaved body edits', async () => {
    const { app, docs } = await fixture('heading', { 'A.md': '# Before\n\nBody\n' });
    const model = docs.acquire('A.md');
    await model.loaded;
    model.replace(model.doc.length, model.doc.length, 'Unsaved text\n');
    vi.mocked(app.ui.prompt).mockResolvedValue('After');
    try {
      await editDisplayTitle(app, 'A.md');
      await vi.runAllTimersAsync();
      expect(await app.vault.read('A.md')).toBe('# After\n\nBody\nUnsaved text\n');
      expect(docs.get('A.md')).toBe(model);
      expect(model.disposed).toBe(false);
      expect(model.dirty).toBe(false);
    } finally {
      docs.release(model);
    }
  });

  it('edits the first ATX or setext H1 with line endings and surrounding text intact', () => {
    expect(replaceTitleHeading('---\nx: 1\n---\n# **Old** ##\n\nBody\n# Second', 'New')).toBe('---\nx: 1\n---\n# New ##\n\nBody\n# Second');
    expect(replaceTitleHeading('Before\r\n\r\nTitle\r\n=====\r\n\r\nBody', 'New')).toBe('Before\r\n\r\nNew\r\n=====\r\n\r\nBody');
    expect(() => replaceTitleHeading('## Only H2', 'New')).toThrow();
  });

  it('keeps edited heading titles literal even when they resemble lists or entities', async () => {
    const { titles } = await fixture('heading');
    for (const title of ['1. Salt &amp; light', '- Reef survey', '~~~ Coast']) {
      const next = replaceTitleHeading('Old\n===\n\nBody', title);
      const headings = parseMarkdown(next).headings;
      expect(headings).toHaveLength(1);
      expect(titles.stripMarkdown(headings[0].heading)).toBe(title);
    }
  });
});
