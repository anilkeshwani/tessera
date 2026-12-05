import { afterEach, describe, expect, it, vi } from 'vitest';
import type { App } from '@/core/app';
import { createFileManager } from '@/core/fileManager';
import { MemoryFS } from '@/core/fs/memory';
import { createMetadataCache } from '@/core/metadata';
import { SettingsStore } from '@/core/settings';
import { Vault } from '@/core/vault';
import { attachmentName, cleanAttachmentName, namedAttachmentPath } from '@/features/attachments/save';
import { scanAttachments } from '@/features/attachments/scanner';
import { localTarget, matchesIgnore, sourceReferences } from '@/features/attachments/references';
import { keepAttachments, restoreAttachments, trashAttachments } from '@/features/attachments/actions';

const cleanup: (() => void | Promise<void>)[] = [];
afterEach(async () => { for (const fn of cleanup.splice(0)) await fn(); });

async function setup(initial: Record<string, string> = {}) {
  const fs = new MemoryFS('Attachment tests', initial);
  const vault = new Vault(fs);
  await vault.load();
  const settings = new SettingsStore(fs);
  const metadata = createMetadataCache(vault, settings);
  await metadata.start();
  const ui = { confirm: vi.fn(async () => true), notice: vi.fn(), modal: vi.fn() } as unknown as App['ui'];
  const workspace = { leaves: () => [] } as unknown as App['workspace'];
  const app = { fs, vault, metadata, settings, ui, workspace } as unknown as App;
  app.files = createFileManager(app);
  cleanup.push(() => { metadata.dispose(); vault.dispose(); return settings.flush(); });
  return app;
}

const unused = async (app: App) => (await scanAttachments(app)).unused.map((f) => f.path).sort();

describe('attachment references', () => {
  it.each(['file.asLink(file.name)', 'file.asLink(if(title, title, file.name))'])('ignores a database row linking to itself: %s', async (formula) => {
    const app = await setup({ 'Note.md': '# Note', 'Gallery.base': `formulas:\n  link: ${formula}\n`, 'unused.png': '' });
    expect(await unused(app)).toEqual(['unused.png']);
  });

  it('evaluates formulas only for global filters and the union of view filters', async () => {
    const app = await setup({
      'Gallery.base': `filters: file.ext == "md"\nformulas:\n  cover: 'image("assets/" + file.basename + ".png")'\nviews:\n  - name: One\n    filters: file.basename == "One"\n  - name: Two\n    filters: file.basename == "Two"\n`,
      'One.md': '', 'Two.md': '', 'Outside.md': '',
      'assets/One.png': '', 'assets/Two.png': '', 'assets/Outside.png': '',
    });
    expect(await unused(app)).toEqual(['assets/Outside.png']);
  });

  it('does not treat a filter selecting an attachment as a reference to that row', async () => {
    const app = await setup({ 'Gallery.base': 'filters: file.path == "photo.png"\nformulas:\n  link: file.asLink()\n', 'photo.png': '' });
    expect(await unused(app)).toEqual(['photo.png']);
  });

  it('protects cross-row links even when another row links to itself', async () => {
    const app = await setup({
      'Note.md': '', 'photo.png': '',
      'Gallery.base': 'formulas:\n  link: \'link(if(file.ext == "md", "photo.png", file.path))\'\n',
    });
    expect(await unused(app)).toEqual([]);
  });

  it.each(['Gallery.base', 'Note.md'])('ignores formula literals from rows excluded by filters in %s', async (path) => {
    const base = 'filters: false\nformulas:\n  cover: \'image("photo.png")\'\n  wiki: \'"[[photo.png]]"\'\n';
    const app = await setup({ [path]: path.endsWith('.md') ? `\`\`\`base\n${base}\`\`\`` : base, 'photo.png': '' });
    expect(await unused(app)).toEqual(['photo.png']);
  });

  it('protects formulas evaluated in the context of a note embedding a base', async () => {
    const app = await setup({
      'Note.md': '---\nart: Tide\n---\n![[Gallery.base]]', 'Other.md': '',
      'Gallery.base': 'filters: file.ext == "md"\nformulas:\n  cover: \'image("assets/" + this.basename + ".png")\'\n',
      'assets/Note.png': '', 'unused.png': '',
    });
    expect(await unused(app)).toEqual(['unused.png']);
  });

  it('blocks cleanup when a database filter cannot be evaluated', async () => {
    const app = await setup({ 'Gallery.base': 'filters: file.nonexistent()\nformulas:\n  link: file.asLink()\n', 'unused.png': '' });
    const result = await scanAttachments(app);
    expect(result.errors).toHaveLength(1);
    expect(result.unused).toEqual([]);
  });

  it('does not infer a broken-link target from duplicate basenames', async () => {
    const app = await setup({ 'Note.md': '[photo](/photo.png)', 'a/photo.png': '', 'b/photo.png': '' });
    const result = await scanAttachments(app);
    expect(result.possible).toEqual([]);
    expect(result.unused).toHaveLength(2);
  });

  it('separates unique basenames mentioned by broken links and protects deletion rechecks', async () => {
    const app = await setup({
      'Notes/One.md': '[photo](/photo.png) [[./document.pdf]]',
      'assets/photo.png': '', 'assets/document.pdf': '', 'unused.png': '',
    });
    const result = await scanAttachments(app);
    expect(result.unused.map((e) => e.path)).toEqual(['unused.png']);
    expect(result.possible.map((p) => [p.entry.path, p.sources])).toEqual([
      ['assets/photo.png', ['Notes/One.md']], ['assets/document.pdf', ['Notes/One.md']],
    ]);
    const deleted = await trashAttachments(app, [app.vault.get('assets/photo.png')!]);
    expect(deleted.skipped).toEqual(['assets/photo.png']);
  });

  it('scans malformed note frontmatter as text with a non-blocking warning', async () => {
    const app = await setup({
      'Template.md': '---\ntitle: {{title}}\nbroken: [\ncover: assets/My photo.png\nlinks: ["[[assets/wiki.png]]", assets/list.png]\n---\n',
      'assets/My photo.png': '', 'assets/wiki.png': '', 'assets/list.png': '', 'unused.png': '',
    });
    const result = await scanAttachments(app);
    expect(result.errors).toEqual([]);
    expect(result.warnings).toEqual(['Template.md: Invalid note frontmatter. Checked its text for attachment references.']);
    expect(result.unused.map((e) => e.path)).toEqual(['unused.png']);
  });

  it('protects canvas group backgrounds without file nodes', async () => {
    const app = await setup({
      'Board.canvas': JSON.stringify({ nodes: [{ type: 'group', background: 'background.png' }, { type: 'group' }], edges: [] }),
      'background.png': '', 'unused.png': '',
    });
    const result = await scanAttachments(app);
    expect(result.errors).toEqual([]);
    expect(result.references.get('background.png')).toEqual(new Set(['Board.canvas']));
    expect(result.unused.map((entry) => entry.path)).not.toContain('background.png');
  });

  it.each([
    ['wikilink', '[[photo.png]]'], ['embed', '![[photo.png]]'],
    ['Markdown', '[photo](photo.png)'], ['Markdown embed', '![photo](photo.png)'],
    ['frontmatter cover', '---\ncover: photo.png\n---'],
    ['frontmatter banner', '---\nbanner: "[[photo.png]]"\n---'],
    ['frontmatter list', '---\nphotos: [photo.png, another.png]\n---'],
    ['nested frontmatter', '---\nassets:\n  first: photo.png\n---'],
    ['inline code', '`![[photo.png]]`'], ['code fence', '```md\n![[photo.png]]\n```'],
    ['reference link in code', '```\n[x]: photo.png\n```'],
    ['base block', '```base\nformulas:\n  poster: \'image("photo.png")\'\n```'],
  ])('protects a %s reference', async (_kind, text) => {
    const app = await setup({ 'note.md': text, 'photo.png': 'image', 'unused.pdf': 'pdf' });
    expect(await unused(app)).toEqual(['unused.pdf']);
  });

  it('matches app resolution with duplicate names, paths, casing and encoded URLs', async () => {
    const app = await setup({
      'a/note.md': '![[photo.png]] [angle](<../assets/My image.png>) [[ASSETS/Other.PNG]]',
      'a/photo.png': '', 'b/photo.png': '', 'assets/My image.png': '', 'assets/Other.png': '',
      'note.md': '---\ncover: assets/My%20image.png\n---\n![encoded](assets/My%20image.png)',
    });
    expect(await unused(app)).toEqual(['b/photo.png']);
    expect(app.metadata.resolve('photo.png', 'a/note.md')).toBe('a/photo.png');
  });

  it('protects canvas file nodes and database strings', async () => {
    const app = await setup({
      'board.canvas': JSON.stringify({ nodes: [{ type: 'file', file: 'images/canvas.png' }], edges: [] }),
      'table.base': 'formulas:\n  art: \'image("images/base.png")\'\n',
      'data.database': '{"cover":"images/database.png"}',
      'images/canvas.png': '', 'images/base.png': '', 'images/database.png': '', 'unused.png': '',
    });
    const result = await scanAttachments(app);
    expect(result.errors).toEqual([]);
    for (const name of ['canvas', 'base', 'database']) expect(result.references.has(`images/${name}.png`)).toBe(true);
    expect(result.unused.map((e) => e.path)).toContain('unused.png');
  });

  it('protects paths computed by database and embedded base formulas', async () => {
    const app = await setup({
      'Tide.md': '---\nart: Harbor\n---\n```base\nformulas:\n  cover: \'image("images/" + note.art + ".png")\'\n```',
      'Gallery.base': 'formulas:\n  cover: \'image("images/" + file.basename + ".png")\'\n',
      'images/Tide.png': '', 'images/Harbor.png': '', 'images/unused.png': '',
    });
    const result = await scanAttachments(app);
    expect(result.errors).toEqual([]);
    expect(result.references.get('images/Tide.png')).toContain('Gallery.base');
    expect(result.references.get('images/Harbor.png')).toContain('Tide.md');
    expect(result.unused.map((e) => e.path)).not.toContain('images/Tide.png');
  });

  it('protects CSS references in snippets and nested themes, including disabled CSS', async () => {
    const app = await setup({
      '.tessera/snippets/background.css': '.x { background: url("../../assets/hero%20image.png") }',
      '.tessera/themes/quiet/theme.css': '@font-face { src: url(../../../assets/font.woff2) }',
      '.tessera/snippets/escaped.css': '.x { background: url("../../assets/hex\\20 space.png") }',
      'assets/hero image.png': '', 'assets/font.woff2': '', 'assets/hex space.png': '', 'unused.png': '',
    });
    expect(await unused(app)).toEqual(['unused.png']);
  });

  it.each(['image(', 'formula.cover'])('fails closed when a database formula cannot be evaluated: %s', async (formula) => {
    const app = await setup({ 'Gallery.base': `formulas:\n  cover: '${formula}'\n`, 'unused.png': '' });
    const result = await scanAttachments(app);
    expect(result.errors).toHaveLength(1);
    expect(result.unused).toEqual([]);
  });

  it('excludes templates, hidden files, excluded paths and keep patterns', async () => {
    const app = await setup({ 'Templates/logo.png': '', 'private/a.png': '', '.tessera/asset.png': '', 'assets/keep.png': '', 'other/keep.jpg': '', 'unused.jpg': '' });
    app.settings.set('templates', 'folder', 'Templates');
    app.settings.set('files', 'excluded', ['private']);
    app.settings.set('files', 'attachmentIgnore', ['assets/**', '**/keep.?pg']);
    expect(await unused(app)).toEqual(['unused.jpg']);
  });

  it('reports missing embeds with offsets, excluding examples inside code', async () => {
    const text = '![[missing.png]]\n`![[inline.png]]`\n```md\n![[fenced.png]]\n```\n[ordinary](missing-link.png)\n![remote](https://example.invalid/image.png)';
    const app = await setup({ 'note.md': text });
    const result = await scanAttachments(app);
    expect(result.missing.map((m) => m.target)).toEqual(['missing.png']);
    expect(text.slice(result.missing[0].from, result.missing[0].to)).toBe('![[missing.png]]');
  });

  it('does not count external URLs or a different file with a similar name', async () => {
    const app = await setup({ 'note.md': '![x](https://example.invalid/photo.png) [[photo.png.bak]]', 'photo.png': '', 'photo.png.bak': '' });
    expect(await unused(app)).toEqual(['photo.png']);
  });

  it('fails closed if a canvas is malformed or a source cannot be read', async () => {
    const app = await setup({ 'broken.canvas': '{', 'unused.png': '' });
    const result = await scanAttachments(app);
    expect(result.errors.length).toBe(1);
    expect(result.unused).toEqual([]);
    await app.vault.modify('broken.canvas', '{"nodes":[]}');
    vi.spyOn(app.vault, 'read').mockRejectedValue(new Error('unreadable'));
    expect((await scanAttachments(app)).unused).toEqual([]);
  });

  it('cancels without returning a partial cleanup list', async () => {
    const app = await setup({ 'a.md': '', 'b.md': '', 'unused.png': '' });
    const controller = new AbortController();
    await expect(scanAttachments(app, { signal: controller.signal, progress: () => controller.abort() })).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('extracts balanced Markdown targets and normalizes local targets', () => {
    expect(sourceReferences('`![x](assets/a(b(c)).png)`', 'markdown').paths).toContain('assets/a(b(c)).png');
    expect(localTarget('assets/my%20file.png#section')).toBe('assets/my file.png');
    expect(localTarget('data:image/png;base64,AA')).toBeNull();
    expect(matchesIgnore('keep.png', '**/keep.png')).toBe(true);
    expect(matchesIgnore('a/b/keep.png', '*.png')).toBe(false);
  });
});

describe('attachment naming and locations', () => {
  it('expands date, note, original and counter variables, stripping invalid characters', () => {
    expect(attachmentName('{{notename}} {{date:YYYYMMDD-HHmmss}} {{original}} {{n}}', 'photo.png', 'notes/Tide.md', 2, new Date(2026, 11, 4, 10, 20, 30))).toBe('Tide 20261204-102030 photo 2');
    expect(cleanAttachmentName('../A:B?*|<x>\u0000')).toBe('ABx');
    expect(cleanAttachmentName('..')).toBe('Attachment');
  });

  it('uses all five locations and expands per-note folder patterns', async () => {
    const app = await setup({ 'notes/Tide.md': '' });
    for (const [location, folder, expected] of [
      ['root', '', 'photo.png'], ['folder', 'media', 'media/photo.png'], ['current', '', 'notes/photo.png'],
      ['subfolder', '', 'notes/attachments/photo.png'], ['subfolder', 'images/{{notename}}', 'notes/images/Tide/photo.png'],
      ['note', '', 'attachments/Tide/photo.png'], ['note', 'media/{{notename}}', 'media/Tide/photo.png'],
    ] as const) {
      app.settings.set('files', 'attachmentLocation', location);
      app.settings.set('files', 'attachmentFolder', folder);
      expect(app.files.attachmentPath('photo.png', 'notes/Tide.md')).toBe(expected);
    }
  });

  it('renames pasted images, makes collisions unique and preserves dropped names by default', async () => {
    const app = await setup({ 'Tide.md': '', 'Tide 1.png': '' });
    app.settings.set('files', 'attachmentNamePattern', '{{notename}} {{n}}');
    const paths = await Promise.all(Array.from({ length: 8 }, () => app.files.saveAttachment('image.png', new Uint8Array([1]), 'Tide.md', 'paste')));
    expect(new Set(paths.map((p) => p.path)).size).toBe(8);
    expect(paths[0].path).toBe('Tide 2.png');
    expect((await app.files.saveAttachment('report.pdf', new Uint8Array([1]), 'Tide.md', 'drop')).path).toBe('report.pdf');
    expect((await app.files.saveAttachment('Original.PNG', new Uint8Array([1]), 'Tide.md', 'drop')).path).toBe('Original.PNG');
    app.settings.set('files', 'renameDroppedAttachments', true);
    expect((await app.files.saveAttachment('report.pdf', new Uint8Array([1]), 'Tide.md', 'drop')).path).toBe('Tide 1.pdf');
    expect((await app.files.saveAttachment('recording.webm', new Uint8Array([1]), 'Tide.md', 'recording')).path).toBe('recording.webm');
  });

  it('handles case-insensitive collisions and rejects hidden destinations', async () => {
    const app = await setup({ 'TIDE.png': '' });
    app.settings.set('files', 'attachmentNamePattern', '{{notename}}');
    expect(namedAttachmentPath(app.vault, app.settings.store.files, 'image.png', 'Tide.md', 'paste')).toBe('Tide 2.png');
    app.settings.set('files', 'attachmentLocation', 'folder');
    app.settings.set('files', 'attachmentFolder', '.tessera');
    await expect(app.files.saveAttachment('image.png', new Uint8Array(), 'Tide.md')).rejects.toThrow('visible');
  });

  it('honors an explicit explorer destination while applying the drop name pattern', async () => {
    const app = await setup();
    app.settings.set('files', 'attachmentLocation', 'note');
    app.settings.set('files', 'renameDroppedAttachments', true);
    app.settings.set('files', 'attachmentNamePattern', '{{notename}} {{n}}');
    expect((await app.files.saveAttachment('original.png', new Uint8Array(), 'Tide.md', 'drop', 'Chosen folder')).path).toBe('Chosen folder/Tide 1.png');
  });

  it('reuses the existing capitalization of an attachment folder', async () => {
    const app = await setup({ 'attachments/Tide/previous.png': '' });
    app.settings.set('files', 'attachmentLocation', 'note');
    expect((await app.files.saveAttachment('image.png', new Uint8Array(), 'tide.md', 'drop')).path).toBe('attachments/Tide/image.png');
    expect(app.vault.get('attachments/tide')).toBeUndefined();
    app.settings.set('files', 'attachmentFolder', 'ATTACHMENTS/Harbor');
    expect((await app.files.saveAttachment('image.png', new Uint8Array(), 'Harbor.md', 'drop')).path).toBe('attachments/Harbor/image.png');
    expect(app.vault.get('ATTACHMENTS')).toBeUndefined();
  });
});

describe('attachment cleanup', () => {
  it('protects a canvas group background added during deletion confirmation', async () => {
    const app = await setup({ 'Board.canvas': '{"nodes":[]}', 'background.png': 'image' });
    const scanned = (await scanAttachments(app)).unused.filter((entry) => entry.path === 'background.png');
    vi.mocked(app.ui.confirm).mockImplementation(async () => {
      await app.vault.modify('Board.canvas', JSON.stringify({ nodes: [{ type: 'group', background: 'background.png' }] }));
      return true;
    });
    const result = await trashAttachments(app, scanned);
    expect(result.completed).toEqual([]);
    expect(result.skipped).toEqual(['background.png']);
    expect(await app.vault.read('background.png')).toBe('image');
  });

  it('uses vault recovery even when permanent deletion is configured, then restores', async () => {
    const app = await setup({ 'photo.png': 'binary' });
    app.settings.set('files', 'trash', 'permanent');
    const remove = vi.spyOn(app.fs, 'remove');
    const result = await trashAttachments(app, [app.vault.get('photo.png')!]);
    expect(result.completed).toEqual(['photo.png']);
    expect(remove).not.toHaveBeenCalled();
    expect(result.receipts).toHaveLength(1);
    expect(await restoreAttachments(app, result.receipts)).toEqual([]);
    expect(await app.vault.read('photo.png')).toBe('binary');
    expect(app.ui.confirm).toHaveBeenCalledOnce();
    expect(vi.mocked(app.ui.confirm).mock.calls[0][0].message).toContain('1 attachment (');
  });

  it('re-checks references after confirmation and skips newly referenced files', async () => {
    const app = await setup({ 'note.md': '', 'photo.png': '' });
    vi.mocked(app.ui.confirm).mockImplementation(async () => { await app.vault.modify('note.md', '![[photo.png]]'); return true; });
    const result = await trashAttachments(app, [app.vault.get('photo.png')!]);
    expect(result.completed).toEqual([]);
    expect(result.skipped).toEqual(['photo.png']);
    expect(app.vault.exists('photo.png')).toBe(true);
  });

  it('re-checks between deletes when a note gains a reference', async () => {
    const app = await setup({ 'note.md': '', 'a.png': '', 'b.png': '' });
    const original = app.vault.delete.bind(app.vault);
    vi.spyOn(app.vault, 'delete').mockImplementation(async (path, mode) => {
      const receipt = await original(path, mode);
      await app.vault.modify('note.md', '![[b.png]]');
      return receipt;
    });
    const result = await trashAttachments(app, [app.vault.get('a.png')!, app.vault.get('b.png')!]);
    expect(result.completed).toEqual(['a.png']);
    expect(result.skipped).toEqual(['b.png']);
  });

  it('refuses restore over a replacement file and persists kept paths', async () => {
    const app = await setup({ 'photo.png': 'original' });
    const result = await trashAttachments(app, [app.vault.get('photo.png')!]);
    await app.vault.create('photo.png', 'replacement');
    expect(await restoreAttachments(app, result.receipts)).toEqual(result.receipts);
    expect(await app.vault.read('photo.png')).toBe('replacement');
    await keepAttachments(app, ['photo.png']);
    const stored = JSON.parse(await app.fs.readText('.tessera/settings.json'));
    expect(stored.files.attachmentIgnore).toEqual(['photo.png']);
    expect(await unused(app)).toEqual([]);
  });

  it('skips files changed after the scan and protects a newly added CSS reference', async () => {
    const app = await setup({ 'photo.png': 'original' });
    const scanned = (await scanAttachments(app)).unused;
    vi.mocked(app.ui.confirm).mockImplementation(async () => {
      await app.vault.modify('photo.png', 'a replacement image');
      await app.fs.writeText('.tessera/snippets/new.css', '.hero { background: url(../../photo.png) }');
      return true;
    });
    const result = await trashAttachments(app, scanned);
    expect(result.completed).toEqual([]);
    expect(result.skipped).toEqual(['photo.png']);
    expect(await app.vault.read('photo.png')).toBe('a replacement image');
  });
});
