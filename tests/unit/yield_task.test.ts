import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryFS } from '@/core/fs/memory';
import { createMetadataCache } from '@/core/metadata';
import { SettingsStore } from '@/core/settings';
import { Vault } from '@/core/vault';
import { yieldTask } from '@/core/yieldTask';

// Browsers have no setImmediate; without it yieldTask takes the message-channel path that Electron uses.
beforeEach(() => {
  vi.stubGlobal('setImmediate', undefined);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('yieldTask', () => {
  // Hidden Chromium windows run timers about once per second, so a timer-paced yield turns a 1 s index into 40 s.
  it('resolves without a timer firing', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval'] });
    let done = false;
    const p = yieldTask().then(() => (done = true));
    await p;
    expect(done).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('lets the initial metadata index finish while timers never fire', async () => {
    const files: Record<string, string> = {};
    for (let i = 0; i < 50; i++) files[`n${i}.md`] = `# Note ${i}\n[[n${(i + 1) % 50}]] #tag${i % 7}\n- [ ] task ${i}\n`;
    // A clock that jumps 20 ms per read makes every slice check yield.
    let clock = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => (clock += 20));
    const fs = new MemoryFS('yield', files);
    const vault = new Vault(fs);
    await vault.load();
    const settings = new SettingsStore(fs);
    const metadata = createMetadataCache(vault, settings);
    vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval'] });
    try {
      await metadata.start();
      expect(metadata.resolvedLinks.get('n0.md')?.get('n1.md')).toBe(1);
    } finally {
      metadata.dispose();
    }
  }, 5000);
});
