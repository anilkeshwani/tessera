import { afterEach, describe, expect, it } from 'vitest';
import { MemoryFS } from '@/core/fs/memory';
import { createMetadataCache, packedCache } from '@/core/metadata';
import { isCurrentPack, lazyCache, PACK_FORMAT, unpack } from '@/core/metadata/packed';
import { pack } from '@/core/metadata/packWrite';
import { parseMarkdown } from '@/core/metadata/parse';
import type { FileCache, MetadataCache } from '@/core/metadata/types';
import { SettingsStore } from '@/core/settings';
import { Vault } from '@/core/vault';
import { packedToStructure, toStructure } from '@/core/search/structure';
// @ts-expect-error plain JS generator shared with the perf scripts
import { generateVault } from '../../scripts/synthetic_vault_lib.mjs';

const EDGE_NOTES: string[] = [
  '',
  'plain text only',
  [
    '---',
    'tags: [alpha, beta/gamma]',
    'aliases: Other name',
    'supports: "[[Claim A]]"',
    'related:',
    '  - "[[Rel 1|shown]]"',
    '  - "![[Rel 2#Part]]"',
    'nested: {a: "[[Deep]]"}',
    '---',
    '# Title',
    '',
    'See [[Target#Part|alias]], [[Note\\#Heading]], ![[pic.png|100]] and [md link](Some%20Note.md#Sub "t").',
    'Embed ![alt](img/a.png) and a field supports:: [[Typed]] [x](y.md).',
    'Escaped [[A\\|B]] pipe | [[  spaced  ]] [[#Self]] [[#^blk]].',
    '',
    '- [ ] open task #todo',
    '- [x] done ^item1',
    '  - [/] custom nested',
    '',
    '> [!note] Callout',
    '> body #in/callout',
    '',
    '```js',
    'code [[not a link]] #nottag',
    '```',
    '',
    '| a | b |',
    '|---|---|',
    '| 1 | 2 |',
    '',
    '$$',
    'x^2',
    '$$',
    '',
    'Paragraph with id ^para-id',
    '',
    '[^1]: Footnote text',
    '',
    '%% comment %%',
    '',
    '---',
    '',
    '<div>html</div>',
    '',
    'Setext',
    '======',
    'Ünïcödé ✓ 漢字 [[Ünïcödé note]] #標籤',
  ].join('\n'),
  // Over 64K characters, so numbers need 32 bits.
  '# Big\n\n' + Array.from({ length: 3000 }, (_, i) => `Line ${i} [[Link ${i}]] #t${i % 7} - [ ] task ${i}`).join('\n') + '\n',
];

function corpus(): string[] {
  const notes = (generateVault(300, 7) as { text: string }[]).map((n) => n.text);
  return [...EDGE_NOTES, ...notes];
}

describe('packed metadata cache', () => {
  it('round-trips every field of every note exactly, key order included', () => {
    for (const text of corpus()) {
      const parsed = structuredClone(parseMarkdown(text));
      const p = pack(parsed);
      const back = unpack(p);
      expect(back).toStrictEqual(parsed);
      expect(JSON.stringify(back)).toBe(JSON.stringify(parsed));
      const lazy = lazyCache(p);
      expect(JSON.stringify(lazy)).toBe(JSON.stringify(parsed));
      expect(lazy).toEqual(parsed);
      expect(Object.keys(lazy)).toEqual(Object.keys(parsed));
      expect(structuredClone(lazy)).toStrictEqual(parsed);
    }
  });

  it('survives structured clone, as IndexedDB and workers do', () => {
    const parsed = parseMarkdown(EDGE_NOTES[2]);
    const cloned = structuredClone(pack(parsed));
    expect(isCurrentPack(cloned)).toBe(true);
    expect(unpack(cloned)).toStrictEqual(structuredClone(parsed));
  });

  it('stores numbers in about two bytes each, large positions included', () => {
    for (const text of EDGE_NOTES.slice(2)) {
      const c = parseMarkdown(text);
      const records = c.links.length + c.embeds.length + c.headings.length + c.tags.length + c.tasks.length + c.sections.length;
      const p = pack(c);
      expect(p.b).toBeInstanceOf(Uint8Array);
      expect(p.b.length).toBeLessThan(records * 12 + 64);
      expect(unpack(p)).toStrictEqual(structuredClone(c));
    }
  });

  it('rejects plain FileCaches and packs of another layout', () => {
    const parsed = parseMarkdown(EDGE_NOTES[2]);
    expect(isCurrentPack(parsed)).toBe(false);
    const p = pack(parsed);
    p.b[0] = PACK_FORMAT + 1;
    expect(isCurrentPack(p)).toBe(false);
  });

  it('decodes each field once, on first read, and accepts writes', () => {
    const lazy = lazyCache(pack(parseMarkdown(EDGE_NOTES[2])));
    expect(Object.getOwnPropertyDescriptor(lazy, 'sections')?.get).toBeTypeOf('function');
    expect(lazy.links).toBe(lazy.links);
    const replaced: FileCache['tags'] = [];
    lazy.tags = replaced;
    expect(lazy.tags).toBe(replaced);
  });

  it('builds the same search structure as the decoded cache', () => {
    for (const text of corpus()) {
      const parsed = parseMarkdown(text);
      expect(packedToStructure(pack(parsed))).toEqual(toStructure(parsed));
    }
  });
});

describe('metadata cache views', () => {
  const open: MetadataCache[] = [];
  afterEach(() => {
    for (const m of open.splice(0)) m.dispose();
  });

  async function setup(files: Record<string, string>) {
    const fs = new MemoryFS('packed', files);
    const vault = new Vault(fs);
    await vault.load();
    const metadata = createMetadataCache(vault, new SettingsStore(fs));
    open.push(metadata);
    await metadata.start();
    return metadata;
  }

  it('answers getCache with the parsed shape and keeps recent views', async () => {
    const files: Record<string, string> = {};
    for (let i = 0; i < 100; i++) files[`n${i}.md`] = `# N${i}\n\n[[n${(i + 1) % 100}]] #t${i}\n`;
    const metadata = await setup(files);
    const first = metadata.getCache('n0.md')!;
    expect(JSON.stringify(first)).toBe(JSON.stringify(parseMarkdown(files['n0.md'])));
    expect(metadata.getCache('n0.md')).toBe(first);
    expect(packedCache(metadata, 'n0.md')).toBeDefined();
    // Reading 64 other notes pushes n0 out of the view cache; the next read builds an equal new view.
    for (let i = 1; i <= 64; i++) metadata.getCache(`n${i}.md`);
    const again = metadata.getCache('n0.md')!;
    expect(again).not.toBe(first);
    expect(again).toEqual(first);
  });

  it('hands change listeners the same view getCache returns', async () => {
    const fs = new MemoryFS('packed-change', { 'a.md': '# A' });
    const vault = new Vault(fs);
    await vault.load();
    const metadata = createMetadataCache(vault, new SettingsStore(fs));
    open.push(metadata);
    await metadata.start();
    const seen = new Promise<FileCache>((resolve) => metadata.on('changed', (_p, c) => resolve(c)));
    await vault.modify('a.md', '# A\n\n[[b]] #x');
    const c = await seen;
    expect(metadata.getCache('a.md')).toBe(c);
    expect(c.links.map((l) => l.path)).toEqual(['b']);
    expect(metadata.allTags('a.md')).toEqual(['#x']);
  });
});
