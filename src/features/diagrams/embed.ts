import type { App } from '@/core/app';
import { basename } from '@/core/path';
import { EngineFrame } from './engine';
import { readFrameTheme } from './theme';
import './embed.css';

/**
 * Read-only previews for `![[file.drawio]]` and `![[file.drawio#Page name]]` embeds. One hidden
 * engine frame renders every embed to SVG, which is shown in an `<img>`: an image document runs no
 * script and loads nothing, so an embedded diagram cannot do more than draw.
 */
let renderer: EngineFrame | null = null;
let host: HTMLElement | null = null;
/** Renders run one at a time; the engine draws into one off-screen graph. */
let queue: Promise<unknown> = Promise.resolve();

function engine(): EngineFrame {
  if (renderer) return renderer;
  host = Object.assign(document.createElement('div'), { className: 'dg-embed-renderer' });
  host.setAttribute('aria-hidden', 'true');
  host.style.cssText = 'position:fixed;left:-10000px;top:0;width:800px;height:600px;visibility:hidden;pointer-events:none';
  document.body.appendChild(host);
  renderer = new EngineFrame(host, { title: 'Diagram renderer' });
  return renderer;
}

const isDark = () => document.body.classList.contains('theme-dark') || document.documentElement.classList.contains('theme-dark');

export interface DiagramEmbedOptions {
  path: string;
  /** Page name or id after `#`; the first page when absent. */
  page?: string;
  maxHeight?: number;
}

export function renderDiagramEmbed(app: App, container: HTMLElement, opts: DiagramEmbedOptions): () => void {
  const root = document.createElement('div');
  root.className = 'dg-embed';
  container.replaceChildren(root);
  let disposed = false;
  const show = (msg: string) => {
    const m = document.createElement('div');
    m.className = 'dg-embed-message';
    m.textContent = msg;
    root.replaceChildren(m);
  };

  const render = () => {
    queue = queue.then(async () => {
      if (disposed) return;
      try {
        const xml = await app.vault.read(opts.path);
        const e = engine();
        await e.ready;
        await e.call('setTheme', readFrameTheme(container));
        const out = await e.call('renderSvg', xml, { page: opts.page || undefined, dark: isDark() });
        if (disposed) return;
        if (opts.page && !out.pages.some((p) => p.name === opts.page || p.id === opts.page)) return show(`"${opts.page}" is not a page of "${basename(opts.path)}".`);
        const img = document.createElement('img');
        img.className = 'dg-embed-img';
        img.alt = `Diagram ${basename(opts.path)}${opts.page ? `, page ${opts.page}` : ''}`;
        img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(out.svg);
        img.width = Math.round(out.width);
        img.style.maxHeight = `${opts.maxHeight ?? 480}px`;
        root.replaceChildren(img);
        root.dataset.pages = String(out.pages.length);
      } catch (err) {
        if (!disposed) show(`Could not show "${basename(opts.path)}": ${err instanceof Error ? err.message : String(err)}`);
      }
    });
  };
  render();
  const off = app.vault.on('modify', (entry) => entry.path === opts.path && render());
  const mo = new MutationObserver(() => render());
  mo.observe(document.body, { attributes: true, attributeFilter: ['class'] });
  return () => {
    disposed = true;
    off();
    mo.disconnect();
  };
}
