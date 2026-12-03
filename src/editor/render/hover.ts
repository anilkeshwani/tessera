import type { App } from '@/core/app';
import { parseLinktext } from '@/editor/deps';
import { platform } from '@/platform/platform';
import { renderLinkTarget } from './embed';
import type { RenderHandle } from './types';

const SHOW_DELAY = 300;
const HIDE_GRACE = 250;
const MAX_W = 420;
const MAX_H = 360;
const GAP = 6;

interface Card {
  el: HTMLElement;
  handle: RenderHandle;
  hide: () => void;
}

// One card per document: showing a new card replaces the old one.
const cards = new WeakMap<Document, Card>();

function position(card: HTMLElement, rect: DOMRect, win: Window): void {
  const vw = win.innerWidth;
  const vh = win.innerHeight;
  const width = Math.min(MAX_W, vw - 2 * GAP);
  const left = Math.max(GAP, Math.min(rect.left, vw - width - GAP));
  card.style.left = `${left}px`;
  card.style.maxWidth = `${width}px`;
  const below = vh - rect.bottom - GAP;
  const above = rect.top - GAP;
  if (below >= MAX_H || below >= above) {
    card.style.top = `${rect.bottom + GAP}px`;
    card.style.maxHeight = `${Math.min(MAX_H, below - GAP)}px`;
    card.classList.remove('is-above');
  } else {
    card.style.bottom = `${vh - rect.top + GAP}px`;
    card.style.maxHeight = `${Math.min(MAX_H, above - GAP)}px`;
    card.classList.add('is-above');
  }
}

/** Shows a preview card for `linktext` next to `anchor`. Returns a function that hides it. */
export function showHoverPreview(app: App, linktext: string, sourcePath: string, anchor: HTMLElement | DOMRect): () => void {
  const doc = anchor instanceof DOMRect ? document : anchor.ownerDocument;
  const win = doc.defaultView ?? window;
  cards.get(doc)?.hide();

  const { path } = parseLinktext(linktext);
  if (path && !app.metadata.resolve(path, sourcePath)) return () => {};

  const el = doc.createElement('div');
  el.className = 'md-hover-card';
  el.setAttribute('role', 'tooltip');
  const body = doc.createElement('div');
  body.className = 'md-hover-card-body';
  el.append(body);
  doc.body.append(el);
  position(el, anchor instanceof DOMRect ? anchor : anchor.getBoundingClientRect(), win);

  let hideTimer: ReturnType<typeof setTimeout> | undefined;
  const cancelHide = (): void => clearTimeout(hideTimer);
  const scheduleHide = (): void => {
    clearTimeout(hideTimer);
    hideTimer = setTimeout(hide, HIDE_GRACE);
  };
  const onKey = (e: KeyboardEvent): void => {
    if (e.key === 'Escape') hide();
  };
  const onScroll = (e: Event): void => {
    if (!(e.target instanceof Node) || !el.contains(e.target)) hide();
  };

  const handle = renderLinkTarget(app, linktext, sourcePath, body, { depth: 1, header: false });
  let hidden = false;
  function hide(): void {
    if (hidden) return;
    hidden = true;
    clearTimeout(hideTimer);
    handle.dispose();
    el.remove();
    doc.removeEventListener('keydown', onKey, true);
    doc.removeEventListener('scroll', onScroll, true);
    if (!(anchor instanceof DOMRect)) {
      anchor.removeEventListener('mouseleave', scheduleHide);
      anchor.removeEventListener('mouseenter', cancelHide);
    }
    if (cards.get(doc)?.el === el) cards.delete(doc);
  }

  el.addEventListener('mouseenter', cancelHide);
  el.addEventListener('mouseleave', scheduleHide);
  if (!(anchor instanceof DOMRect)) {
    anchor.addEventListener('mouseleave', scheduleHide);
    anchor.addEventListener('mouseenter', cancelHide);
  }
  doc.addEventListener('keydown', onKey, true);
  doc.addEventListener('scroll', onScroll, true);
  // Scroll to the target heading or block once the note is in.
  const { subpath } = parseLinktext(linktext);
  if (subpath) {
    void handle.done.then(() => {
      const target = handle.findSubpath(subpath);
      if (target && !hidden) body.scrollTop = target.offsetTop - body.offsetTop;
    });
  }
  cards.set(doc, { el, handle, hide });
  return hide;
}

/**
 * Shows a preview card after hovering an internal link (`.internal-link[data-href]` or
 * `[data-hover-link]`) inside `root`. In the editor the Mod key must be held.
 */
export function installHoverPreview(app: App, root: HTMLElement, getSourcePath: () => string, opts: { editor?: boolean } = {}): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let current: Element | null = null;

  const linkOf = (t: EventTarget | null): HTMLElement | null => {
    const el = (t as Element | null)?.closest?.<HTMLElement>('.internal-link[data-href], [data-hover-link]');
    return el && root.contains(el) ? el : null;
  };

  const onOver = (e: MouseEvent): void => {
    const link = linkOf(e.target);
    if (!link || link === current) return;
    const requireMod = opts.editor ? true : app.settings.data<{ requireMod?: boolean }>('page-preview', { requireMod: false }).requireMod ?? false;
    if (requireMod && !(platform.isApple ? e.metaKey : e.ctrlKey)) return;
    clearTimeout(timer);
    current = link;
    timer = setTimeout(() => {
      timer = undefined;
      const linktext = link.dataset.hoverLink ?? link.dataset.href ?? '';
      if (linktext && link.isConnected) showHoverPreview(app, linktext, getSourcePath(), link);
    }, SHOW_DELAY);
  };

  const onOut = (e: MouseEvent): void => {
    if (!current) return;
    const to = e.relatedTarget as Node | null;
    if (to && current.contains(to)) return;
    clearTimeout(timer);
    timer = undefined;
    current = null;
  };

  root.addEventListener('mouseover', onOver);
  root.addEventListener('mouseout', onOut);
  return () => {
    clearTimeout(timer);
    root.removeEventListener('mouseover', onOver);
    root.removeEventListener('mouseout', onOut);
  };
}
