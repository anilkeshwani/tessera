import type { BaseDataSource, FileRecord, RawLink } from '@/features/bases/engine/source';

export interface TestNote {
  path: string;
  fm?: Record<string, unknown>;
  tags?: string[];
  links?: string[];
  size?: number;
  ctime?: number;
  mtime?: number;
}

export function makeSource(notes: TestNote[], types: Record<string, string> = {}): BaseDataSource {
  const recs = new Map<string, FileRecord>();
  const byPath = new Map<string, TestNote>();
  for (const n of notes) {
    const name = n.path.slice(n.path.lastIndexOf('/') + 1);
    const dot = name.lastIndexOf('.');
    recs.set(n.path, {
      path: n.path,
      name,
      basename: dot > 0 ? name.slice(0, dot) : name,
      folder: n.path.includes('/') ? n.path.slice(0, n.path.lastIndexOf('/')) : '',
      ext: dot > 0 ? name.slice(dot + 1).toLowerCase() : '',
      size: n.size ?? 100,
      ctime: n.ctime ?? Date.UTC(2024, 0, 1),
      mtime: n.mtime ?? Date.UTC(2024, 0, 2),
    });
    byPath.set(n.path, n);
  }
  const resolve = (text: string): string | null => {
    if (recs.has(text)) return text;
    if (recs.has(text + '.md')) return text + '.md';
    for (const p of recs.keys()) if (p.endsWith('/' + text + '.md') || p.endsWith('/' + text)) return p;
    return null;
  };
  const rawLinks = (p: string): RawLink[] => (byPath.get(p)?.links ?? []).map((l) => ({ path: l }));
  return {
    files: () => [...recs.values()],
    record: (p) => recs.get(p),
    frontmatter: (p) => byPath.get(p)?.fm,
    tags: (p) => byPath.get(p)?.tags ?? [],
    links: rawLinks,
    embeds: () => [],
    linkTargets: (p) => rawLinks(p).map((l) => resolve(l.path)).filter((x): x is string => !!x),
    backlinks: (p) => notes.filter((n) => (n.links ?? []).some((l) => resolve(l) === p)).map((n) => n.path),
    resolve,
    propertyType: (n) => types[n],
  };
}
