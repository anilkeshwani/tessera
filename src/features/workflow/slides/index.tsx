import type { App, Feature } from '@/core/app';
import type { RenderHandle } from '@/editor/render/types';
import { isMarkdown, stem } from '@/core/path';
import { splitSlides } from './splitSlides';

type RenderFn = (app: App, text: string, sourcePath: string, container: HTMLElement, opts?: { sync?: boolean; static?: boolean }) => RenderHandle;

/** Loads the editor's renderer on first use; slides fall back to plain text if it is missing. */
async function loadRenderer(): Promise<RenderFn | null> {
  try {
    const mod = (await import('@/editor/index')) as { renderMarkdown?: RenderFn };
    return mod.renderMarkdown ?? null;
  } catch (err) {
    console.warn('slides: the Markdown renderer is unavailable', err);
    return null;
  }
}

const NAV_KEYS_NEXT = new Set(['ArrowRight', 'ArrowDown', 'PageDown', ' ', 'Enter', 'n', 'l', 'j']);
const NAV_KEYS_PREV = new Set(['ArrowLeft', 'ArrowUp', 'PageUp', 'Backspace', 'p', 'h', 'k']);

async function present(app: App, path: string, text: string): Promise<void> {
  const slides = splitSlides(text);
  if (!slides.length) {
    app.ui.notice('This note has no content to present.', { kind: 'error' });
    return;
  }
  const render = await loadRenderer();
  const root = document.createElement('div');
  root.className = 'wf-slides';
  root.setAttribute('role', 'dialog');
  root.setAttribute('aria-label', `Presentation: ${stem(path)}`);
  root.tabIndex = -1;
  root.innerHTML = `
    <div class="wf-slide-stage"><div class="wf-slide md-rendered"></div></div>
    <div class="wf-slide-progress" role="progressbar" aria-valuemin="1"><i></i></div>
    <div class="wf-slide-count" aria-live="polite"></div>
    <button type="button" class="wf-slide-exit" aria-label="Exit presentation">&times;</button>
    <button type="button" class="wf-slide-nav is-prev" aria-label="Previous slide">&#8249;</button>
    <button type="button" class="wf-slide-nav is-next" aria-label="Next slide">&#8250;</button>`;
  const slide = root.querySelector<HTMLElement>('.wf-slide')!;
  const bar = root.querySelector<HTMLElement>('.wf-slide-progress i')!;
  const progress = root.querySelector<HTMLElement>('.wf-slide-progress')!;
  const count = root.querySelector<HTMLElement>('.wf-slide-count')!;
  let index = 0;
  let handle: RenderHandle | null = null;

  const show = (i: number) => {
    index = Math.max(0, Math.min(slides.length - 1, i));
    handle?.dispose();
    handle = null;
    slide.replaceChildren();
    if (render) handle = render(app, slides[index], path, slide, { sync: true, static: true });
    else {
      const pre = document.createElement('pre');
      pre.textContent = slides[index];
      slide.append(pre);
    }
    bar.style.width = `${((index + 1) / slides.length) * 100}%`;
    progress.setAttribute('aria-valuenow', String(index + 1));
    progress.setAttribute('aria-valuemax', String(slides.length));
    count.textContent = `${index + 1} / ${slides.length}`;
    root.querySelector('.is-prev')?.toggleAttribute('hidden', index === 0);
    root.querySelector('.is-next')?.toggleAttribute('hidden', index === slides.length - 1);
    slide.scrollTop = 0;
  };

  const prevFocus = document.activeElement as HTMLElement | null;
  const exit = () => {
    window.removeEventListener('keydown', onKey, true);
    document.removeEventListener('fullscreenchange', onFs);
    handle?.dispose();
    root.remove();
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => {});
    prevFocus?.focus?.({ preventScroll: true });
  };
  const onFs = () => {
    // Leaving browser full screen with Escape also ends the presentation.
    if (!document.fullscreenElement && root.isConnected) exit();
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    let handled = true;
    if (e.key === 'Escape') exit();
    else if (NAV_KEYS_NEXT.has(e.key)) show(index + 1);
    else if (NAV_KEYS_PREV.has(e.key)) show(index - 1);
    else if (e.key === 'Home') show(0);
    else if (e.key === 'End') show(slides.length - 1);
    else handled = false;
    if (handled) {
      e.preventDefault();
      e.stopPropagation();
    }
  };

  root.querySelector('.wf-slide-exit')!.addEventListener('click', (e) => {
    e.stopPropagation();
    exit();
  });
  root.querySelector('.is-prev')!.addEventListener('click', (e) => {
    e.stopPropagation();
    show(index - 1);
  });
  root.querySelector('.is-next')!.addEventListener('click', (e) => {
    e.stopPropagation();
    show(index + 1);
  });
  // Click: right two thirds advance, left third goes back. Links inside a slide keep working.
  root.addEventListener('click', (e) => {
    if ((e.target as HTMLElement).closest('a, button, input, summary, video, audio')) return;
    const x = e.clientX / root.clientWidth;
    show(x < 0.33 ? index - 1 : index + 1);
  });
  let startX = 0;
  let startY = 0;
  root.addEventListener('pointerdown', (e) => {
    startX = e.clientX;
    startY = e.clientY;
  });
  root.addEventListener('pointerup', (e) => {
    const dx = e.clientX - startX;
    const dy = e.clientY - startY;
    if (Math.abs(dx) > 48 && Math.abs(dx) > Math.abs(dy) * 1.5) {
      show(index + (dx < 0 ? 1 : -1));
      // A swipe ends in a click on some browsers; swallow it so the slide does not advance twice.
      root.addEventListener('click', (c) => c.stopPropagation(), { capture: true, once: true });
    }
  });

  document.body.append(root);
  window.addEventListener('keydown', onKey, true);
  show(0);
  root.focus({ preventScroll: true });
  if (root.requestFullscreen && !app.workspace.isMobile()) {
    try {
      await root.requestFullscreen();
      document.addEventListener('fullscreenchange', onFs);
    } catch {
      // The overlay already covers the window, so full screen is optional.
    }
  }
}

async function startSlides(app: App): Promise<void> {
  const path = app.workspace.activeFile();
  if (!path || !isMarkdown(path)) {
    app.ui.notice('Open a note to present it as slides.', { kind: 'error' });
    return;
  }
  try {
    const ed = app.workspace.activeEditor();
    await present(app, path, ed && ed.path === path ? ed.getValue() : await app.vault.read(path));
  } catch (err) {
    console.error(err);
    app.ui.notice(`Could not start the presentation: ${(err as Error).message}`, { kind: 'error' });
  }
}

export const slidesFeature: Feature = {
  id: 'slides',
  name: 'Slides',
  description: 'Presents a note as full-screen slides separated by --- lines.',
  defaultOn: true,
  setup(app) {
    const offs = [
      app.commands.register({ id: 'slides:start', name: 'Slides: Start presentation', icon: 'presentation', run: () => startSlides(app) }),
    ];
    return () => offs.forEach((o) => o());
  },
};
