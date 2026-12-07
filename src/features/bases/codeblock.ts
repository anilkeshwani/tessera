import type { App } from '@/core/app';
import { trackBoardPaths } from './boardPaths';

type CodeBlockModule = {
  registerCodeBlockProcessor?: (lang: string, fn: (source: string, el: HTMLElement, ctx: { app: App; sourcePath: string; addCleanup(fn: () => void): void }) => void | Promise<void>) => () => void;
};

// Globs resolve at build time and yield nothing when the module is absent, so a missing editor
// export skips the registration instead of breaking the build.
const editorModules = import.meta.glob('/src/editor/index.ts');
const registryModules = import.meta.glob('/src/editor/render/registry.ts');

async function register(app: App): Promise<(() => void) | null> {
  for (const loader of [...Object.values(editorModules), ...Object.values(registryModules)]) {
    try {
      const mod = (await loader()) as CodeBlockModule;
      if (typeof mod.registerCodeBlockProcessor === 'function') {
        return mod.registerCodeBlockProcessor('base', async (source, el, ctx) => {
          el.classList.add('bs-codeblock');
          // The embed renderer and the Bases engine load when the first base block renders.
          const { renderBaseEmbed } = await import('./embed');
          ctx.addCleanup(renderBaseEmbed(ctx.app ?? app, el, { source, sourcePath: ctx.sourcePath }));
        });
      }
    } catch (e) {
      console.warn('bases: could not load the editor module', e);
    }
  }
  return null;
}

/** Registers the ```base block processor. The returned function removes it, even when the editor loads late. */
export function registerBaseCodeBlock(app: App): () => void {
  const stopTracking = trackBoardPaths(app);
  let disposed = false;
  let off: (() => void) | null = null;
  void register(app).then((o) => {
    if (!o) return;
    if (disposed) o();
    else off = o;
  });
  return () => {
    disposed = true;
    stopTracking();
    off?.();
    off = null;
  };
}
