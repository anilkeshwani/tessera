import { afterEach, describe, expect, it, vi } from 'vitest';
import { MemoryFS } from '@/core/fs/memory';
import { createMetadataCache, metadataIdle, metadataSettled } from '@/core/metadata';
import type { ParseRequest } from '@/core/metadata/indexer.worker';
import { parseMarkdown } from '@/core/metadata/parse';
import { SettingsStore } from '@/core/settings';
import { Vault } from '@/core/vault';

const workers: FakeWorker[] = [];

class FakeWorker {
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  onerror: (() => void) | null = null;
  terminated = false;
  constructor() {
    workers.push(this);
  }
  postMessage(msg: ParseRequest) {
    queueMicrotask(() => this.onmessage?.({ data: { id: msg.id, caches: msg.texts.map(parseMarkdown) } }));
  }
  terminate() {
    this.terminated = true;
  }
}

afterEach(() => {
  workers.length = 0;
  vi.unstubAllGlobals();
});

describe('indexer worker lifetime', () => {
  it('ends the worker after the initial pass and starts a new one for later edits', async () => {
    vi.stubGlobal('Worker', FakeWorker);
    const fs = new MemoryFS('release', { 'a.md': '[[b]]', 'b.md': '# B' });
    const vault = new Vault(fs);
    await vault.load();
    const metadata = createMetadataCache(vault, new SettingsStore(fs));
    try {
      await metadata.start();
      await metadataSettled(metadata);
      expect(workers).toHaveLength(1);
      expect(workers[0].terminated).toBe(true);

      await vault.modify('b.md', '# B\n[[a]]');
      await metadataIdle(metadata);
      expect(workers).toHaveLength(2);
      expect(workers[1].terminated).toBe(false);
      expect(metadata.resolvedLinks.get('b.md')?.get('a.md')).toBe(1);
    } finally {
      metadata.dispose();
    }
    expect(workers[1].terminated).toBe(true);
  });
});
