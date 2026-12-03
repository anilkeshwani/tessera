import type { VaultEntry } from '@/core/vault';

export type SortKey = 'manual' | 'name-asc' | 'name-desc' | 'mtime-desc' | 'mtime-asc' | 'ctime-desc' | 'ctime-asc';

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

export function sorter(key: SortKey): (a: VaultEntry, b: VaultEntry) => number {
  return (a, b) => {
    if (a.isFolder !== b.isFolder) return a.isFolder ? -1 : 1;
    // Folders always sort by name; time sorts apply to files.
    if (a.isFolder || key === 'manual' || key.startsWith('name')) {
      const c = collator.compare(a.name, b.name);
      return key === 'name-desc' && !a.isFolder ? -c : c;
    }
    const field = key.startsWith('mtime') ? 'mtime' : 'ctime';
    const d = a.stat[field] - b.stat[field];
    return key.endsWith('desc') ? -d : d;
  };
}
