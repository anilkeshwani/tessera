import { afterEach, describe, expect, it, vi } from 'vitest';
import type { App } from '@/core/app';
import { createFileManager } from '@/core/fileManager';
import { MemoryFS } from '@/core/fs/memory';
import { parseFrontmatter } from '@/core/frontmatter';
import { SettingsStore, type DefaultTemplateRule, type Settings } from '@/core/settings';
import { Vault } from '@/core/vault';
import { templatesLazyFeature } from '@/features/lazyFeatures';
import { parseBase, serializeBase } from '@/features/bases/engine';
import { editTessera, tesseraOptions } from '@/features/bases/viewOptions';
import { prepareNewNote } from '@/features/workflow/templates/applyTemplate';
import { matchDefaultTemplate, renameTemplateRules } from '@/features/workflow/templates/defaultRules';
import { createNoteAt } from '@/features/workflow/shared/vaultUtils';
import { openWithPolicy, type NavHost } from '@/ui/workspace/navigationPolicy';

const rule = (folder: string, template: string, enabled = true): DefaultTemplateRule => ({ id: `${folder}:${template}`, folder, template, enabled });
const config = (rules: DefaultTemplateRule[] = [], defaultTemplate = ''): Settings['templates'] => ({ folder: 'Templates', dateFormat: 'YYYY-MM-DD', timeFormat: 'HH:mm', rules, defaultTemplate });
const ctx = { title: 'A: "quoted" note', now: new Date(2026, 11, 4, 10, 15), dateFormat: 'YYYY-MM-DD', timeFormat: 'HH:mm' };
const cleanup: (() => void | Promise<void>)[] = [];
afterEach(async () => { for (const fn of cleanup.splice(0).reverse()) await fn(); });

async function setup(initial: Record<string, string> = {}) {
  const fs = new MemoryFS('Invented template vault', {
    'Templates/Folder.md': '# {{title}}\nFolder body {{cursor}}here\n',
    'Templates/Default.md': 'Vault body\n',
    'Templates/Row.md': '---\nstatus: draft\nowner: Ada\n---\nRow body\n',
    ...initial,
  });
  const vault = new Vault(fs);
  await vault.load();
  const settings = new SettingsStore(fs);
  settings.set('templates', config([rule('Projects', 'Templates/Folder.md')], 'Templates/Default.md'));
  const app = {
    fs, vault, settings, metadata: {},
    ui: { notice: vi.fn() },
    commands: { register: () => () => {} },
    workspace: { registerSettingsTab: () => () => {} },
  } as unknown as App;
  app.files = createFileManager(app);
  cleanup.push(() => vault.dispose(), () => settings.flush());
  return app;
}

describe('default template matching', () => {
  it('chooses the most specific folder regardless of order', () => {
    const c = config([rule('Projects', 'wide'), rule('Projects/Research', 'narrow')], 'fallback');
    expect(matchDefaultTemplate(c, 'Projects/Research/Deep/Note.md')?.template).toBe('narrow');
    expect(matchDefaultTemplate(c, 'Projects/Note.md')?.template).toBe('wide');
    expect(matchDefaultTemplate(c, 'Projects-other/Note.md')?.template).toBe('fallback');
    expect(matchDefaultTemplate(c, 'Projects.md')?.template).toBe('fallback');
  });

  it('uses order for equal folders, ignoring disabled and incomplete rules', () => {
    const c = config([rule('A', 'off', false), rule('A', ''), rule('A', 'first'), rule('A', 'second')]);
    expect(matchDefaultTemplate(c, 'A/N.md')?.template).toBe('first');
    c.rules!.reverse();
    expect(matchDefaultTemplate(c, 'A/N.md')?.template).toBe('second');
    expect(matchDefaultTemplate(c, 'B/N.md')).toBeNull();
  });

  it('gives the database override precedence and accepts an empty override', () => {
    const c = config([rule('A', 'folder')], 'fallback');
    expect(matchDefaultTemplate(c, 'A/N.md', 'Templates/Row.md')?.template).toBe('Templates/Row.md');
    expect(matchDefaultTemplate(c, 'A/N.md', '')?.template).toBe('folder');
    expect(matchDefaultTemplate(c, 'N.md')?.template).toBe('fallback');
  });

  it('normalizes paths and compares folder casing like vault lookup', () => {
    expect(matchDefaultTemplate(config([rule('/Projects/Research/', 'Templates/Folder.md')]), 'projects\\Research/./N.md')?.template).toBe('Templates/Folder.md');
    expect(matchDefaultTemplate(config([rule('', 'root')]), 'Anywhere/N.md')?.template).toBe('root');
  });

  it('tolerates malformed saved rules', () => {
    expect(matchDefaultTemplate({ ...config(), rules: null } as unknown as Settings['templates'], 'N.md')).toBeNull();
    expect(matchDefaultTemplate({ ...config(), rules: [null, { folder: 3 }] } as unknown as Settings['templates'], 'N.md')).toBeNull();
  });
});

describe('template expansion and creator properties', () => {
  it('expands unquoted YAML variables and keeps template comments intact', () => {
    const text = '---\n# Written with {{title}}\ntitle: {{title}}\ndate: {{date}}\ntags: [{{date:YYYY}}]\n---\nBody';
    const result = prepareNewNote(text, ctx);
    expect(parseFrontmatter(result.content)).toEqual({ title: ctx.title, date: '2026-12-04', tags: ['2026'] });
    expect(result.content).toContain('# Written with {{title}}');
    expect(result.content).not.toContain('TESSERA_TEMPLATE_');
  });
  it('preserves comments and quoting while expanding YAML strings safely', () => {
    const text = '---\n# Keep this comment\ntitle: "{{title}}"\nstatus: \'draft\' # workflow\nowner: Ada\n---\n# {{title}}\n{{date}} {{time}} {{date:YYYY}}\n';
    const result = prepareNewNote(text, ctx, { status: 'ready', effort: 0 });
    expect(parseFrontmatter(result.content)).toEqual({ title: ctx.title, status: 'ready', owner: 'Ada', effort: 0 });
    expect(result.content).toContain('# Keep this comment');
    expect(result.content).toContain("status: 'ready' # workflow");
    expect(result.content).toContain('2026-12-04 10:15 2026');
  });

  it('merges nested keys and lets creator arrays, false, null and empty strings win', () => {
    const text = '---\nauthor:\n  name: Ada\n  role: editor\ntags: [template]\nflag: true\nempty: old\nnullable: value\n---\nBody';
    const result = prepareNewNote(text, ctx, { author: { name: 'Grace' }, tags: ['row'], flag: false, empty: '', nullable: null });
    expect(parseFrontmatter(result.content)).toEqual({ author: { name: 'Grace', role: 'editor' }, tags: ['row'], flag: false, empty: '', nullable: null });
    expect(result.content.endsWith('Body')).toBe(true);
  });

  it('places the cursor after the merged frontmatter and removes all body markers', () => {
    const result = prepareNewNote('---\na: 1\n---\nHello {{ Cursor }}world {{cursor}}', ctx, { longProperty: 'value' });
    expect(result.cursor).toBe(result.content.indexOf('world'));
    expect(result.content).not.toMatch(/\{\{\s*cursor/i);
  });

  it('keeps supplied content literal and refuses to overwrite invalid frontmatter', () => {
    expect(prepareNewNote('Template', ctx, {}, '{{title}} {{cursor}}')).toEqual({ content: '{{title}} {{cursor}}' });
    expect(() => prepareNewNote('---\nx: [\n---\nBody', ctx, { status: 'ready' })).toThrow();
  });

  it('preserves CRLF, comments and a comment-only frontmatter block', () => {
    const text = '---\r\n# Keep {{title}} as a comment\r\n---\r\nBody {{cursor}}here';
    const result = prepareNewNote(text, ctx);
    expect(result.content).toBe(text.replace('{{cursor}}', ''));
    expect(result.cursor).toBe(result.content.indexOf('here'));
  });
});

describe('shared creation point', () => {
  it('applies folder, fallback and view templates once and merges row properties', async () => {
    const app = await setup();
    const folder = await app.files.createNote({ folder: 'Projects/Sub', name: 'Plan' });
    expect(await app.vault.read(folder.path)).toBe('# Plan\nFolder body here\n');
    expect(folder.initialCursor).toBe('# Plan\nFolder body '.length);
    const other = await app.files.createNote({ name: 'Outside' });
    expect(await app.vault.read(other.path)).toBe('Vault body\n');
    const row = await app.files.createNote({ folder: 'Projects', template: 'Templates/Row.md', properties: { status: 'ready', tags: ['row'] } });
    expect(parseFrontmatter(await app.vault.read(row.path))).toEqual({ status: 'ready', owner: 'Ada', tags: ['row'] });
    expect(await app.vault.read(row.path)).toContain('Row body');
    expect(app.ui.notice).not.toHaveBeenCalled();
  });

  it('skips defaults for supplied content, raw workflow creation and disabled templates', async () => {
    const app = await setup();
    for (const content of ['', 'Imported {{title}} {{cursor}}', '---\nstatus: done\n---\nExtracted']) {
      const entry = await app.files.createNote({ folder: 'Projects', content, template: 'Templates/Row.md' });
      expect(await app.vault.read(entry.path)).toBe(content);
    }
    const period = await createNoteAt(app, 'Projects/2026-12-04.md', '');
    expect(await app.vault.read(period.path)).toBe('');
    app.settings.set('features', 'templates', false);
    const off = await app.files.createNote({ folder: 'Projects' });
    expect(await app.vault.read(off.path)).toBe('');
  });

  it('creates empty notes for no match and shows one quiet notice for a missing winning template', async () => {
    const app = await setup();
    app.settings.set('templates', 'defaultTemplate', '');
    const none = await app.files.createNote({ name: 'Outside' });
    expect(await app.vault.read(none.path)).toBe('');
    app.settings.set('templates', 'defaultTemplate', 'Templates/Default.md');
    app.settings.set('templates', 'rules', [rule('Projects', 'Templates/Missing.md')]);
    const missing = await app.files.createNote({ folder: 'Projects' });
    expect(await app.vault.read(missing.path)).toBe('');
    expect(app.ui.notice).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('Folder rule "Projects"'));
    const row = await app.files.createNote({ template: 'Templates/Missing.md', properties: { status: 'ready' } });
    expect(parseFrontmatter(await app.vault.read(row.path))).toEqual({ status: 'ready' });
  });

  it('serializes concurrent creates so titles and content use distinct paths', async () => {
    const app = await setup();
    const notes = await Promise.all(Array.from({ length: 4 }, () => app.files.createNote({ folder: 'Projects' })));
    expect(new Set(notes.map((e) => e.path)).size).toBe(4);
    for (const entry of notes) expect(await app.vault.read(entry.path)).toContain(`# ${entry.stem}\n`);
  });

  it('allows the next creation after a template merge fails', async () => {
    const app = await setup({ 'Templates/Invalid.md': '---\nx: [\n---\nBody' });
    await expect(app.files.createNote({ template: 'Templates/Invalid.md', properties: { status: 'ready' } })).rejects.toThrow();
    expect(app.vault.exists('Untitled.md')).toBe(false);
    const next = await app.files.createNote({ name: 'Retry' });
    expect(await app.vault.read(next.path)).toBe('Vault body\n');
  });

  it('never lists or reads the vault to match a rule on a 10,000-note vault', async () => {
    const app = await setup(Object.fromEntries(Array.from({ length: 10_000 }, (_, i) => [`Notes/N${i}.md`, 'Invented note'])));
    for (const method of ['all', 'files', 'folders', 'markdownFiles'] as const) vi.spyOn(app.vault, method).mockImplementation(() => { throw new Error('Unexpected vault scan'); });
    const read = vi.spyOn(app.vault, 'read');
    await app.files.createNote({ folder: 'Projects' });
    expect(read.mock.calls).toEqual([['Templates/Folder.md']]);
  });

  it('consumes the initial cursor once when opening a note', async () => {
    const app = await setup();
    const entry = await app.files.createNote({ folder: 'Projects' });
    const host = { app, activeLeaf: () => null, leaves: () => [], targetLeaf: vi.fn(() => ({})), focusLeaf: vi.fn(), noteRecent: vi.fn() } as unknown as NavHost;
    const cursor = entry.initialCursor;
    openWithPolicy(host, entry.path, 'markdown');
    expect(host.targetLeaf).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({ state: { cursor } }));
    openWithPolicy(host, entry.path, 'markdown');
    expect(host.targetLeaf).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({ state: undefined }));
  });
});

describe('rename tracking', () => {
  it('updates disabled rules, folder descendants, the default and template folder', async () => {
    const app = await setup();
    app.settings.set('templates', 'rules', [rule('Projects/Sub', 'Templates/Folder.md', false), rule('Projects-other', 'Templates/Row.md')]);
    renameTemplateRules(app.settings, 'Projects', 'Work');
    renameTemplateRules(app.settings, 'Templates', 'Snippets');
    expect(app.settings.store.templates).toMatchObject({ folder: 'Snippets', defaultTemplate: 'Snippets/Default.md', rules: [rule('Work/Sub', 'Snippets/Folder.md', false), rule('Projects-other', 'Snippets/Row.md')].map(({ id: _id, ...r }) => r) });
  });

  it('listens before the templates settings or commands have loaded and cleans up', async () => {
    const app = await setup({ 'Projects/Old.md': 'Keep this body' });
    const stop = templatesLazyFeature.setup(app) as () => void;
    cleanup.push(stop);
    await app.vault.rename('Templates/Folder.md', 'Templates/Renamed.md');
    await app.vault.rename('Projects', 'Work');
    const entry = await app.files.createNote({ folder: 'Work' });
    expect(await app.vault.read(entry.path)).toContain('Folder body');
    expect(app.settings.store.templates.rules![0]).toMatchObject({ folder: 'Work', template: 'Templates/Renamed.md' });
    expect(await app.vault.read('Work/Old.md')).toBe('Keep this body');
    stop();
    await app.vault.rename('Work', 'Stopped');
    await Promise.resolve();
    expect(app.settings.store.templates.rules![0].folder).toBe('Work');
  });

  it('leaves existing note content unchanged when moving into a matching folder', async () => {
    const app = await setup({ 'Outside.md': '' });
    await app.vault.rename('Outside.md', 'Projects/Moved.md');
    expect(await app.vault.read('Projects/Moved.md')).toBe('');
  });
});

it('round-trips a view template under tessera without changing other view options', () => {
  const source = '# Synthetic base\nviews:\n  - type: table\n    name: Tasks\n    tessera:\n      future: 7\n';
  const def = parseBase(source);
  editTessera(def.views[0], (t) => { t.template = 'Templates/Row.md'; });
  const saved = serializeBase(def, source);
  expect(saved).toContain('# Synthetic base');
  expect(tesseraOptions(parseBase(saved).views[0])).toEqual({ template: 'Templates/Row.md', future: 7 });
});

describe('template path guard', () => {
  it('reads only indexed Markdown notes inside the templates folder', async () => {
    const { isTemplateNote } = await import('@/features/workflow/templates/createNote');
    const known = new Set(['Templates/Daily.md', '.tessera/app.json', 'Templates/.hidden/x.md', 'Other/Note.md', 'Templates/data.json']);
    const vault = { get: (p: string) => (known.has(p) ? ({ path: p } as never) : undefined) };
    expect(isTemplateNote(vault, 'Templates', 'Templates/Daily.md')).toBe(true);
    expect(isTemplateNote(vault, 'Templates', 'Other/Note.md')).toBe(false);
    expect(isTemplateNote(vault, 'Templates', '.tessera/app.json')).toBe(false);
    expect(isTemplateNote(vault, 'Templates', 'Templates/.hidden/x.md')).toBe(false);
    expect(isTemplateNote(vault, 'Templates', 'Templates/data.json')).toBe(false);
    expect(isTemplateNote(vault, 'Templates', 'Templates/../Other/Note.md')).toBe(false);
    expect(isTemplateNote(vault, 'Templates', 'Templates/Missing.md')).toBe(false);
    expect(isTemplateNote(vault, '', 'Other/Note.md')).toBe(true);
    expect(isTemplateNote(vault, '', '.tessera/app.json')).toBe(false);
  });
});
