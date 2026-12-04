import { afterEach, describe, expect, it, vi } from 'vitest';
import { MemoryFS } from '@/core/fs/memory';
import { createMetadataCache, metadataIdle, subscribeIndexedText } from '@/core/metadata';
import type { MetadataCache } from '@/core/metadata/types';
import { SettingsStore } from '@/core/settings';
import { Vault } from '@/core/vault';

const open: MetadataCache[] = [];
afterEach(() => {
  for (const m of open.splice(0)) m.dispose();
});

async function setup(files: Record<string, string>, name = 'test') {
  const fs = new MemoryFS(name, files);
  const vault = new Vault(fs);
  await vault.load();
  const settings = new SettingsStore(fs);
  const metadata = createMetadataCache(vault, settings);
  open.push(metadata);
  await metadata.start();
  return { fs, vault, settings, metadata };
}

const targets = (m: MetadataCache, source: string) => [...(m.resolvedLinks.get(source)?.keys() ?? [])].sort();

describe('metadata cache: resolution', () => {
  it('resolves by name, case-insensitively, and tracks backlinks and unresolved links', async () => {
    const { metadata } = await setup({
      'a.md': '[[b]] [[B#Head]] ![[pic.png]] [[pic]] [[missing]] [[#self]]',
      'folder/B.md': '# Head',
      'pic.png': 'x',
    });
    expect(targets(metadata, 'a.md')).toEqual(['folder/B.md', 'pic.png']);
    expect(metadata.resolvedLinks.get('a.md')?.get('folder/B.md')).toBe(2);
    expect([...(metadata.unresolvedLinks.get('a.md')?.keys() ?? [])]).toEqual(['pic', 'missing']);
    const bl = metadata.backlinks('folder/B.md');
    expect(bl).toHaveLength(1);
    expect(bl[0].refs.map((r) => r.original)).toEqual(['[[b]]', '[[B#Head]]']);
    expect(metadata.backlinksToUnresolved('Missing')[0].source).toBe('a.md');
  });

  it('prefers exact paths, then the candidate closest to the source', async () => {
    const { metadata } = await setup({
      'Note.md': '', 'x/Note.md': '', 'x/y/Note.md': '', 'z/Other.md': '', 'z/w/Other.md': '', 'q/Other.md': '',
      'x/y/src.md': '', 'x/src.md': '', 'q/deep/src.md': '',
    });
    expect(metadata.resolve('Note', 'x/y/src.md')).toBe('Note.md');
    expect(metadata.resolve('Other', 'q/deep/src.md')).toBe('q/Other.md');
    expect(metadata.resolve('Other', 'x/src.md')).toBe('q/Other.md');
    expect(metadata.resolve('x/Note', 'z/Other.md')).toBe('x/Note.md');
    expect(metadata.resolve('y/Note', 'Note.md')).toBe('x/y/Note.md');
    expect(metadata.resolve('w/other.md', 'Note.md')).toBe('z/w/Other.md');
    expect(metadata.resolve('./Note', 'x/src.md')).toBe('x/Note.md');
    expect(metadata.resolve('../Note', 'x/y/src.md')).toBe('x/Note.md');
    expect(metadata.resolve('/Note', 'x/y/src.md')).toBe('Note.md');
    expect(metadata.resolve('nope/Note', 'x/src.md')).toBeNull();
  });

  it('resolves a folder path relative to the source first', async () => {
    const { metadata } = await setup({ 'baz/foo/bar.md': '', 'some/other/path/foo/bar.md': '', 'baz/qux.md': '' });
    expect(metadata.resolve('foo/bar', 'baz/qux.md')).toBe('baz/foo/bar.md');
  });

  it('requires the extension for non-Markdown targets', async () => {
    const { metadata } = await setup({ 'Figure 1.png': '', 'Doc.pdf': '' });
    expect(metadata.resolve('Figure 1', 'a.md')).toBeNull();
    expect(metadata.resolve('figure 1.PNG', 'a.md')).toBe('Figure 1.png');
  });
});

describe('metadata cache: incremental updates', () => {
  it('reindexes modified files and emits debounced resolved events', async () => {
    const { vault, metadata } = await setup({ 'a.md': 'none', 'b.md': '' });
    const changed = vi.fn();
    const resolved = vi.fn();
    metadata.on('changed', changed);
    metadata.on('resolved', resolved);
    await vault.modify('a.md', '[[b]] #t');
    await vault.modify('a.md', '[[b]] [[c]] #t');
    await metadataIdle(metadata);
    expect(targets(metadata, 'a.md')).toEqual(['b.md']);
    expect([...metadata.unresolvedLinks.get('a.md')!.keys()]).toEqual(['c']);
    expect(changed).toHaveBeenCalled();
    expect(resolved).toHaveBeenCalledTimes(1);
    expect(metadata.allTags('a.md')).toEqual(['#t']);
  });

  it('resolves pending links when the target is created and unresolves on delete', async () => {
    const { vault, metadata } = await setup({ 'a.md': '[[New note]]' });
    await vault.create('New note.md', '');
    await metadataIdle(metadata);
    expect(targets(metadata, 'a.md')).toEqual(['New note.md']);
    await vault.delete('New note.md', 'permanent');
    await metadataIdle(metadata);
    expect(targets(metadata, 'a.md')).toEqual([]);
    expect(metadata.unresolvedLinks.get('a.md')?.get('New note')).toBe(1);
  });

  it('moves a link to a closer file created later', async () => {
    const { vault, metadata } = await setup({ 'far/T.md': '', 'near/src.md': '[[T]]' });
    expect(targets(metadata, 'near/src.md')).toEqual(['far/T.md']);
    await vault.create('near/T.md', '');
    await metadataIdle(metadata);
    expect(targets(metadata, 'near/src.md')).toEqual(['near/T.md']);
    expect(metadata.backlinks('far/T.md')).toEqual([]);
  });

  it('handles renames without reparsing', async () => {
    const { fs, vault, metadata } = await setup({ 'a.md': '[[T]] #x', 'dir/T.md': '[[a]]', 'dir/sub/U.md': '[[T]]' });
    const spy = vi.spyOn(fs, 'readTextMany');
    await vault.rename('dir/T.md', 'dir/T2.md');
    expect(metadata.resolve('T2', 'a.md')).toBe('dir/T2.md');
    await metadataIdle(metadata);
    expect(spy).not.toHaveBeenCalled();
    expect(metadata.getCache('dir/T2.md')).toBeDefined();
    expect(metadata.getCache('dir/T.md')).toBeUndefined();
    expect(targets(metadata, 'dir/T2.md')).toEqual(['a.md']);
    expect(targets(metadata, 'a.md')).toEqual([]);
    await vault.rename('dir', 'moved');
    await metadataIdle(metadata);
    expect(spy).not.toHaveBeenCalled();
    expect(metadata.getCache('moved/sub/U.md')).toBeDefined();
    expect(metadata.backlinks('a.md').map((b) => b.source)).toEqual(['moved/T2.md']);
  });
});

describe('metadata cache: tags, properties and aliases', () => {
  it('counts nested tags per file and merges frontmatter tags', async () => {
    const { metadata } = await setup({
      'a.md': '---\ntags: [project/alpha, Work]\naliases: [A1, "A 2"]\nrating: 3\n---\n#Project/Beta #work',
      'b.md': '---\ntags: project\nrating: 5\ndue: 2024-01-02\ndone: true\n---\n',
    });
    expect(metadata.tagCounts().get('#project')).toBe(2);
    expect(metadata.tagCounts().get('#project/alpha')).toBe(1);
    expect(metadata.tagCounts().get('#work')).toBe(1);
    expect(metadata.filesWithTag('#PROJECT').sort()).toEqual(['a.md', 'b.md']);
    expect(metadata.filesWithTag('project/beta')).toEqual(['a.md']);
    expect(metadata.allTags('a.md')).toEqual(['#project/alpha', '#Work', '#Project/Beta']);
    expect(metadata.aliases('a.md')).toEqual(['A1', 'A 2']);
    const props = metadata.propertyNames();
    expect(props.get('rating')).toEqual({ count: 2, type: 'number' });
    expect(props.get('tags')?.type).toBe('tags');
    expect(props.get('due')?.type).toBe('date');
    expect(props.get('done')?.type).toBe('checkbox');
    expect(metadata.propertyValues('rating').sort()).toEqual(['3', '5']);
  });

  it('counts nested property paths separately from top-level names and forgets them on change', async () => {
    const { metadata, vault } = await setup({
      'a.md': '---\nauthor:\n  name: Ada\n  born: 1815\nitems:\n  - title: One\n"v1.2":\n  ok: true\n---\n',
      'b.md': '---\nauthor:\n  name: Grace\n---\n',
    });
    const paths = metadata.propertyPaths!();
    expect(paths.get('author.name')).toEqual({ count: 2, type: 'text' });
    expect(paths.get('author.born')).toEqual({ count: 1, type: 'number' });
    expect(paths.get('items.0')?.count).toBe(1);
    expect(paths.get('items.0.title')?.count).toBe(1);
    expect(paths.get('v1\\.2.ok')).toEqual({ count: 1, type: 'checkbox' });
    expect(metadata.propertyNames().has('author.name')).toBe(false);
    expect(metadata.propertyValues('author.name').sort()).toEqual(['Ada', 'Grace']);
    await vault.modify('b.md', '---\nauthor: none\n---\n');
    await metadataIdle(metadata);
    expect(metadata.propertyPaths!().get('author.name')?.count).toBe(1);
    expect(metadata.propertyValues('author.name')).toEqual(['Ada']);
  });
});

describe('metadata cache: generateLink', () => {
  it('follows link settings', async () => {
    const { settings, metadata } = await setup({ 'a/Note.md': '', 'b/Dup.md': '', 'c/Dup.md': '', 'img/My pic.png': '', 'a/src.md': '' });
    expect(metadata.generateLink('a/Note.md', 'a/src.md')).toBe('[[Note]]');
    expect(metadata.generateLink('b/Dup.md', 'a/src.md', '#H', 'x')).toBe('[[b/Dup#H|x]]');
    expect(metadata.generateLink('img/My pic.png', 'a/src.md')).toBe('[[My pic.png]]');
    settings.set('files', 'newLinkFormat', 'relative');
    expect(metadata.generateLink('b/Dup.md', 'a/src.md')).toBe('[[../b/Dup]]');
    settings.set('files', 'useWikilinks', false);
    expect(metadata.generateLink('img/My pic.png', 'a/src.md')).toBe('[My pic.png](../img/My%20pic.png)');
    settings.set('files', 'newLinkFormat', 'shortest');
    expect(metadata.generateLink('a/Note.md', 'a/src.md', '#Some head')).toBe('[Note](Note.md#Some%20head)');
    settings.set('files', 'newLinkFormat', 'absolute');
    expect(metadata.generateLink('a/Note.md', 'b/Dup.md')).toBe('[Note](a/Note.md)');
  });
});

describe('metadata cache: persistence and text sharing', () => {
  it('reparses only changed files on a second launch', async () => {
    const fake = await import('fake-indexeddb');
    Object.assign(globalThis, { indexedDB: fake.default, IDBKeyRange: fake.IDBKeyRange });
    const files = { 'a.md': '[[b]]', 'b.md': '#one', 'c.md': 'plain' };
    const fs = new MemoryFS('persisted-vault', files);
    const vault = new Vault(fs);
    await vault.load();
    const first = createMetadataCache(vault, new SettingsStore(fs));
    await first.start();
    first.dispose();
    await new Promise((r) => setTimeout(r, 50));

    await fs.writeText('b.md', '#one #two and more');
    const vault2 = new Vault(fs);
    await vault2.load();
    const spy = vi.spyOn(fs, 'readTextMany');
    const second = createMetadataCache(vault2, new SettingsStore(fs));
    open.push(second);
    await second.start();
    expect(spy.mock.calls.flatMap((c) => c[0])).toEqual(['b.md']);
    expect(second.allTags('b.md')).toEqual(['#one', '#two']);
    expect([...second.resolvedLinks.get('a.md')!.keys()]).toEqual(['b.md']);
  });

  it('shares the text it reads', async () => {
    const fs = new MemoryFS('share', { 'a.md': 'hello', 'b.png': '' });
    const vault = new Vault(fs);
    await vault.load();
    const metadata = createMetadataCache(vault, new SettingsStore(fs));
    open.push(metadata);
    const seen: string[] = [];
    subscribeIndexedText(metadata, (items) => seen.push(...items.map((i) => `${i.path}:${i.text}`)));
    await metadata.start();
    await vault.modify('a.md', 'bye');
    await metadataIdle(metadata);
    expect(seen).toEqual(['a.md:hello', 'a.md:bye']);
  });
});

describe('metadata cache: folder move', () => {
  it('spreads a 4,000-note move over several tasks and ends in the same state', async () => {
    const files: Record<string, string> = { 'hub.md': 'hub' };
    for (let i = 0; i < 4000; i++) files[`Bulk/n${i}.md`] = `# n${i}\n[[hub]] [[n${(i + 1) % 4000}]] #t${i % 7}`;
    const { vault, metadata } = await setup(files, 'move');
    await metadataIdle(metadata);
    let ticks = 0;
    const timer = setInterval(() => ticks++, 0);
    let resolved = 0;
    metadata.on('resolved', () => resolved++);
    await vault.rename('Bulk', 'Moved/Bulk');
    // Applying 4,000 renames takes longer than one slice, so some are still queued here.
    expect(metadata.getCache('Moved/Bulk/n3999.md')).toBeUndefined();
    await metadataIdle(metadata);
    clearInterval(timer);
    expect(ticks).toBeGreaterThan(0);
    expect(resolved).toBeGreaterThan(0);
    expect(metadata.getCache('Bulk/n0.md')).toBeUndefined();
    expect(metadata.getCache('Moved/Bulk/n3999.md')?.tags).toHaveLength(1);
    expect(metadata.backlinks('hub.md')).toHaveLength(4000);
    expect(metadata.backlinks('Moved/Bulk/n0.md')).toHaveLength(1);
    expect(metadata.filesWithTag('t3')).toHaveLength(571);
  });
});
