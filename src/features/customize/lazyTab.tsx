import { lazy, Suspense, type Component } from 'solid-js';
import type { App } from '@/core/app';

/** Settings tabs load on first open, so their code stays out of the startup bundle. */
export function lazyTab(app: App, load: () => Promise<{ default: Component<{ app: App }> }>) {
  const C = lazy(load);
  return () => (
    <Suspense fallback={<div class="settings-loading" />}>
      <C app={app} />
    </Suspense>
  );
}
