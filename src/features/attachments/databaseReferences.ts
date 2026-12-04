import { dirname } from '@/core/path';
import { yieldTask } from '@/core/yieldTask';
import type { VaultEntry } from '@/core/vault';
import { compileExpression } from '@/features/bases/engine/compile';
import { Env, Scope } from '@/features/bases/engine/env';
import type { BaseDataSource, FileRecord } from '@/features/bases/engine/source';
import { FileValue, LinkValue, Special, type Value } from '@/features/bases/engine/values';
import type { ScanApp } from './scanner';

const record = (entry: VaultEntry): FileRecord => ({ path: entry.path, name: entry.name, basename: entry.stem, folder: dirname(entry.path), ext: entry.ext, ...entry.stat });

export async function databaseReferences(
  app: ScanApp, path: string, definitions: Record<string, string>[],
  reference: (target: string, from: string) => void, signal?: AbortSignal,
): Promise<number> {
  let types: ReturnType<ScanApp['metadata']['propertyNames']> | undefined;
  const source: BaseDataSource = {
    files: () => app.vault.files().map(record),
    record: (p) => { const entry = app.vault.get(p); return entry && !entry.isFolder ? record(entry) : undefined; },
    frontmatter: (p) => app.metadata.getCache(p)?.frontmatter,
    tags: (p) => app.metadata.allTags(p),
    links: (p) => app.metadata.getCache(p)?.links ?? [],
    embeds: (p) => app.metadata.getCache(p)?.embeds ?? [],
    linkTargets: (p) => app.metadata.resolvedLinks.get(p)?.keys() ?? [],
    backlinks: (p) => app.metadata.backlinks(p).map((b) => b.source),
    resolve: (target, from) => { reference(target, from); return app.metadata.resolve(target, from); },
    propertyType: (name) => (types ??= app.metadata.propertyNames()).get(name)?.type,
  };
  const inspect = (value: Value): void => {
    if (typeof value === 'string') reference(value, path);
    else if (value instanceof LinkValue) { if (!value.isUrl) reference(value.resolved ?? value.target, path); }
    else if (value instanceof FileValue) reference(value.rec.path, path);
    else if (value instanceof Special) { if (value.kind === 'image') reference(value.value, path); }
    else if (Array.isArray(value)) value.forEach(inspect);
    else if (value && Object.getPrototypeOf(value) === Object.prototype) Object.values(value).forEach(inspect);
  };
  let slice = performance.now();
  let maxSlice = 0;
  for (const formulas of definitions) {
    const scope = new Scope(source);
    scope.thisPath = path;
    const current = source.record(path);
    if (current) scope.thisValue = new FileValue(source, current);
    for (const [name, expression] of Object.entries(formulas)) {
      const compiled = compileExpression(expression);
      if (compiled.error) throw new Error(`formula.${name}: ${compiled.error}`);
      scope.formulas.set(name, compiled);
    }
    for (const entry of app.vault.all()) {
      signal?.throwIfAborted();
      if (entry.isFolder) continue;
      const env = new Env(new FileValue(source, record(entry)), scope);
      for (const name of scope.formulas.keys()) inspect(env.formula(name));
      if (scope.errors.size) throw new Error([...scope.errors].join('; '));
      const duration = performance.now() - slice;
      maxSlice = Math.max(maxSlice, duration);
      if (duration >= 4) { await yieldTask(); slice = performance.now(); }
    }
  }
  return maxSlice;
}
