import { afterEach, describe, expect, it, vi } from 'vitest';
import type { App } from '@/core/app';
import { createFileManager } from '@/core/fileManager';
import { MemoryFS } from '@/core/fs/memory';
import { createMetadataCache, metadataIdle } from '@/core/metadata';
import { normalizeLinkType } from '@/core/metadata/linkTypes';
import { parseMarkdown } from '@/core/metadata/parse';
import type { MetadataCache } from '@/core/metadata/types';
import { SettingsStore } from '@/core/settings';
import { Vault } from '@/core/vault';

/** [path, type or null] per link. */
const typed = (t: string) => parseMarkdown(t).links.map((l) => [l.path, l.type ?? null]);

describe('typed links: inline fields', () => {
  it('types a link after "key::" at the start of a line, lowercased', () => {
    expect(typed('Supports:: [[Claim]]')).toEqual([['Claim', 'supports']]);
    expect(typed('related to:: [[A]]')).toEqual([['A', 'related to']]);
    expect(typed('is-a_kind 2::  [[A]]')).toEqual([['A', 'is-a_kind 2']]);
  });

  it('keeps the link span and original text to the link itself', () => {
    const [l] = parseMarkdown('supports:: [[Claim|the claim]]').links;
    expect(l.original).toBe('[[Claim|the claim]]');
    expect(l.pos).toEqual({ start: 11, end: 30, line: 0 });
    expect(l.display).toBe('the claim');
  });

  it('types several links after one key', () => {
    expect(typed('supports:: [[A]], [[B]] [[C#H]]')).toEqual([['A', 'supports'], ['B', 'supports'], ['C', 'supports']]);
    expect(typed('cites:: [paper](Paper.md), [[B]]')).toEqual([['Paper.md', 'cites'], ['B', 'cites']]);
  });

  it('types links inside bracketed and parenthesized fields', () => {
    expect(typed('Claim [supports:: [[A]]] and (refutes:: [[B]], [[C]]) end [[D]]')).toEqual([
      ['A', 'supports'], ['B', 'refutes'], ['C', 'refutes'], ['D', null],
    ]);
  });

  it('works in list items, tasks, quotes, callouts and headings', () => {
    expect(typed('- supports:: [[A]]\n- [ ] blocks:: [[B]]\n> quotes:: [[C]]\n> [!note]\n> part of:: [[D]]\n## up:: [[E]]')).toEqual([
      ['A', 'supports'], ['B', 'blocks'], ['C', 'quotes'], ['D', 'part of'], ['E', 'up'],
    ]);
  });

  it('leaves links untyped when the value has other text or the key is not a field', () => {
    expect(typed('supports:: see [[A]]')).toEqual([['A', null]]);
    expect(typed('supports:: [[A]] because')).toEqual([['A', null]]);
    expect(typed('[[X]] supports:: [[A]]')).toEqual([['X', null], ['A', null]]);
    expect(typed('Note: supports:: [[A]]')).toEqual([['A', null]]);
    expect(typed('use std::vector [[A]]')).toEqual([['A', null]]);
    expect(typed('supports::[[A]]')).toEqual([['A', null]]);
    expect(typed('[supports:: [[A]]')).toEqual([['A', null]]);
    expect(typed('plain [[A]] and [b](B.md)')).toEqual([['A', null], ['B.md', null]]);
  });

  it('types only the links inside the brackets', () => {
    expect(typed('[supports:: [[A]]] [[B]]')).toEqual([['A', 'supports'], ['B', null]]);
  });

  it('ignores fields in code blocks, inline code, comments and math', () => {
    expect(typed('```\nsupports:: [[A]]\n```\n`supports:: [[B]]`\n%% supports:: [[C]] %%\n$x$ ok')).toEqual([]);
    expect(typed('text `x` supports:: [[A]]')).toEqual([['A', null]]);
    expect(typed('    supports:: [[A]]')).toEqual([]);
  });

  it('does not type embeds', () => {
    const c = parseMarkdown('shows:: ![[pic.png]]');
    expect(c.embeds.map((e) => e.type ?? null)).toEqual([null]);
  });

  it('omits the type field on untyped links', () => {
    const [l] = parseMarkdown('[[A]]').links;
    expect('type' in l).toBe(false);
  });
});

describe('typed links: frontmatter', () => {
  it('types a property whose value is a link or a list of links', () => {
    const c = parseMarkdown('---\nSupports: "[[A]]"\nrefutes:\n  - "[[B]]"\n  - "[[C|c]]"\n---\n');
    expect(c.links.map((l) => [l.path, l.type ?? null, l.frontmatterKey])).toEqual([
      ['A', 'supports', 'Supports'], ['B', 'refutes', 'refutes'], ['C', 'refutes', 'refutes'],
    ]);
  });

  it('leaves links in prose values, nested objects and invalid names untyped', () => {
    const c = parseMarkdown('---\nnote: "see [[A]]"\nmeta:\n  up: "[[B]]"\n"a.b": "[[C]]"\ncover: "![[pic.png]]"\n---\n');
    expect(c.links.map((l) => [l.path, l.type ?? null])).toEqual([['A', null], ['B', null], ['C', null], ['pic.png', null]]);
  });
});

describe('typed links: names', () => {
  it('normalizes names and rejects invalid ones', () => {
    expect(normalizeLinkType('  Part   Of ')).toBe('part of');
    expect(normalizeLinkType('')).toBeNull();
    expect(normalizeLinkType('a.b')).toBeNull();
    expect(normalizeLinkType('x'.repeat(65))).toBeNull();
  });
});

const open: MetadataCache[] = [];
afterEach(() => {
  for (const m of open.splice(0)) m.dispose();
});

async function setup(initial: Record<string, string>) {
  const fs = new MemoryFS('typed', initial);
  const vault = new Vault(fs);
  await vault.load();
  const settings = new SettingsStore(fs);
  const metadata = createMetadataCache(vault, settings);
  open.push(metadata);
  await metadata.start();
  const ui = { confirm: vi.fn(async () => true) } as unknown as App['ui'];
  const files = createFileManager({ vault, metadata, settings, ui });
  return { vault, metadata, files };
}

describe('typed links: index and rename', () => {
  it('reports the type on backlinks', async () => {
    const { metadata } = await setup({ 'Claim.md': '', 'src.md': '---\nrefutes: "[[Claim]]"\n---\nsupports:: [[Claim]]\n[[Claim]]' });
    const refs = metadata.backlinks('Claim.md')[0].refs;
    expect(refs.map((r) => r.type ?? null).sort()).toEqual([null, 'refutes', 'supports']);
  });

  it('keeps the field key when the target is renamed', async () => {
    const { vault, files, metadata } = await setup({
      'Old.md': '',
      'src.md': '---\nsupports: "[[Old]]"\n---\nsupports:: [[Old]], [[Old#H|alias]]\nText [refutes:: [[Old]]] (part of:: [o](Old.md))',
    });
    await files.rename('Old.md', 'New.md');
    expect(await vault.read('src.md')).toBe(
      '---\nsupports: "[[New]]"\n---\nsupports:: [[New]], [[New#H|alias]]\nText [refutes:: [[New]]] (part of:: [o](New.md))',
    );
    await metadataIdle(metadata);
    const refs = metadata.backlinks('New.md')[0]?.refs ?? [];
    expect(refs.map((r) => r.type).sort()).toEqual(['part of', 'refutes', 'supports', 'supports', 'supports']);
  });
});
