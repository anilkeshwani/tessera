import { afterEach, describe, expect, it } from 'vitest';
import { MemoryFS } from '@/core/fs/memory';
import { createMetadataCache } from '@/core/metadata';
import type { MetadataCache } from '@/core/metadata/types';
import { createSearchEngine } from '@/core/search';
import type { SearchEngine } from '@/core/search/types';
import { SettingsStore } from '@/core/settings';
import { Vault } from '@/core/vault';

const FILES: Record<string, string> = {
  'Books/Dune.md': '---\nauthor:\n  name: Frank Herbert\n  born: 1920\nmeta:\n  review:\n    status: Done\n---\nSand.',
  'Books/Emma.md': '---\nAuthor:\n  Name: Jane Austen\n  born: 1775\n---\nTea.',
  'Books/Flat.md': '---\nauthor: Someone\nv1.2: literal\n---\nNo nesting.',
  'Books/List.md': '---\nitems:\n  - title: First\n  - title: Second\n---\nList.',
};

const open: { metadata: MetadataCache; engine: SearchEngine }[] = [];
afterEach(() => {
  for (const o of open.splice(0)) {
    o.metadata.dispose();
    (o.engine as unknown as { dispose(): void }).dispose();
  }
});

async function paths(q: string): Promise<string[]> {
  const fs = new MemoryFS('nested', FILES);
  const vault = new Vault(fs);
  await vault.load();
  const settings = new SettingsStore(fs);
  const metadata = createMetadataCache(vault, settings);
  const engine = createSearchEngine(vault, metadata, settings);
  open.push({ metadata, engine });
  await metadata.start();
  return (await engine.search(q, { sort: 'name-asc' })).map((r) => r.path);
}

describe('nested property queries', () => {
  it('finds a nested key by dot path, ignoring case', async () => {
    expect(await paths('[author.name]')).toEqual(['Books/Dune.md', 'Books/Emma.md']);
  });

  it('matches the value of a nested key', async () => {
    expect(await paths('[author.name:herbert]')).toEqual(['Books/Dune.md']);
    expect(await paths('[author.born:<1800]')).toEqual(['Books/Emma.md']);
    expect(await paths('[meta.review.status:done]')).toEqual(['Books/Dune.md']);
  });

  it('indexes lists and honors escaped dots', async () => {
    expect(await paths('[items.1.title:second]')).toEqual(['Books/List.md']);
    expect(await paths('[v1\\.2:literal]')).toEqual(['Books/Flat.md']);
  });

  it('does not match a path that runs into a scalar', async () => {
    expect(await paths('[author.name.first]')).toEqual([]);
  });
});
