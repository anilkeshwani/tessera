import type { App } from '@/core/app';
import { dirname } from '@/core/path';
import { propertyTypes } from '@/core/metadata/propertyTypes';
import type { LinkRef } from '@/core/metadata/types';
import type { BaseDataSource, FileRecord, RawLink } from './engine';

const toRaw = (l: LinkRef): RawLink => ({ path: l.path, subpath: l.subpath, display: l.display });

/** Adapter over `app.vault` and `app.metadata`. Hidden folders (".trash", ".tessera") are left out. */
export function createVaultSource(app: App, readsResolved?: () => void): BaseDataSource {
  const { vault, metadata } = app;
  let types: Map<string, { type: string }> | null = null;
  let paths: Map<string, { type: string }> | null = null;
  const assigned = propertyTypes(app);
  const record = (e: { path: string; name: string; stem: string; ext: string; stat: { size: number; ctime: number; mtime: number } }): FileRecord => ({
    path: e.path,
    name: e.name,
    basename: e.stem,
    folder: dirname(e.path),
    ext: e.ext,
    size: e.stat.size,
    ctime: e.stat.ctime,
    mtime: e.stat.mtime,
  });
  return {
    files: () => {
      const out: FileRecord[] = [];
      for (const e of vault.files()) if (!e.path.startsWith('.') && !e.path.includes('/.')) out.push(record(e));
      return out;
    },
    record: (p) => {
      const e = vault.get(p);
      return e && !e.isFolder ? record(e) : undefined;
    },
    frontmatter: (p) => metadata.getCache(p)?.frontmatter,
    tags: (p) => (metadata.getCache(p) ? metadata.allTags(p) : []),
    links: (p) => { readsResolved?.(); return (metadata.getCache(p)?.links ?? []).map(toRaw); },
    embeds: (p) => { readsResolved?.(); return (metadata.getCache(p)?.embeds ?? []).map(toRaw); },
    linkTargets: (p) => { readsResolved?.(); return metadata.resolvedLinks.get(p)?.keys() ?? []; },
    backlinks: (p) => { readsResolved?.(); return metadata.backlinks(p).map((b) => b.source); },
    resolve: (text, from) => { readsResolved?.(); return metadata.resolve(text, from); },
    // A type assigned in the properties editor wins over the one inferred from values.
    propertyType: (name) => assigned.get(name) ?? (types ??= metadata.propertyNames()).get(name)?.type ?? (paths ??= metadata.propertyPaths?.() ?? new Map()).get(name)?.type,
  };
}
