import { G_EMBEDS, G_HEADINGS, G_LINKS, G_SECTIONS, G_TAGS, G_TASKS, H_COUNTS, SECTION_TYPES, SIZE, groupStart, nums, walk, type Nums, type PackedCache } from './packed';
import type { SectionType } from './types';

// Readers only the search structure feed needs, kept out of `packed.ts` so they load with that feed after startup.

export function packedCounts(p: PackedCache): { links: number; embeds: number; headings: number; tags: number; tasks: number; sections: number } {
  const n = nums(p);
  return {
    links: n[H_COUNTS + G_LINKS], embeds: n[H_COUNTS + G_EMBEDS], headings: n[H_COUNTS + G_HEADINGS],
    tags: n[H_COUNTS + G_TAGS], tasks: n[H_COUNTS + G_TASKS], sections: n[H_COUNTS + G_SECTIONS],
  };
}

/** Calls `fn` per section with its type and range; no objects are built. */
export function forEachSection(p: PackedCache, fn: (type: SectionType, start: number, end: number) => void): void {
  const n = nums(p);
  let k = groupStart(n, G_SECTIONS);
  for (let i = 0; i < n[H_COUNTS + G_SECTIONS]; i++, k += SIZE[G_SECTIONS]) fn(SECTION_TYPES[n[k + 3]], n[k], n[k + 1]);
}

/** Calls `fn` per group record with the decoded numbers and the record's offset; for heading starts and task ranges. */
export function forEachRecord(p: PackedCache, group: 'headings' | 'tasks' | 'tags', fn: (n: Nums, k: number) => void): void {
  const g = group === 'headings' ? G_HEADINGS : group === 'tasks' ? G_TASKS : G_TAGS;
  const n = nums(p);
  let k = groupStart(n, g);
  for (let i = 0; i < n[H_COUNTS + g]; i++, k += SIZE[g]) fn(n, k);
}

/** Task statuses in order; the status length sits at record offset 3. */
export function taskStatuses(p: PackedCache): string[] {
  const out: string[] = [];
  walk(p, G_TASKS, (k, read) => {
    out.push(read(nums(p)[k + 3]));
    read(nums(p)[k + 4]);
  });
  return out;
}
