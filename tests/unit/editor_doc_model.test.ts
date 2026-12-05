// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import { createEffect, createRoot, createSignal } from 'solid-js';
import { ChangeSet } from '@codemirror/state';
import { MemoryFS } from '@/core/fs/memory';
import { Vault } from '@/core/vault';
import type { App } from '@/core/app';
import { DocRegistry, minimalChange, type DocPeer } from '@/editor/doc/registry';
import { findSubpathOffset } from '@/editor/view/subpath';
import { pasteText } from '@/editor/cm/paste';
import { countWords, bodyText } from '@/editor/view/context';

async function setup(files: Record<string, string>) {
  const vault = new Vault(new MemoryFS('t', files));
  await vault.load();
  const notices: string[] = [];
  const app = { vault, ui: { notice: (m: string) => notices.push(m) } } as unknown as App;
  return { vault, app, notices, docs: new DocRegistry(app) };
}

function peer(): DocPeer & { remote: ChangeSet[]; reloads: ChangeSet[] } {
  const p = { remote: [] as ChangeSet[], reloads: [] as ChangeSet[], applyRemote: (c: ChangeSet) => p.remote.push(c), applyReload: (c: ChangeSet) => p.reloads.push(c) };
  return p;
}

describe('DocModel', () => {
  it.each([['a.md', 'b.md'], ['Folder', 'Moved']])('moves shared models before reactive tabs follow %s', async (from, to) => {
    const path = from.endsWith('.md') ? from : `${from}/a.md`;
    const next = from.endsWith('.md') ? to : `${to}/a.md`;
    const vault = new Vault(new MemoryFS('rename', { [path]: 'Original' }));
    await vault.load();
    const app = { vault, ui: { notice: vi.fn() } } as unknown as App;
    let docs!: DocRegistry;
    let current!: ReturnType<DocRegistry['acquire']>;
    const dispose = createRoot((dispose) => {
      const [file, setFile] = createSignal(path);
      vault.on('rename', (entry, old) => {
        if (file() === old) setFile(entry.path);
      });
      docs = new DocRegistry(app);
      createEffect(() => {
        const model = docs.acquire(file());
        if (current) docs.release(current);
        current = model;
      });
      return dispose;
    });
    try {
      await current.loaded;
      const original = current;
      original.replace(0, 8, 'Unsaved');
      await vault.rename(from, to);
      expect(current).toBe(original);
      expect(docs.get(next)).toBe(original);
      expect(current.text()).toBe('Unsaved');
      await current.flush();
      await vault.modify(next, 'External');
      await current.onModify();
      expect(current.text()).toBe('External');
    } finally {
      dispose();
      docs.release(current);
      docs.dispose();
      vault.dispose();
    }
  });

  it('shares one model per path and forwards changes to other peers', async () => {
    const { docs } = await setup({ 'a.md': 'hello' });
    const m1 = docs.acquire('a.md');
    const m2 = docs.acquire('a.md');
    expect(m1).toBe(m2);
    await m1.loaded;
    const a = peer();
    const b = peer();
    m1.peers.add(a);
    m1.peers.add(b);
    m1.applyLocal(a, ChangeSet.of([{ from: 5, insert: '!' }], 5));
    expect(m1.text()).toBe('hello!');
    expect(a.remote).toHaveLength(0);
    expect(b.remote).toHaveLength(1);
  });

  it('autosaves after a second and flushes on demand, ignoring its own write', async () => {
    vi.useFakeTimers();
    const { docs, vault } = await setup({ 'a.md': 'x' });
    const m = docs.acquire('a.md');
    await m.loaded;
    const p = peer();
    m.peers.add(p);
    m.applyLocal(p, ChangeSet.of([{ from: 1, insert: 'y' }], 1));
    expect(m.dirty).toBe(true);
    await vi.advanceTimersByTimeAsync(1100);
    expect(await vault.read('a.md')).toBe('xy');
    expect(m.dirty).toBe(false);
    expect(p.reloads).toHaveLength(0);
    vi.useRealTimers();
  });

  it('reloads a clean buffer on external change and keeps a dirty one', async () => {
    const { docs, vault, notices } = await setup({ 'a.md': 'one two' });
    const m = docs.acquire('a.md');
    await m.loaded;
    const p = peer();
    m.peers.add(p);
    await vault.fs.writeText('a.md', 'one three');
    await m.onModify();
    expect(m.text()).toBe('one three');
    expect(p.reloads).toHaveLength(1);
    m.applyLocal(p, ChangeSet.of([{ from: 0, insert: '>' }], m.doc.length));
    await vault.fs.writeText('a.md', 'other');
    await m.onModify();
    expect(m.text()).toBe('>one three');
    expect(notices.length).toBe(1);
    await m.flush();
    expect(await vault.read('a.md')).toBe('>one three');
  });

  it('follows renames and keeps CRLF line endings', async () => {
    const { docs, vault } = await setup({ 'a.md': 'l1\r\nl2' });
    const m = docs.acquire('a.md');
    await m.loaded;
    const renamed: string[] = [];
    m.peers.add({ ...peer(), onRename: (p) => renamed.push(p) });
    await vault.rename('a.md', 'b.md');
    expect(m.path).toBe('b.md');
    expect(renamed).toEqual(['b.md']);
    m.replace(0, 0, 'x');
    await m.flush();
    expect(await vault.read('b.md')).toBe('xl1\r\nl2');
  });
});

describe('helpers', () => {
  it('minimalChange finds the smallest replacement', () => {
    expect(minimalChange('abcdef', 'abXYef')).toEqual({ from: 2, to: 4, insert: 'XY' });
    expect(minimalChange('same', 'same')).toBeNull();
  });
  it('findSubpathOffset locates headings and blocks', () => {
    const t = '# A\ntext\n## B\nmore ^blk\n```\n# fake\n```\n### C';
    expect(findSubpathOffset(t, '#B')).toBe(t.indexOf('## B'));
    expect(findSubpathOffset(t, '#A#C')).toBe(t.indexOf('### C'));
    expect(findSubpathOffset(t, '#^blk')).toBe(t.indexOf('more'));
    expect(findSubpathOffset(t, '#fake')).toBeNull();
  });
  it('pasteText makes links from URLs over a selection and converts HTML', () => {
    expect(pasteText({ plain: 'https://x.io', html: null, selection: 'site', plainOnly: false })).toBe('[site](https://x.io)');
    expect(pasteText({ plain: 'b', html: '<b>b</b>', selection: '', plainOnly: false })).toBe('**b**');
    expect(pasteText({ plain: 'b', html: '<b>b</b>', selection: '', plainOnly: true })).toBeNull();
  });
  it('counts words with CJK and strips frontmatter', () => {
    expect(countWords("It's a test, 日本語")).toBe(6);
    expect(bodyText('---\na: 1\n---\nbody')).toBe('body');
  });
});
