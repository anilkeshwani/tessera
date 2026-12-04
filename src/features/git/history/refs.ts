export type RefKind = 'head' | 'local' | 'remote' | 'tag';

export interface RefChip {
  kind: RefKind;
  label: string;
}

/**
 * Turns `GitCommit.refs` ('HEAD', 'main', 'origin/main', 'tag: v1', also 'HEAD -> main') into chips.
 * A name is a remote branch when its first segment is a known remote.
 */
export function refChips(refs: readonly string[], remotes: ReadonlySet<string>): RefChip[] {
  const chips: RefChip[] = [];
  for (const raw of refs) {
    for (const part of raw.split(' -> ')) {
      const ref = part.trim();
      if (!ref) continue;
      if (ref === 'HEAD') chips.push({ kind: 'head', label: 'HEAD' });
      else if (ref.startsWith('tag: ')) chips.push({ kind: 'tag', label: ref.slice(5) });
      else if (ref.endsWith('/HEAD')) continue;
      else if (remotes.has(ref.split('/')[0]) && ref.includes('/')) chips.push({ kind: 'remote', label: ref });
      else chips.push({ kind: 'local', label: ref });
    }
  }
  const order: Record<RefKind, number> = { head: 0, local: 1, remote: 2, tag: 3 };
  return chips.sort((a, b) => order[a.kind] - order[b.kind]);
}
