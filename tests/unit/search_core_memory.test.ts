import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
// @ts-expect-error plain ESM helper shared with the e2e perf spec, no type declarations
import { generateVault } from '../../scripts/synthetic_vault_lib.mjs';
import { SearchCore } from '@/core/search/core';

setFlagsFromString('--expose-gc');
const gc = runInNewContext('gc') as () => void;

function heapUsed(): number {
  for (let i = 0; i < 3; i++) gc();
  return process.memoryUsage().heapUsed;
}

/** Flat strings, as postMessage delivers them; slices or ropes of a shared buffer would distort the heap. */
function syntheticItems(): { path: string; mtime: number; ctime: number; text: string }[] {
  const files = generateVault(10_000, 7) as { path: string; text: string }[];
  return structuredClone(files.map((f, i) => ({ path: f.path, mtime: i, ctime: i, text: f.text })));
}

describe('search core memory', () => {
  it('keeps one copy of each note text plus a compact word index on a 10,000-note vault', () => {
    const base = heapUsed();
    const items = syntheticItems();
    const chars = items.reduce((n, f) => n + f.text.length, 0);
    const core = new SearchCore();
    core.set(items);
    items.length = 0;
    const afterSet = heapUsed() - base;
    const t0 = performance.now();
    const res = core.run('lorem');
    const ms = performance.now() - t0;
    const t1 = performance.now();
    core.run('Lorem ipsum', { matchCase: true });
    core.run('zyzzyvaquux');
    const ms2 = performance.now() - t1;
    const afterQuery = heapUsed() - base;
    const mb = (n: number) => (n / 1048576).toFixed(1);
    console.log(
      `search memory: ${mb(chars)} MB of text, index ${mb(afterSet)} MB after set, ${mb(afterQuery)} MB after queries; ` +
        `"lorem" ${ms.toFixed(1)} ms, two more queries ${ms2.toFixed(1)} ms`,
    );
    expect(res.length).toBe(500);
    // One one-byte copy of the folded text, per-doc bookkeeping and the postings; a second copy would double it.
    expect(afterSet).toBeLessThan(chars * 1.5);
    expect(afterQuery).toBeLessThan(chars * 1.5);
    expect(core.size).toBe(10_000);
  });
});
