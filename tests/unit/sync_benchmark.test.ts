import { describe, expect, it } from 'vitest';
import { gitAvailable, makeBareRemote, makeDevice } from './sync_testkit';

const N = 10_000;

function syntheticVault(): Record<string, string> {
  const files: Record<string, string> = {};
  for (let i = 0; i < N; i++) {
    const folder = `Area ${i % 25}/Topic ${i % 200}`;
    files[`${folder}/Note ${i}.md`] = `---\ntags: [t${i % 50}]\n---\n# Note ${i}\n\nSome text for note ${i}. [[Note ${(i * 7) % N}]]\n`;
  }
  return files;
}

const ms = (t: number) => Math.round(performance.now() - t);

describe.skipIf(!gitAvailable())('sync on a 10,000-file vault (MemoryFS, timings logged)', () => {
  it('commits, rescans without re-hashing, pushes and clones', async () => {
    const remote = makeBareRemote();
    try {
      const mac = await makeDevice('Mac', remote, syntheticVault());
      const timings: Record<string, number> = {};

      let t = performance.now();
      expect((await mac.engine.sync({ localOnly: true })).committed).toBe(N);
      timings['initial commit (hash + store 10k files)'] = ms(t);

      const shim = mac.engine.shim;
      const reads0 = shim.counters.workRead;
      t = performance.now();
      expect((await mac.engine.sync({ localOnly: true })).committed).toBe(0);
      timings['no-op scan'] = ms(t);
      const noopReads = shim.counters.workRead - reads0;

      for (let i = 0; i < 20; i++) await mac.write(`Area ${i % 25}/Topic ${i % 200}/Note ${i}.md`, `edited ${i}\n`);
      const reads1 = shim.counters.workRead;
      t = performance.now();
      expect((await mac.engine.sync({ localOnly: true })).committed).toBe(20);
      timings['scan + commit after 20 edits'] = ms(t);
      const editReads = shim.counters.workRead - reads1;

      t = performance.now();
      const pushed = await mac.engine.sync();
      timings['push 10k files over smart HTTP'] = ms(t);
      expect(pushed.pushed).toBe(true);

      const phone = await makeDevice('Phone', remote);
      t = performance.now();
      const cloned = await phone.engine.sync();
      timings['clone into an empty vault (fetch + write 10k files)'] = ms(t);
      expect(cloned.changedPaths.length).toBe(N);

      await mac.write('Area 1/Topic 1/Note 1.md', 'mac edit\n');
      await mac.engine.sync();
      await phone.write('Area 2/Topic 2/Note 2.md', 'phone edit\n');
      t = performance.now();
      const merged = await phone.engine.sync();
      timings['incremental sync with a merge'] = ms(t);
      expect(merged.merged).toBe(true);
      expect(merged.changedPaths).toEqual(['Area 1/Topic 1/Note 1.md']);

      console.log(`sync benchmark, ${N} files:\n${Object.entries(timings).map(([k, v]) => `  ${k}: ${v} ms`).join('\n')}\n  working-tree file reads during no-op scan: ${noopReads}; after 20 edits: ${editReads}`);
      // Unchanged files are recognized from their index stats, so a rescan reads only what changed.
      expect(noopReads).toBeLessThan(10);
      expect(editReads).toBeLessThan(60);
    } finally {
      remote.cleanup();
    }
  }, 600_000);
});
