import { afterEach, describe, expect, it, vi } from 'vitest';
import type { App } from '@/core/app';
import { createFileManager } from '@/core/fileManager';
import { MemoryFS } from '@/core/fs/memory';
import { createMetadataCache, metadataIdle } from '@/core/metadata';
import type { MetadataCache } from '@/core/metadata/types';
import { SettingsStore } from '@/core/settings';
import { Vault } from '@/core/vault';

const open: MetadataCache[] = [];
afterEach(() => {
  for (const m of open.splice(0)) m.dispose();
});

async function setup(initial: Record<string, string>, confirm = true) {
  const fs = new MemoryFS('fm', initial);
  const vault = new Vault(fs);
  await vault.load();
  const settings = new SettingsStore(fs);
  const metadata = createMetadataCache(vault, settings);
  open.push(metadata);
  await metadata.start();
  const ui = { confirm: vi.fn(async () => confirm) } as unknown as App['ui'];
  const files = createFileManager({ vault, metadata, settings, ui });
  return { fs, vault, settings, metadata, files, ui };
}

describe('file manager: rename', () => {
  it('rewrites only link spans, keeping alias, subpath, embed marker and style', async () => {
    const { vault, files } = await setup({
      'Old name.md': '# H\ntext ^b1',
      'src.md': [
        'A [[Old name]] B [[Old name#H|alias]] ![[old name#^b1]]',
        '| t |', '| - |', '| [[Old name\\|cell]] |',
        '[md](Old%20name.md#H) [angle](<Old name.md>) [[Old name.md]]',
        '`[[Old name]]` [[Unrelated]]',
      ].join('\n'),
    });
    const n = await files.rename('Old name.md', 'New (2).md');
    expect(n).toBe(1);
    expect(await vault.read('src.md')).toBe([
      'A [[New (2)]] B [[New (2)#H|alias]] ![[New (2)#^b1]]',
      '| t |', '| - |', '| [[New (2)\\|cell]] |',
      '[md](New%20%282%29.md#H) [angle](<New (2).md>) [[New (2).md]]',
      '`[[Old name]]` [[Unrelated]]',
    ].join('\n'));
  });

  it('keeps bare names when the file only moves folders, and uses a path when the name becomes ambiguous', async () => {
    const { vault, files } = await setup({ 'T.md': '', 'other/U.md': '', 'src.md': '[[T]] [[U]]' });
    expect(await files.rename('T.md', 'sub/T.md')).toBe(0);
    expect(await vault.read('src.md')).toBe('[[T]] [[U]]');
    await vault.create('x/U2.md', '');
    expect(await files.rename('x/U2.md', 'x/U.md')).toBe(0);
    expect(await files.rename('other/U.md', 'other/V.md')).toBe(1);
    expect(await vault.read('src.md')).toBe('[[T]] [[V]]');
  });

  it('rewrites vault paths and relative paths in their own style', async () => {
    const { vault, files } = await setup({
      'a/T.md': '', 'b/T.md': '',
      'c/src.md': '[[a/T]] [x](../a/T.md) [[./../a/T]]',
    });
    await files.rename('a/T.md', 'd/e/T.md');
    expect(await vault.read('c/src.md')).toBe('[[d/e/T]] [x](../d/e/T.md) [[../d/e/T]]');
  });

  it('updates frontmatter links', async () => {
    const { vault, files } = await setup({ 'T.md': '', 'src.md': '---\nup: "[[T]]"\nlist:\n  - "[[T|x]]"\n---\nbody [[T]]' });
    await files.rename('T.md', 'Renamed.md');
    expect(await vault.read('src.md')).toBe('---\nup: "[[Renamed]]"\nlist:\n  - "[[Renamed|x]]"\n---\nbody [[Renamed]]');
  });

  it('handles folder renames and relative links inside moved notes', async () => {
    const { vault, files, metadata } = await setup({
      'proj/a.md': '[[b]] [b](b.md) [r](../root.md) [[proj/b]]',
      'proj/b.md': '[[a]]',
      'root.md': '[[proj/a]] [[a]] [x](proj/b.md)',
    });
    const n = await files.rename('proj', 'archive/proj');
    // Folder paths still match as a suffix, so only the relative link that broke is rewritten.
    expect(n).toBe(1);
    expect(await vault.read('archive/proj/a.md')).toBe('[[b]] [b](b.md) [r](../../root.md) [[proj/b]]');
    expect(await vault.read('archive/proj/b.md')).toBe('[[a]]');
    expect(await vault.read('root.md')).toBe('[[proj/a]] [[a]] [x](proj/b.md)');
    await metadataIdle(metadata);
    expect(metadata.backlinks('archive/proj/b.md').map((b) => b.source).sort()).toEqual(['archive/proj/a.md', 'root.md']);
    expect(metadata.unresolvedLinks.size).toBe(0);
  });

  it('only renames when automatic link updates are off', async () => {
    const { vault, files, settings } = await setup({ 'T.md': '', 'src.md': '[[T]]' });
    settings.set('files', 'alwaysUpdateLinks', false);
    expect(await files.rename('T.md', 'U.md')).toBe(0);
    expect(await vault.read('src.md')).toBe('[[T]]');
  });

  it.each([
    ['Area/Source.md', './Projects/', 1],
    ['Area/Projects/Source.md', '../Projects/', 0],
    ['Area/Elsewhere/Sub/Source.md', '../../Projects/', 1],
  ] as const)('keeps relative folder links pointing to the same folder after a move to %s', async (destination, target, changed) => {
    const source = '[[../Projects/]] ![[../Projects/#Overview|Work]] [Work](../Projects/)';
    const { vault, files, metadata } = await setup({
      'Area/Sub/Source.md': source, 'Area/Projects/Plan.md': '', 'Projects/Plan.md': '',
    });
    expect(await files.rename('Area/Sub/Source.md', destination)).toBe(changed);
    expect(await vault.read(destination)).toBe(`[[${target}]] ![[${target}#Overview|Work]] [Work](${target})`);
    await metadataIdle(metadata);
    const cache = metadata.getCache(destination)!;
    for (const ref of [...cache.links, ...cache.embeds]) {
      expect(metadata.resolve(ref.path, destination)).toBe('Area/Projects');
    }
  });

  it('validates a folder target when a renamed bare link collides with a note', async () => {
    const { vault, files, metadata } = await setup({
      'Original/Plan.md': '', 'Projects.md': '', 'Source.md': '[[Original]]',
    });
    await files.rename('Original', 'Projects');
    await metadataIdle(metadata);
    const ref = metadata.getCache('Source.md')!.links[0];
    expect(ref.path.endsWith('/')).toBe(true);
    expect(metadata.resolve(ref.path, 'Source.md')).toBe('Projects');
    expect(await vault.read('Projects.md')).toBe('');
  });
});

describe('file manager: other operations', () => {
  it('asks before deleting and respects the answer', async () => {
    const declined = await setup({ 'a.md': '' }, false);
    expect(await declined.files.delete('a.md')).toBe(false);
    expect(declined.vault.exists('a.md')).toBe(true);
    const accepted = await setup({ 'a.md': '' }, true);
    accepted.settings.set('files', 'trash', 'permanent');
    expect(await accepted.files.delete('a.md')).toBe(true);
    expect(accepted.vault.exists('a.md')).toBe(false);
    accepted.settings.set('files', 'confirmDelete', false);
    await accepted.vault.create('b.md', '');
    expect(await accepted.files.delete('b.md')).toBe(true);
    expect(accepted.ui.confirm).toHaveBeenCalledTimes(1);
  });

  it('places attachments in the four locations', async () => {
    const { files, settings, vault } = await setup({ 'notes/n.md': '', 'img.png': '' });
    expect(files.attachmentPath('img.png', 'notes/n.md')).toBe('img 1.png');
    settings.set('files', 'attachmentLocation', 'folder');
    settings.set('files', 'attachmentFolder', 'assets/');
    expect(files.attachmentPath('Shot.PNG', 'notes/n.md')).toBe('assets/Shot.PNG');
    settings.set('files', 'attachmentLocation', 'current');
    expect(files.attachmentPath('a.pdf', 'notes/n.md')).toBe('notes/a.pdf');
    settings.set('files', 'attachmentLocation', 'subfolder');
    settings.set('files', 'attachmentFolder', 'att');
    const saved = await files.saveAttachment('a.pdf', new Uint8Array([1]), 'notes/n.md');
    expect(saved.path).toBe('notes/att/a.pdf');
    expect(vault.exists('notes/att')).toBe(true);
  });

  it('creates notes in the configured folder with unique names', async () => {
    const { files, settings } = await setup({ 'Untitled.md': '', 'd/n.md': '' });
    expect((await files.createNote()).path).toBe('Untitled 1.md');
    settings.set('files', 'newFileLocation', 'current');
    expect((await files.createNote({ sourcePath: 'd/n.md', name: 'X', content: 'hi' })).path).toBe('d/X.md');
    settings.set('files', 'newFileLocation', 'folder');
    settings.set('files', 'newFileFolder', 'Inbox');
    expect(files.newNoteFolder('d/n.md')).toBe('Inbox');
    expect((await files.createNote()).path).toBe('Inbox/Untitled.md');
  });

  it('appends and processes frontmatter', async () => {
    const { files, vault } = await setup({ 'a.md': 'line' });
    await files.append('a.md', 'more');
    await files.append('new/b.md', 'first');
    expect(await vault.read('a.md')).toBe('line\nmore');
    expect(await vault.read('new/b.md')).toBe('first');
    await files.processFrontmatter('a.md', (fm) => {
      fm.status = 'done';
    });
    expect(await vault.read('a.md')).toBe('---\nstatus: done\n---\nline\nmore');
  });
});
