// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { App } from '@/core/app';
import { createFileManager } from '@/core/fileManager';
import { MemoryFS } from '@/core/fs/memory';
import { parseLinktext, resolveSubpath } from '@/core/links';
import { createMetadataCache, metadataIdle } from '@/core/metadata';
import { restyleLinks } from '@/editor/render/restyleLinks';
import type { MetadataCache } from '@/core/metadata/types';
import { SettingsStore } from '@/core/settings';
import { Vault } from '@/core/vault';
import { demoVaultFiles } from '@/platform/demoVault';
import { WorkspaceImpl } from '@/ui/workspace/workspace';

const open: MetadataCache[] = [];
afterEach(() => {
  for (const m of open.splice(0)) m.dispose();
});

async function setup(files: Record<string, string>) {
  const fs = new MemoryFS('alias', files);
  const vault = new Vault(fs);
  await vault.load();
  const settings = new SettingsStore(fs);
  const metadata = createMetadataCache(vault, settings);
  open.push(metadata);
  await metadata.start();
  const ui = { confirm: vi.fn(async () => true), notice: vi.fn() } as unknown as App['ui'];
  return { vault, metadata, files: createFileManager({ vault, metadata, settings, ui }) };
}

const note = (...aliases: string[]) => `---\naliases: [${aliases.join(', ')}]\n---\n# Work\n\nText ^b1\n`;
const PERSON = 'People/Lawrence R. Rabiner.md';
const person = note('L. Rabiner', 'Lawrence Rabiner');
const targets = (m: MetadataCache, source: string) => [...(m.resolvedLinks.get(source)?.keys() ?? [])];
const unresolved = (m: MetadataCache, source: string) => [...(m.unresolvedLinks.get(source)?.keys() ?? [])];

describe('alias links: resolution', () => {
  it('resolves bare and path-qualified links, with and without the extension', async () => {
    const { metadata: m } = await setup({ [PERSON]: person, 'Work/Archive/People/B.md': note('Deep') });
    for (const link of ['L. Rabiner', 'l. rabiner', 'Lawrence Rabiner', 'People/L. Rabiner', 'people/L. Rabiner.md']) {
      expect(m.resolve(link, 'Notes/a.md'), link).toBe(PERSON);
    }
    expect(m.resolve('People/Deep', 'a.md')).toBe('Work/Archive/People/B.md');
    expect(m.resolve('Archive/People/Deep', 'a.md')).toBe('Work/Archive/People/B.md');
    for (const link of ['Authors/L. Rabiner', 'ople/L. Rabiner', 'Archive/Deep', 'L. Rabiner/', 'Nobody']) {
      expect(m.resolve(link, 'a.md'), link).toBeNull();
    }
  });

  it('requires the exact folder for /, ./ and ../ links', async () => {
    const { metadata: m } = await setup({ [PERSON]: person, 'Root.md': note('Top'), 'x/People/C.md': note('Nested') });
    expect(m.resolve('/People/L. Rabiner', 'x/a.md')).toBe(PERSON);
    expect(m.resolve('./L. Rabiner', 'People/a.md')).toBe(PERSON);
    expect(m.resolve('../People/L. Rabiner', 'Notes/a.md')).toBe(PERSON);
    expect(m.resolve('/Top', 'x/a.md')).toBe('Root.md');
    expect(m.resolve('../Top', 'x/a.md')).toBe('Root.md');
    expect(m.resolve('/L. Rabiner', 'a.md')).toBeNull();
    expect(m.resolve('./L. Rabiner', 'Notes/a.md')).toBeNull();
    expect(m.resolve('../L. Rabiner', 'Notes/a.md')).toBeNull();
    expect(m.resolve('/People/Nested', 'a.md')).toBeNull();
  });

  it('prefers files to aliases, and aliases to folders unless the link ends in a slash', async () => {
    const { metadata: m } = await setup({
      'far/away/Topic.md': '', 'near/Other.md': note('Topic', 'Projects'), 'Projects/x.md': '',
    });
    expect(m.resolve('Topic', 'near/a.md')).toBe('far/away/Topic.md');
    expect(m.resolve('near/Topic', 'a.md')).toBe('near/Other.md');
    expect(m.resolve('Projects', 'a.md')).toBe('near/Other.md');
    expect(m.resolve('Projects/', 'a.md')).toBe('Projects');
  });

  it('folds case and Unicode normalization on both sides', async () => {
    const { metadata: m } = await setup({ 'A.md': note('Jose\u0301 E\u0301mile'), 'B.md': note('ZO\u00cb') });
    expect(m.resolve('jos\u00e9 \u00c9MILE', 'x.md')).toBe('A.md');
    expect(m.resolve('Jose\u0301 E\u0301mile', 'x.md')).toBe('A.md');
    expect(m.resolve('zoe\u0308', 'x.md')).toBe('B.md');
  });

  it('picks the closest note when two declare the same alias', async () => {
    const { metadata: m } = await setup({ 'a/One.md': note('Same'), 'b/Two.md': note('Same') });
    expect(m.resolve('Same', 'a/src.md')).toBe('a/One.md');
    expect(m.resolve('Same', 'b/deep/src.md')).toBe('b/Two.md');
    expect(m.resolve('b/Same', 'a/src.md')).toBe('b/Two.md');
  });

  it('finds headings and blocks of the canonical note', async () => {
    const { metadata: m } = await setup({ [PERSON]: person, 'a.md': '[[L. Rabiner#Work]] [[People/L. Rabiner#^b1]]' });
    const refs = m.getCache('a.md')!.links;
    expect(refs.map((r) => r.subpath)).toEqual(['#Work', '#^b1']);
    for (const ref of refs) {
      const { path, subpath } = parseLinktext(ref.path + ref.subpath);
      expect(m.resolve(path, 'a.md')).toBe(PERSON);
      expect(resolveSubpath(m.getCache(PERSON)!, subpath)).not.toBeNull();
    }
  });

  it('combines the backlinks of every variant', async () => {
    const { metadata: m } = await setup({
      [PERSON]: person,
      'a.md': '[[People/L. Rabiner|L. Rabiner]]',
      'b.md': '[x](People/Lawrence%20Rabiner.md)',
      'c.md': '[[Lawrence R. Rabiner]] ![[L. Rabiner]]',
      'd.md': '---\nauthor: "[[L. Rabiner]]"\n---\n',
    });
    expect(m.backlinks(PERSON).map((b) => [b.source, b.refs.length]).sort()).toEqual([['a.md', 1], ['b.md', 1], ['c.md', 2], ['d.md', 1]]);
    expect(m.unresolvedLinks.size).toBe(0);
    expect(m.backlinksToUnresolved('L. Rabiner')).toEqual([]);
  });
});

describe('alias links: updates', () => {
  it('follows aliases that are added, changed and removed', async () => {
    const { vault, metadata: m } = await setup({ [PERSON]: '', 'a.md': '[[People/L. Rabiner]] [[Larry]]' });
    expect(unresolved(m, 'a.md')).toEqual(['People/L. Rabiner', 'Larry']);
    await vault.modify(PERSON, person);
    await metadataIdle(m);
    expect(unresolved(m, 'a.md')).toEqual(['Larry']);
    expect(m.backlinks(PERSON)).toHaveLength(1);
    await vault.modify(PERSON, note('Larry'));
    await metadataIdle(m);
    expect(unresolved(m, 'a.md')).toEqual(['People/L. Rabiner']);
    await vault.modify(PERSON, 'none');
    await metadataIdle(m);
    expect(unresolved(m, 'a.md')).toHaveLength(2);
    expect(m.backlinks(PERSON)).toEqual([]);
  });

  it('hands links to a file created with the alias name and back when it goes away', async () => {
    const { vault, metadata: m } = await setup({ [PERSON]: person, 'a.md': '[[L. Rabiner]]' });
    await vault.create('People/L. Rabiner.md', '');
    await metadataIdle(m);
    expect(targets(m, 'a.md')).toEqual(['People/L. Rabiner.md']);
    expect(m.backlinks(PERSON)).toEqual([]);
    await vault.delete('People/L. Rabiner.md', 'permanent');
    await metadataIdle(m);
    expect(targets(m, 'a.md')).toEqual([PERSON]);
  });

  it('unresolves when the canonical note is deleted and resolves when one is created', async () => {
    const { vault, metadata: m } = await setup({ [PERSON]: person, 'a.md': '[[L. Rabiner]]' });
    await vault.delete(PERSON, 'permanent');
    await metadataIdle(m);
    expect(unresolved(m, 'a.md')).toEqual(['L. Rabiner']);
    await vault.create('New.md', person);
    await metadataIdle(m);
    expect(targets(m, 'a.md')).toEqual(['New.md']);
  });
});

describe('alias links: rename', () => {
  it('leaves alias text alone and updates links that name the file', async () => {
    const text = '[[People/L. Rabiner|L. Rabiner]] [[L. Rabiner#Work]] [x](People/L.%20Rabiner.md)';
    const { vault, files, metadata: m } = await setup({ [PERSON]: person, 'a.md': text, 'b.md': '[[Lawrence R. Rabiner]]' });
    expect(await files.rename(PERSON, 'People/Larry.md')).toBe(1);
    await metadataIdle(m);
    expect(await vault.read('a.md')).toBe(text);
    expect(await vault.read('b.md')).toBe('[[Larry]]');
    expect(targets(m, 'a.md')).toEqual(['People/Larry.md']);
  });

  it('leaves a path-qualified link unresolved after a move to another folder', async () => {
    const text = '[[People/L. Rabiner]] [[L. Rabiner]]';
    const { vault, files, metadata: m } = await setup({ [PERSON]: person, 'a.md': text });
    expect(await files.rename(PERSON, 'Authors/Lawrence R. Rabiner.md')).toBe(0);
    await metadataIdle(m);
    expect(await vault.read('a.md')).toBe(text);
    expect(unresolved(m, 'a.md')).toEqual(['People/L. Rabiner']);
    expect(targets(m, 'a.md')).toEqual(['Authors/Lawrence R. Rabiner.md']);
  });

  it('leaves alias links alone when the note holding them moves', async () => {
    const { vault, files } = await setup({ [PERSON]: person, 'Notes/a.md': '[[L. Rabiner]] [[../People/L. Rabiner]]' });
    expect(await files.rename('Notes/a.md', 'x/y/a.md')).toBe(0);
    expect(await vault.read('x/y/a.md')).toBe('[[L. Rabiner]] [[../People/L. Rabiner]]');
  });

  it('still rewrites a link that named the file when the old name is also an alias', async () => {
    const { vault, files } = await setup({ 'People/L. Rabiner.md': person, 'a.md': '[[L. Rabiner]]' });
    expect(await files.rename('People/L. Rabiner.md', PERSON)).toBe(1);
    expect(await vault.read('a.md')).toBe('[[Lawrence R. Rabiner]]');
  });
});

describe('alias links: diagrams', () => {
  const board = '<mxGraphModel><root><object id="a" link="[[L. Rabiner]]"><mxCell vertex="1"/></object>'
    + '<object id="b" link="People/L. Rabiner.md"><mxCell vertex="1"/></object></root></mxGraphModel>';

  it('counts shape links through an alias and leaves them alone on rename', async () => {
    const { vault, files, metadata: m } = await setup({ [PERSON]: person, 'Board.drawio': board });
    expect(m.backlinks(PERSON).map((b) => [b.source, b.refs.length])).toEqual([['Board.drawio', 2]]);
    expect(await files.rename(PERSON, 'People/Larry.md')).toBe(0);
    expect(await vault.read('Board.drawio')).toBe(board);
  });

  it('still rewrites a shape link that named the file when the old name is also an alias', async () => {
    const { vault, files } = await setup({ 'People/L. Rabiner.md': person, 'Board.drawio': board });
    expect(await files.rename('People/L. Rabiner.md', 'People/Larry.md')).toBe(1);
    expect(await vault.read('Board.drawio')).not.toContain('Rabiner');
  });
});

describe('alias links: opening', () => {
  it('waits for the index before creating a note for an unknown link', async () => {
    const fs = new MemoryFS('early', { [PERSON]: person });
    const vault = new Vault(fs);
    await vault.load();
    const settings = new SettingsStore(fs);
    const metadata = createMetadataCache(vault, settings);
    open.push(metadata);
    const ws = new WorkspaceImpl(() => false);
    const createNote = vi.fn();
    ws.app = { workspace: ws, vault, settings, metadata, files: { createNote }, ui: { notice: vi.fn() } } as unknown as App;
    const opening = ws.openLink('People/L. Rabiner', 'a.md');
    await metadata.start();
    await opening;
    expect(createNote).not.toHaveBeenCalled();
    expect(ws.activeFile()).toBe(PERSON);
  });
});

describe('alias links: demo vault', () => {
  it('resolves [[Wikilinks]] to the note that claims it', async () => {
    const all = demoVaultFiles(new Date('2026-12-03T10:00:00'));
    const text = Object.fromEntries(Object.entries(all).filter((e): e is [string, string] => typeof e[1] === 'string'));
    const { metadata: m } = await setup(text);
    const path = 'Guides/Linking notes.md';
    expect(m.getCache(path)!.links.some((l) => l.path === 'Wikilinks')).toBe(true);
    expect(m.resolve('Wikilinks', path)).toBe(path);
    expect(m.resolvedLinks.get(path)?.get(path)).toBeGreaterThan(0);
    expect(unresolved(m, path)).not.toContain('Wikilinks');
  });
});

describe('alias links: rendered notes', () => {
  it('restyles links already on screen once the index knows an alias', async () => {
    const { metadata: m } = await setup({ [PERSON]: person });
    const host = document.createElement('div');
    host.innerHTML = '<a class="internal-link is-unresolved" data-href="People/L. Rabiner#Work">a</a>'
      + '<a class="internal-link" data-href="Nobody">b</a>'
      + '<a class="internal-link" data-href="#Work">c</a>'
      + '<div class="internal-embed"><a class="internal-link is-unresolved" data-href="L. Rabiner">d</a></div>';
    restyleLinks(host, (link) => !!m.resolve(link, 'a.md'));
    expect([...host.querySelectorAll('a')].map((a) => a.classList.contains('is-unresolved'))).toEqual([false, true, false, true]);
  });
});
