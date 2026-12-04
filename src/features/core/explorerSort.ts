import type { VaultEntry } from '@/core/vault';

export type SortKey = 'manual' | 'name-asc' | 'name-desc' | 'mtime-desc' | 'mtime-asc' | 'ctime-desc' | 'ctime-asc';

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

export function sorter(key: SortKey, title?: (path: string) => string | undefined): (a: VaultEntry, b: VaultEntry) => number {
  if (key === 'manual') title = undefined;
  const direction = key.endsWith('desc') ? -1 : 1;
  const byName = key === 'manual' || key.startsWith('name');
  const field = key.startsWith('mtime') ? 'mtime' : 'ctime';
  return (a, b) => {
    if (a.isFolder !== b.isFolder) return a.isFolder ? -1 : 1;
    if (a.isFolder) return collator.compare(a.name, b.name);
    return direction * (byName
      ? (title ? collator.compare(title(a.path) ?? a.name, title(b.path) ?? b.name) : 0) || collator.compare(a.name, b.name)
      : a.stat[field] - b.stat[field]);
  };
}
