import { joinPath, normalizePath } from '@/core/path';

export interface ImportItem {
  /** Path relative to the picked folder's parent, as `webkitRelativePath` reports it. */
  relativePath: string;
}

export interface PlannedImport<T extends ImportItem> {
  item: T;
  target: string;
}

/** True when a path has a segment that starts with a dot (".git", ".obsidian", ".DS_Store"). */
export function isHiddenPath(path: string): boolean {
  return path.split('/').some((s) => s.startsWith('.'));
}

/**
 * Maps picked files to vault paths below `destination`, keeping folders. Hidden files are skipped.
 * A name that already exists, or that an earlier item claimed, gets " 1", " 2" and so on before the extension.
 */
export function planImport<T extends ImportItem>(items: T[], destination: string, exists: (path: string) => boolean): { planned: PlannedImport<T>[]; skipped: number } {
  const claimed = new Set<string>();
  const planned: PlannedImport<T>[] = [];
  let skipped = 0;
  const taken = (p: string) => exists(p) || claimed.has(p.toLowerCase());
  for (const item of items) {
    const rel = normalizePath(item.relativePath);
    if (!rel || isHiddenPath(rel)) {
      skipped++;
      continue;
    }
    let target = joinPath(destination, rel);
    if (taken(target)) {
      const dot = target.lastIndexOf('.');
      const slash = target.lastIndexOf('/');
      const hasExt = dot > slash + 1;
      const base = hasExt ? target.slice(0, dot) : target;
      const ext = hasExt ? target.slice(dot) : '';
      for (let i = 1; ; i++) {
        const candidate = `${base} ${i}${ext}`;
        if (!taken(candidate)) {
          target = candidate;
          break;
        }
      }
    }
    claimed.add(target.toLowerCase());
    planned.push({ item, target });
  }
  return { planned, skipped };
}
