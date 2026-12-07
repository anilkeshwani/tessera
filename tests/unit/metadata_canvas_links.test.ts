// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import type { App } from '@/core/app';
import { createFileManager } from '@/core/fileManager';
import { MemoryFS } from '@/core/fs/memory';
import { createMetadataCache } from '@/core/metadata';
import { CANVAS_MARKER, MAX_CANVAS_BYTES, parseCanvas, parseSource } from '@/core/metadata/canvasLinks';
import { applyCanvasEdits } from '@/core/metadata/canvasRewrite';
import type { MetadataCache } from '@/core/metadata/types';
import { SettingsStore } from '@/core/settings';
import { Vault } from '@/core/vault';

const open: MetadataCache[] = [];
afterEach(() => {
  for (const m of open.splice(0)) m.dispose();
});

async function setup(files: Record<string, string>) {
  const fs = new MemoryFS('canvas-links', files);
  const vault = new Vault(fs);
  await vault.load();
  const metadata = createMetadataCache(vault, new SettingsStore(fs));
  open.push(metadata);
  await metadata.start();
  return { fs, vault, metadata };
}

const canvas = (nodes: unknown[]) => JSON.stringify({ nodes, edges: [] }, null, '\t');

describe('canvas link parsing', () => {
  it('reads wikilinks from text cards and file cards as embeds', () => {
    const c = parseCanvas(canvas([
      { id: 'a', type: 'text', text: 'See [[Alpha#Intro|alpha]] and [b](Beta.md) and ![[pic.png]]', x: 0, y: 0, width: 10, height: 10 },
      { id: 'b', type: 'file', file: 'notes/Gamma.md', subpath: '#Top', x: 0, y: 0, width: 10, height: 10 },
      { id: 'c', type: 'link', url: 'https://example.com', x: 0, y: 0, width: 10, height: 10 },
      { id: 'd', type: 'group', x: 0, y: 0, width: 10, height: 10 },
    ]));
    expect(c.links.map((l) => [l.path, l.subpath])).toEqual([['Alpha', '#Intro'], ['Beta.md', '']]);
    expect(c.embeds.map((l) => [l.path, l.subpath])).toEqual([['pic.png', ''], ['notes/Gamma.md', '#Top']]);
  });

  it('tolerates malformed, oddly shaped and oversized canvases', () => {
    for (const text of ['', '{', 'null', '[]', '{"nodes": 3}', '{"nodes": [null, 1, {"type": "text", "text": 5}]}']) {
      expect(parseCanvas(text).links).toEqual([]);
    }
    const big = canvas([{ id: 'a', type: 'text', text: '[[Alpha]]' + ' '.repeat(MAX_CANVAS_BYTES) }]);
    expect(parseCanvas(big).links).toEqual([]);
  });

  it('dispatches on the canvas marker', () => {
    const json = canvas([{ id: 'a', type: 'text', text: '[[Alpha]]' }]);
    expect(parseSource(CANVAS_MARKER + json).links[0].pos.start).toBe(0);
    expect(parseSource(json).links[0].pos.start).toBeGreaterThan(0);
  });
});

describe('canvas links in the metadata index', () => {
  it('lists canvases as backlink sources and keeps unresolved canvas links', async () => {
    const { metadata } = await setup({
      'Alpha.md': '# Alpha',
      'notes/Gamma.md': '',
      'Board.canvas': canvas([
        { id: 'a', type: 'text', text: 'Read [[Alpha]] then [[Missing note]]' },
        { id: 'b', type: 'file', file: 'notes/Gamma.md' },
      ]),
    });
    expect(metadata.backlinks('Alpha.md').map((b) => b.source)).toEqual(['Board.canvas']);
    expect(metadata.backlinks('notes/Gamma.md').map((b) => b.source)).toEqual(['Board.canvas']);
    expect([...(metadata.resolvedLinks.get('Board.canvas')?.keys() ?? [])].sort()).toEqual(['Alpha.md', 'notes/Gamma.md']);
    expect([...(metadata.unresolvedLinks.get('Board.canvas')?.keys() ?? [])]).toEqual(['Missing note']);
  });

  it('reindexes a canvas when it changes', async () => {
    const { vault, metadata } = await setup({ 'Alpha.md': '', 'Beta.md': '', 'Board.canvas': canvas([{ id: 'a', type: 'text', text: '[[Alpha]]' }]) });
    const resolved = new Promise<void>((r) => {
      const off = metadata.on('resolved', () => {
        if (metadata.backlinks('Beta.md').length) {
          off();
          r();
        }
      });
    });
    await vault.modify('Board.canvas', canvas([{ id: 'a', type: 'text', text: '[[Beta]]' }]));
    await resolved;
    expect(metadata.backlinks('Alpha.md')).toEqual([]);
    expect(metadata.backlinks('Beta.md').map((b) => b.source)).toEqual(['Board.canvas']);
  });
});

describe('canvas links on rename', () => {
  it('rewrites card text links and file card paths and keeps the JSON formatting', async () => {
    const fs = new MemoryFS('canvas-rename', {
      'Alpha.md': '',
      'Board.canvas': canvas([
        { id: 'a', type: 'text', text: 'Read [[Alpha#Intro|first]] and "[[Other]]"', x: 0, y: 0, width: 10, height: 10 },
        { id: 'b', type: 'file', file: 'Alpha.md', x: 20, y: 0, width: 10, height: 10 },
      ]) + '\n',
      'Other.md': '',
    });
    const vault = new Vault(fs);
    await vault.load();
    const settings = new SettingsStore(fs);
    const metadata = createMetadataCache(vault, settings);
    open.push(metadata);
    await metadata.start();
    const ui = { confirm: async () => true } as unknown as App['ui'];
    const files = createFileManager({ vault, metadata, settings, ui });
    expect(await files.rename('Alpha.md', 'notes/Beta.md')).toBe(1);
    const text = await vault.read('Board.canvas');
    expect(text).toBe(canvas([
      { id: 'a', type: 'text', text: 'Read [[Beta#Intro|first]] and "[[Other]]"', x: 0, y: 0, width: 10, height: 10 },
      { id: 'b', type: 'file', file: 'notes/Beta.md', x: 20, y: 0, width: 10, height: 10 },
    ]) + '\n');
  });

  it('saves pending canvas edits before rewriting so the rewrite is not reverted', async () => {
    const fs = new MemoryFS('canvas-flush', {
      'Alpha.md': '',
      'Board.canvas': canvas([{ id: 'a', type: 'text', text: 'Old [[Alpha]]', x: 0, y: 0, width: 10, height: 10 }]),
    });
    const vault = new Vault(fs);
    await vault.load();
    const settings = new SettingsStore(fs);
    const metadata = createMetadataCache(vault, settings);
    open.push(metadata);
    await metadata.start();
    const edited = canvas([{ id: 'a', type: 'text', text: 'Edited [[Alpha]]', x: 0, y: 0, width: 10, height: 10 }]);
    // Stands in for an open canvas editor with an unsaved edit.
    const onFlush = (e: Event) => (e as CustomEvent<Promise<unknown>[]>).detail.push(vault.modify('Board.canvas', edited));
    window.addEventListener('tessera:flush', onFlush);
    try {
      const ui = { confirm: async () => true } as unknown as App['ui'];
      const files = createFileManager({ vault, metadata, settings, ui });
      expect(await files.rename('Alpha.md', 'Beta.md')).toBe(1);
    } finally {
      window.removeEventListener('tessera:flush', onFlush);
    }
    expect(JSON.parse(await vault.read('Board.canvas')).nodes[0].text).toBe('Edited [[Beta]]');
  });

  it('rewrites card links once and leaves code untouched', () => {
    const ref = { path: 'a/x', subpath: '', original: '[[a/x]]', embed: false, markdown: false, pos: { start: 0, end: 0, line: 0 } };
    const text = canvas([{ id: 'a', type: 'text', text: '[[a/x]] `[[a/x]]` [[b/x]]', x: 0, y: 0, width: 10, height: 10 }]);
    const out = applyCanvasEdits(text, [
      { ref, from: '[[a/x]]', to: '[[b/x]]' },
      { ref: { ...ref, path: 'b/x', original: '[[b/x]]' }, from: '[[b/x]]', to: '[[c/x]]' },
    ]);
    expect(JSON.parse(out).nodes[0].text).toBe('[[b/x]] `[[a/x]]` [[c/x]]');
  });

  it('keeps compact canvases compact and rejects malformed ones', () => {
    const ref = { path: 'A.md', subpath: '', original: 'A.md', embed: true, markdown: false, pos: { start: 0, end: 0, line: 0 } };
    const compact = JSON.stringify({ nodes: [{ id: 'a', type: 'file', file: 'A.md' }], edges: [] });
    expect(applyCanvasEdits(compact, [{ ref, from: 'A.md', to: 'B.md' }])).toBe(compact.replace('A.md', 'B.md'));
    expect(() => applyCanvasEdits('{ nope', [{ ref, from: 'A.md', to: 'B.md' }])).toThrow(/not valid JSON Canvas/);
  });
});
