import type { Leaf } from '@/ui/api';

/** What the commands for F7 and Shift+F7 call on the diff tab that has focus. */
export interface DiffNav {
  change(dir: 1 | -1): void;
}

const navs = new WeakMap<Leaf, DiffNav>();

/** Registers a diff tab for the next and previous change commands. Returns the unregister function. */
export function registerDiffNav(leaf: Leaf, nav: DiffNav): () => void {
  navs.set(leaf, nav);
  return () => {
    if (navs.get(leaf) === nav) navs.delete(leaf);
  };
}

export const diffNavFor = (leaf: Leaf | null): DiffNav | undefined => (leaf ? navs.get(leaf) : undefined);
