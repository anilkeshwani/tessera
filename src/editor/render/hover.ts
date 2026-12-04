import type { App } from '@/core/app';
import { createEffect, createRoot } from 'solid-js';
import { parseLinktext } from '@/editor/deps';
import { platform } from '@/platform/platform';
import { basename, stem } from '@/core/path';
import { renderLinkTarget } from './embed';
import { lucideIcon } from './icons';
import type { RenderHandle } from './types';

const SHOW_DELAY = 250;
/** Time to move the pointer from the link into the card before it closes. */
const HIDE_GRACE = 350;
const MAX_W = 460;
const GAP = 6;
/** Cards are at most 60% of the window tall and scroll inside. */
const maxHeight = (vh: number): number => Math.min(520, Math.round(vh * 0.6));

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
  const maxH = maxHeight(vh);
  const below = vh - rect.bottom - GAP;
  const above = rect.top - GAP;
  if (below >= maxH || below >= above) {
    card.style.top = `${rect.bottom + GAP}px`;
    card.style.maxHeight = `${Math.min(maxH, below - GAP)}px`;
    card.classList.remove('is-above');
  } else {
    card.style.bottom = `${vh - rect.top + GAP}px`;
    card.style.maxHeight = `${Math.min(maxH, above - GAP)}px`;
    card.classList.add('is-above');
  }
}

/** Shows a preview card for `linktext` next to `anchor`. Returns a function that hides it. */
export function showHoverPreview(app: App, linktext: string, sourcePath: string, anchor: HTMLElement | DOMRect): () => void {
  const doc = anchor instanceof DOMRect ? document : anchor.ownerDocument;
  const win = doc.defaultView ?? window;
  cards.get(doc)?.hide();

  const { path, subpath: linkSubpath } = parseLinktext(linktext);
  const target = path ? app.metadata.resolve(path, sourcePath) : sourcePath;
  if (path && !target) return () => {};

  const el = doc.createElement('div');
  el.className = 'md-hover-card';
  el.setAttribute('role', 'tooltip');
  const header = doc.createElement('div');
  header.className = 'md-hover-card-header';
  const title = doc.createElement('span');
  title.className = 'md-hover-card-title';
  const section = linkSubpath.replace(/^#\^?/, '').replace(/#/g, ' › ');
  const disposeTitle = createRoot((dispose) => {
    createEffect(() => { title.textContent = (target && app.vault.get(target)?.isFolder ? basename(target) : app.titles?.get()?.displayTitle(target ?? '') ?? stem(target ?? '')) + (section ? ` › ${section}` : ''); });
    return dispose;
  });
  title.title = target ?? '';
  const open = doc.createElement('button');
  open.type = 'button';
  open.className = 'md-hover-card-open';
  open.append(lucideIcon('external-link', 13), doc.createTextNode('Open'));
  open.title = platform.isApple ? 'Open (⌘-click for a new tab)' : 'Open (Ctrl-click for a new tab)';
  open.addEventListener('click', (e) => {
    const mod = platform.isApple ? e.metaKey : e.ctrlKey;
    hide();
    void app.workspace.openLink(linktext, sourcePath, { target: mod ? 'tab' : 'current' }).catch((err) => console.error(err));
  });
  header.append(title, open);
  const body = doc.createElement('div');
  body.className = 'md-hover-card-body';
  el.append(header, body);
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
    disposeTitle();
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
  if (linkSubpath) {
    void handle.done.then(() => {
      const found = handle.findSubpath(linkSubpath);
      if (found && !hidden) body.scrollTop = found.getBoundingClientRect().top - body.getBoundingClientRect().top + body.scrollTop;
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
    // An embed editor nested in this editor previews its own links, resolved from its own note.
    if (!el || !root.contains(el) || (opts.editor && el.closest('.cm-content') !== root)) return null;
    return el;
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
