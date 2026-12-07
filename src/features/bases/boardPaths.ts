import type { App } from '@/core/app';

const resolvers = new WeakMap<App, (path: string) => string | null>();

export function trackBoardPaths(app: App): () => void {
  if (resolvers.has(app)) return () => {};
  const renamed = new Map<string, string>();
  const off = app.vault.on('rename', (entry, old) => {
    if (entry.isFolder) return;
    renamed.delete(entry.path);
    renamed.set(old, entry.path);
    if (renamed.size > 20_000) renamed.delete(renamed.keys().next().value!);
  });
  resolvers.set(app, (path) => {
    const origin = path;
    while (!app.vault.get(path)) {
      const next = renamed.get(path);
      if (!next || next === origin) return null;
      path = next;
    }
    return path;
  });
  return () => { off(); resolvers.delete(app); };
}

export function resolveBoardPath(app: App, path: string): string | null {
  return resolvers.get(app)?.(path) ?? app.vault.get(path)?.path ?? null;
}
