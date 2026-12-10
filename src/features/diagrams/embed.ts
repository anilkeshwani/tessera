import type { App } from '@/core/app';
import { basename } from '@/core/path';
import { EngineFrame, takeSpareEngine } from './engine';
import { diagramTooLarge } from './model/openLimits';
import { readFrameTheme } from './frameTheme';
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

/** How long one render may take before the renderer frame is replaced. */
export const RENDER_TIMEOUT = 20_000;
/** The renderer frame is released after this long with no embed on screen. */
const IDLE_RELEASE = 60_000;
let live = 0;
let idleTimer: ReturnType<typeof setTimeout> | undefined;

/** Drops the renderer frame; the next render starts a new one. */
function release(): void {
  clearTimeout(idleTimer);
  renderer?.dispose();
  renderer = null;
  host?.remove();
  host = null;
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  return Promise.race([
    p,
    new Promise<T>((_, reject) => {
      timer = setTimeout(() => reject(new TimeoutError()), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

class TimeoutError extends Error {
  constructor() {
    super('The diagram took too long to draw.');
  }
}

function engine(): EngineFrame {
  if (renderer) return renderer;
  clearTimeout(idleTimer);
  host = Object.assign(document.createElement('div'), { className: 'dg-embed-renderer' });
  host.setAttribute('aria-hidden', 'true');
  host.style.cssText = 'position:fixed;left:-10000px;top:0;width:800px;height:600px;visibility:hidden;pointer-events:none';
  document.body.appendChild(host);
  // A started spare draws at once, also when the engine's files can no longer be fetched.
  const spare = takeSpareEngine(host, { startedOnly: true });
  if (spare) spare.element.title = 'Diagram renderer';
  renderer = spare ?? new EngineFrame(host, { title: 'Diagram renderer' });
  return renderer;
}

const isDark = () => document.body.classList.contains('theme-dark') || document.documentElement.classList.contains('theme-dark');

export interface DiagramEmbedOptions {
  path: string;
  /** Page name or id after `#`; the first page when absent. */
  page?: string;
  maxHeight?: number;
  /** Render at once, visible or not, for one-shot output such as HTML export and rich copy. */
  eager?: boolean;
}

/** `ready` settles after the first render, which an eager embed starts at once. */
export function renderDiagramEmbed(app: App, container: HTMLElement, opts: DiagramEmbedOptions): { dispose: () => void; ready: Promise<void> } {
  const root = document.createElement('div');
  root.className = 'dg-embed';
  container.replaceChildren(root);
  let disposed = false;
  live++;
  clearTimeout(idleTimer);
  const show = (msg: string) => {
    const m = document.createElement('div');
    m.className = 'dg-embed-message';
    m.textContent = msg;
    root.replaceChildren(m);
  };

  // Each render goes through the one hidden renderer frame, so an embed renders only while it is on
  // screen or close to it (an editor kept hidden behind reading view never does), and again when the
  // file or the theme it was drawn with changes.
  let drawnWith = '';
  let stale = true;
  let visible = !!opts.eager || typeof IntersectionObserver === 'undefined';
  let firstRender: (() => void) | null = null;
  const ready = new Promise<void>((r) => (firstRender = r));
  const themeKey = () => JSON.stringify([isDark(), readFrameTheme(container)]);
  const render = () => {
    stale = false;
    queue = queue.then(async () => {
      if (disposed) return;
      try {
        const xml = await app.vault.read(opts.path);
        // Checked before the engine sees it: a small compressed page can expand without bound.
        const tooLarge = diagramTooLarge(xml);
        if (tooLarge) return show(`"${basename(opts.path)}" is too large to show here. ${tooLarge}`);
        const e = engine();
        let out;
        try {
          await withTimeout(e.ready, RENDER_TIMEOUT);
          const theme = readFrameTheme(container);
          drawnWith = themeKey();
          await withTimeout(e.call('setTheme', theme), RENDER_TIMEOUT);
          out = await withTimeout(e.call('renderSvg', xml, { page: opts.page || undefined, dark: isDark() }), RENDER_TIMEOUT);
        } catch (err) {
          // A renderer that hung or never started is replaced, so later embeds still draw.
          if (renderer === e) release();
          throw err;
        }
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
    }).finally(() => {
      firstRender?.();
      firstRender = null;
    });
  };
  const request = () => {
    stale = true;
    if (visible) render();
  };
  const io = opts.eager || typeof IntersectionObserver === 'undefined' ? null : new IntersectionObserver((entries) => {
    visible = entries.some((en) => en.isIntersecting);
    if (visible && stale) render();
  }, { rootMargin: '600px 0px' });
  io?.observe(root);
  if (visible) render();
  const off = app.vault.on('modify', (entry) => entry.path === opts.path && request());
  const mo = new MutationObserver(() => {
    if (drawnWith && themeKey() !== drawnWith) request();
  });
  mo.observe(document.body, { attributes: true, attributeFilter: ['class'] });
  return {
    ready,
    dispose: () => {
      if (!disposed && --live === 0) idleTimer = setTimeout(() => live === 0 && release(), IDLE_RELEASE);
      disposed = true;
      firstRender?.();
      off();
      mo.disconnect();
      io?.disconnect();
    },
  };
}
