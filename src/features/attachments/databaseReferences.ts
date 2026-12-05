import { dirname } from '@/core/path';
import { yieldTask } from '@/core/yieldTask';
import type { VaultEntry } from '@/core/vault';
import { compileExpression } from '@/features/bases/engine/compile';
import { parseBase } from '@/features/bases/engine/baseFile';
import { compileFilter } from '@/features/bases/engine/evaluate';
import { Env, Scope } from '@/features/bases/engine/env';
import type { BaseDataSource, FileRecord } from '@/features/bases/engine/source';
import { FileValue, LinkValue, Special, type Value } from '@/features/bases/engine/values';
import type { ScanApp } from './scanner';

const record = (entry: VaultEntry): FileRecord => ({ path: entry.path, name: entry.name, basename: entry.stem, folder: dirname(entry.path), ext: entry.ext, ...entry.stat });

export async function databaseReferences(
  app: ScanApp, path: string, definitions: string[],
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
    resolve: (target, from) => app.metadata.resolve(target, from),
    propertyType: (name) => (types ??= app.metadata.propertyNames()).get(name)?.type,
  };
  const inspect = (value: Value, row: string, context: string): void => {
    const add = (target: string) => {
      const resolved = app.metadata.resolve(target, context);
      if (resolved && resolved !== row) reference(resolved, path);
    };
    if (typeof value === 'string') add(value);
    else if (value instanceof LinkValue) { if (!value.isUrl) add(value.resolved ?? value.target); }
    else if (value instanceof FileValue) add(value.rec.path);
    else if (value instanceof Special) { if (value.kind === 'image') add(value.value); }
    else if (Array.isArray(value)) value.forEach((v) => inspect(v, row, context));
    else if (value && Object.getPrototypeOf(value) === Object.prototype) Object.values(value).forEach((v) => inspect(v, row, context));
  };
  let slice = performance.now();
  let maxSlice = 0;
  const contexts = new Set([path]);
  if (/\.base$/i.test(path)) for (const backlink of app.metadata.backlinks(path)) if (backlink.refs.some((ref) => ref.embed)) contexts.add(backlink.source);
  for (const text of definitions) {
    const definition = parseBase(text);
    if (definition.errors.length) throw new Error(definition.errors.join('; '));
    for (const context of contexts) {
      const scope = new Scope(source);
      scope.thisPath = context;
      const current = source.record(context);
      if (current) scope.thisValue = new FileValue(source, current);
      for (const [name, expression] of Object.entries(definition.formulas)) {
        const compiled = compileExpression(expression);
        if (compiled.error) throw new Error(`formula.${name}: ${compiled.error}`);
        scope.formulas.set(name, compiled);
      }
      const errors: string[] = [];
      const global = compileFilter(definition.filters, scope, errors);
      const views = definition.views.map((view) => compileFilter(view.filters, scope, errors));
      if (errors.length) throw new Error(errors.join('; '));
      for (const entry of app.vault.all()) {
        signal?.throwIfAborted();
        if (entry.isFolder) continue;
        const env = new Env(new FileValue(source, record(entry)), scope);
        if ((!global || global(env)) && (!views.length || views.some((filter) => !filter || filter(env)))) {
          for (const name of scope.formulas.keys()) inspect(env.formula(name), entry.path, context);
        }
        if (scope.errors.size) throw new Error([...scope.errors].join('; '));
        const duration = performance.now() - slice;
        maxSlice = Math.max(maxSlice, duration);
        if (duration >= 4) { await yieldTask(); slice = performance.now(); }
      }
    }
  }
  return maxSlice;
}
