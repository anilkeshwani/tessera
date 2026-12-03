import { expect, it } from 'vitest';
import { buildGraph, localGraph, type GraphFile } from '@/features/graph/model';
import { budgetMs } from '../timingBudget';

function synthetic(n: number, edgesPerNode: number) {
  let seed = 42;
  const rand = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32);
  const files: GraphFile[] = [];
  for (let i = 0; i < n; i++) files.push({ path: `folder${i % 40}/Note ${i}.md`, ext: 'md', ctime: i });
  const resolved = new Map<string, Map<string, number>>();
  for (let i = 0; i < n; i++) {
    const m = new Map<string, number>();
    for (let k = 0; k < edgesPerNode; k++) {
      // Preferential attachment flavor: low indices are hubs.
      const j = Math.floor(rand() ** 2 * n);
      if (j !== i) m.set(files[j].path, 1);
    }
    resolved.set(files[i].path, m);
  }
  const unresolved = new Map<string, Map<string, number>>();
  for (let i = 0; i < n; i += 10) unresolved.set(files[i].path, new Map([[`Idea ${i % 300}`, 1]]));
  const tags = ['#a', '#b', '#c/d'];
  return { files, resolvedLinks: resolved, unresolvedLinks: unresolved, tagsOf: (p: string) => [tags[p.length % 3]] };
}

it('builds a 10,000-node, 30,000-link graph model in under 200 ms', () => {
  const src = synthetic(10_000, 3);
  buildGraph(src, { showTags: true, showAttachments: true, existingOnly: false, showOrphans: true });
  const runs: number[] = [];
  for (let r = 0; r < 5; r++) {
    const t0 = performance.now();
    const m = buildGraph(src, { showTags: true, showAttachments: true, existingOnly: false, showOrphans: false });
    runs.push(performance.now() - t0);
    expect(m.ids.length).toBeGreaterThanOrEqual(10_000);
    expect(m.linkCount).toBeGreaterThan(29_000);
  }
  const median = runs.sort((a, b) => a - b)[2];
  console.log(`graph build median ${median.toFixed(1)} ms over 5 runs`);
  expect(median).toBeLessThan(budgetMs(200));

  const full = buildGraph(src, { showTags: false, showAttachments: false, existingOnly: true, showOrphans: true });
  const t1 = performance.now();
  const local = localGraph(full, 'folder0/Note 0.md', { depth: 2, incoming: true, outgoing: true, neighborLinks: true });
  const localMs = performance.now() - t1;
  console.log(`local graph depth 2: ${local!.ids.length} nodes in ${localMs.toFixed(1)} ms`);
  expect(localMs).toBeLessThan(budgetMs(100));
});
