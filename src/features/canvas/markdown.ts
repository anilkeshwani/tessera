import type { App } from '@/core/app';

export type RenderMarkdown = (app: App, text: string, sourcePath: string, container: HTMLElement, opts?: Record<string, unknown>) => unknown;

/**
 * Lazily finds `renderMarkdown` from the editor module. `import.meta.glob` resolves to an empty
 * object when the module does not exist, and throws outside Vite, so both cases fall back to text.
 */
export function createMarkdownLoader(): () => Promise<RenderMarkdown | null> {
  let pending: Promise<RenderMarkdown | null> | null = null;
  return () =>
    (pending ??= (async () => {
      try {
        const mods = import.meta.glob('/src/editor/index.{ts,tsx}');
        const load = Object.values(mods)[0];
        if (!load) return null;
        const mod = (await load()) as { renderMarkdown?: RenderMarkdown };
        return typeof mod.renderMarkdown === 'function' ? mod.renderMarkdown : null;
      } catch {
        return null;
      }
    })());
}

function plainText(text: string, el: HTMLElement): void {
  el.replaceChildren();
  const div = document.createElement('div');
  div.className = 'cv-plain';
  div.textContent = text;
  el.append(div);
}

/** Renders Markdown into `el` and returns a cleanup function. Falls back to plain text. */
export async function renderInto(
  app: App,
  load: () => Promise<RenderMarkdown | null>,
  text: string,
  sourcePath: string,
  el: HTMLElement,
): Promise<() => void> {
  const render = await load();
  if (!render) {
    plainText(text, el);
    return () => {};
  }
  el.replaceChildren();
  try {
    let res = render(app, text, sourcePath, el, { source: 'canvas' });
    if (res && typeof (res as Promise<unknown>).then === 'function') res = await res;
    if (typeof res === 'function') return res as () => void;
    const obj = res as { destroy?: () => void; unload?: () => void; dispose?: () => void } | null;
    return () => {
      obj?.destroy?.();
      obj?.unload?.();
      obj?.dispose?.();
    };
  } catch (err) {
    console.warn('canvas: Markdown rendering failed', err);
    plainText(text, el);
    return () => {};
  }
}
