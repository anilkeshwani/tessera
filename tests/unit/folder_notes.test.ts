import { afterEach, describe, expect, it, vi } from 'vitest';
import type { App } from '@/core/app';
import { createFileManager } from '@/core/fileManager';
import { folderForNote, folderNote, hiddenFolderNote } from '@/core/folderNotes';
import { MemoryFS } from '@/core/fs/memory';
import { createMetadataCache, metadataIdle } from '@/core/metadata';
import type { MetadataCache } from '@/core/metadata/types';
import { SettingsStore } from '@/core/settings';
import { Vault } from '@/core/vault';
import { folderNoteMenu } from '@/features/core/folderNoteActions';
import { sourceFromApp } from '@/features/graph/data';
import { buildGraph, NodeKind } from '@/features/graph/model';

const caches: MetadataCache[] = [];
const settingsStores: SettingsStore[] = [];
afterEach(async () => {
  caches.splice(0).forEach((cache) => cache.dispose());
  await Promise.all(settingsStores.splice(0).map((settings) => settings.flush()));
});

async function setup(initial: Record<string, string> = {}) {
  const fs = new MemoryFS('folder-notes-test', initial);
  const vault = new Vault(fs);
  await vault.load();
  const settings = new SettingsStore(fs);
  settingsStores.push(settings);
  const metadata = createMetadataCache(vault, settings);
  caches.push(metadata);
  await metadata.start();
  const ui = { confirm: vi.fn(async () => true) } as unknown as App['ui'];
  const files = createFileManager({ vault, metadata, settings, ui });
  return { fs, vault, settings, metadata, files, ui };
}

describe('folder links', () => {
  it('lets notes win and forces folder resolution with a trailing slash without reading storage', async () => {
    const { fs, vault, metadata } = await setup({ 'Projects.md': '', 'Projects/Projects.md': '', 'Source.md': '[[Projects/]]' });
    const read = vi.spyOn(fs, 'readText');
    expect(metadata.resolve('Projects', 'Source.md')).toBe('Projects.md');
    expect(metadata.resolve('projects/', 'Source.md')).toBe('Projects');
    expect(metadata.resolve('/Projects/', 'Source.md')).toBe('Projects');
    expect(metadata.resolve('Missing/', 'Source.md')).toBeNull();
    expect(metadata.resolve('', 'Projects/Projects.md')).toBeNull();
    expect(read).not.toHaveBeenCalled();
    await vault.delete('Projects.md', 'permanent');
    await metadataIdle(metadata);
    expect(metadata.resolve('Projects', 'Source.md')).toBe('Projects/Projects.md');
    await vault.delete('Projects/Projects.md', 'permanent');
    await metadataIdle(metadata);
    expect(metadata.resolve('Projects', 'Source.md')).toBe('Projects');
  });

  it('resolves relative folders and refreshes unresolved links on folder events', async () => {
    const { vault, metadata } = await setup({ 'Area/Source.md': '[[./Projects/]] [[Projects/]]' });
    await vault.createFolder('Area/Projects');
    await metadataIdle(metadata);
    expect(metadata.resolve('./Projects/', 'Area/Source.md')).toBe('Area/Projects');
    expect(metadata.resolve('../Projects/', 'Area/Sub/Source.md')).toBe('Area/Projects');
    expect(metadata.backlinks('Area/Projects')[0].refs).toHaveLength(2);
    expect(metadata.unresolvedLinks.size).toBe(0);
    await vault.delete('Area/Projects', 'permanent');
    await metadataIdle(metadata);
    expect(metadata.unresolvedLinks.get('Area/Source.md')?.size).toBe(2);
  });

  it('finds nested folders by name and keeps the name index current after moves', async () => {
    const { vault, metadata } = await setup({ 'North/Projects/Plan.md': '', 'South/Projects/Plan.md': '', 'North/Deep/Source.md': '' });
    expect(metadata.resolve('Projects/', 'North/Deep/Source.md')).toBe('North/Projects');
    expect(metadata.resolve('Projects', 'South/Source.md')).toBe('South/Projects');
    await vault.rename('North/Projects', 'North/Research');
    await metadataIdle(metadata);
    expect(metadata.resolve('Projects/', 'North/Deep/Source.md')).toBe('South/Projects');
    expect(metadata.resolve('Research/', 'South/Source.md')).toBe('North/Research');
    await vault.delete('North/Research', 'permanent');
    expect(metadata.resolve('Research/', 'South/Source.md')).toBeNull();
  });

  it('combines folder and note backlinks once per source', async () => {
    const { metadata } = await setup({ 'Projects/Projects.md': '', 'Source.md': '[[Projects/]] [[Projects/Projects]]' });
    expect(metadata.backlinks('Projects/Projects.md')).toMatchObject([{ source: 'Source.md', refs: [{ path: 'Projects/' }, { path: 'Projects/Projects' }] }]);
    expect(metadata.unresolvedLinks.size).toBe(0);
  });

  it('connects folder links to an ordinary note node in the graph', async () => {
    const app = await setup({ 'Projects/Projects.md': '', 'Source.md': '[[Projects/]] [[Projects/Projects]]' });
    const graph = buildGraph(sourceFromApp(app as unknown as App), { showTags: false, showAttachments: false, existingOnly: true, showOrphans: true });
    expect(graph.kinds[graph.index.get('Projects/Projects.md')!]).toBe(NodeKind.Note);
    expect(graph.index.has('Projects')).toBe(false);
    expect(graph.linkCount).toBe(1);
  });

  it('generates unambiguous folder links in each link format', async () => {
    const { metadata, settings } = await setup({ 'Projects/Plan.md': '', 'Projects.md': '' });
    expect(metadata.generateLink('Projects', 'Source.md')).toBe('[[Projects/]]');
    settings.set('files', 'newLinkFormat', 'relative');
    expect(metadata.generateLink('Projects', 'Area/Source.md')).toBe('[[../Projects/]]');
    settings.set('files', 'useWikilinks', false);
    expect(metadata.generateLink('Projects', 'Area/Source.md', '', 'Projects')).toBe('[Projects](../Projects/)');
    expect(metadata.generateLink('Projects', 'Area/Source.md')).toBe('[Projects](../Projects/)');
    expect(metadata.generateLink('Projects', 'Projects/Source.md')).toBe('[Projects](./)');
  });

  it.each([
    ['Area/Source.md', 'Area/Projects', './Projects/'],
    ['Area/Source.md', 'Area/Projects/Child', './Projects/Child/'],
    ['Area/Projects/Source.md', 'Area/Projects', './'],
    ['Area/Sub/Source.md', 'Area/Projects', '../Projects/'],
  ])('generates a relative folder link from %s to %s that resolves back to its target', async (source, target, path) => {
    const { metadata, settings } = await setup({
      'Projects/Plan.md': '', 'Projects/Child/Plan.md': '',
      'Area/Projects/Plan.md': '', 'Area/Projects/Child/Plan.md': '', [source]: '',
    });
    settings.set('files', 'newLinkFormat', 'relative');
    expect(metadata.generateLink(target, source, '#Overview', 'Work')).toBe(`[[${path}#Overview|Work]]`);
    expect(metadata.resolve(path, source)).toBe(target);
    settings.set('files', 'useWikilinks', false);
    expect(metadata.generateLink(target, source, '#Overview', 'Work')).toBe(`[Work](${path}#Overview)`);
  });
});

describe('folder notes', () => {
  it('hides only the selected convention inside a named folder', async () => {
    const { vault, settings } = await setup({ 'Projects/Projects.md': '', 'Projects/index.md': '', 'index.md': '', 'Projects/Plan.md': '' });
    const files = settings.store.files;
    expect(folderNote(vault, files, 'Projects')).toBe('Projects/Projects.md');
    expect(hiddenFolderNote(vault, files, 'Projects/Projects.md')).toBe(true);
    expect(hiddenFolderNote(vault, files, 'Projects/index.md')).toBe(false);
    expect(hiddenFolderNote(vault, files, 'index.md')).toBe(false);
    expect(folderForNote(vault, files, 'Projects/Plan.md')).toBeNull();
    settings.set('files', 'folderNoteName', 'index');
    expect(hiddenFolderNote(vault, files, 'Projects/index.md')).toBe(true);
    expect(hiddenFolderNote(vault, files, 'Projects/Projects.md')).toBe(false);
    settings.set('files', 'hideFolderNote', false);
    expect(hiddenFolderNote(vault, files, 'Projects/index.md')).toBe(false);
    settings.set('files', 'folderNotes', false);
    expect(folderNote(vault, files, 'Projects')).toBeNull();
  });

  it('carries a renamed note and rewrites folder, note and relative links in one operation', async () => {
    const { files, vault, metadata } = await setup({
      'Projects/Projects.md': '[[./Plan]]', 'Projects/Plan.md': '',
      'Source.md': '[[Projects/]] [[Projects/Projects#Overview|Work]] [[Projects/Plan]]',
    });
    expect(await files.rename('Projects', 'Work')).toBe(1);
    expect(vault.exists('Work/Work.md')).toBe(true);
    expect(vault.exists('Work/Projects.md')).toBe(false);
    expect(await vault.read('Source.md')).toBe('[[Work/]] [[Work/Work#Overview|Work]] [[Work/Plan]]');
    expect(await vault.read('Work/Work.md')).toBe('[[./Plan]]');
    await metadataIdle(metadata);
    expect(metadata.backlinks('Work/Work.md')[0].refs).toHaveLength(2);
  });

  it('carries index.md and moves nested folder notes as ordinary children', async () => {
    const { files, vault, settings } = await setup({ 'Projects/index.md': '', 'Projects/Child/index.md': '' });
    settings.set('files', 'folderNoteName', 'index');
    await files.rename('Projects', 'Archive/Work');
    expect(vault.exists('Archive/Work/index.md')).toBe(true);
    expect(vault.exists('Archive/Work/Child/index.md')).toBe(true);
  });

  it('still carries the note when automatic link updates are off', async () => {
    const { files, vault, settings } = await setup({ 'Projects/Projects.md': '' });
    settings.set('files', 'alwaysUpdateLinks', false);
    await files.rename('Projects', 'Work');
    expect(vault.exists('Work/Work.md')).toBe(true);
  });

  it('rejects a note name collision before moving anything', async () => {
    const { files, vault } = await setup({ 'Projects/Projects.md': 'attached', 'Projects/Work.md': 'ordinary' });
    await expect(files.rename('Projects', 'Work')).rejects.toThrow('already exists');
    expect(await vault.read('Projects/Projects.md')).toBe('attached');
    expect(await vault.read('Projects/Work.md')).toBe('ordinary');
    expect(vault.exists('Work')).toBe(false);
  });

  it('offers to rename the folder when its note is renamed', async () => {
    const { files, vault, ui } = await setup({ 'Projects/Projects.md': 'attached' });
    await files.rename('Projects/Projects.md', 'Projects/Work.md');
    expect(ui.confirm).toHaveBeenCalledWith(expect.objectContaining({ title: 'Rename folder too?' }));
    expect(await vault.read('Work/Work.md')).toBe('attached');
  });

  it('restores the folder path if the attached note cannot be renamed', async () => {
    const { files, fs, vault } = await setup({ 'Projects/Projects.md': 'attached' });
    const rename = fs.rename.bind(fs);
    vi.spyOn(fs, 'rename').mockImplementation((from, to) => {
      if (to === 'Work/Work.md') return Promise.reject(new Error('Synthetic write failure'));
      return rename(from, to);
    });
    await expect(files.rename('Projects', 'Work')).rejects.toThrow('Synthetic write failure');
    expect(await vault.read('Projects/Projects.md')).toBe('attached');
    expect(vault.exists('Work')).toBe(false);
  });

  it('detaches without prompting and preserves direct note links', async () => {
    const { files, vault, settings, ui } = await setup({ 'Projects/Projects.md': 'attached', 'Source.md': '[[Projects/Projects]] [[Projects/]]' });
    await files.rename('Projects/Projects.md', 'Projects/Projects note.md', { detachFolderNote: true });
    expect(ui.confirm).not.toHaveBeenCalled();
    expect(folderNote(vault, settings.store.files, 'Projects')).toBeNull();
    expect(await vault.read('Source.md')).toBe('[[Projects/Projects note]] [[Projects/]]');
  });

  it('creates through the normal note creation path', async () => {
    const base = await setup();
    await base.vault.createFolder('Projects');
    const create = vi.spyOn(base.files, 'createNote');
    const openFile = vi.fn();
    const app = { ...base, workspace: { activeFile: () => 'Source.md', openFile } } as unknown as App;
    const item = folderNoteMenu(app, 'Projects')[0];
    if (item.type !== 'separator') item.onClick?.();
    await vi.waitFor(() => expect(openFile).toHaveBeenCalledWith('Projects/Projects.md'));
    expect(create).toHaveBeenCalledWith({ folder: 'Projects', name: 'Projects.md', sourcePath: 'Source.md' });
  });
});
