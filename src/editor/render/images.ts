/**
 * Click-to-zoom for images: the image opens centered over a dimmed backdrop at up to 92% of the
 * window. A click anywhere or Escape closes it and returns focus.
 */
export function openImageLightbox(img: HTMLImageElement): void {
  const doc = img.ownerDocument;
  const src = img.currentSrc || img.src;
  if (!src) return;
  const prevFocus = doc.activeElement as HTMLElement | null;
  const overlay = doc.createElement('div');
  overlay.className = 'md-lightbox';
  overlay.setAttribute('role', 'dialog');
  overlay.setAttribute('aria-modal', 'true');
  overlay.setAttribute('aria-label', img.alt || 'Image');
  overlay.tabIndex = -1;
  const big = doc.createElement('img');
  big.className = 'md-lightbox-img';
  big.src = src;
  big.alt = img.alt;
  overlay.append(big);
  const close = (): void => {
    overlay.remove();
    doc.removeEventListener('keydown', onKey, true);
    prevFocus?.focus?.({ preventScroll: true });
  };
  const onKey = (e: KeyboardEvent): void => {
    if (e.key !== 'Escape') return;
    e.preventDefault();
    e.stopPropagation();
    close();
  };
  overlay.addEventListener('click', close);
  doc.addEventListener('keydown', onKey, true);
  doc.body.append(overlay);
  overlay.focus({ preventScroll: true });
}

/** Opens the lightbox for clicks on images matching `selector` inside `root`. Images inside links keep the link. */
export function installImageZoom(root: HTMLElement, selector: string): () => void {
  const onClick = (e: MouseEvent): void => {
    if (e.button !== 0 || e.defaultPrevented) return;
    const img = (e.target as Element | null)?.closest?.<HTMLImageElement>(selector);
    if (!img || !root.contains(img) || img.closest('a, .md-hover-card, .md-image-broken')) return;
    if (!img.complete || img.naturalWidth === 0) return;
    e.preventDefault();
    openImageLightbox(img);
  };
  root.addEventListener('click', onClick);
  return () => root.removeEventListener('click', onClick);
}

function hostOf(src: string): string {
  try {
    const u = new URL(src, 'file:///');
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.host : decodeURI(src.split(/[?#]/)[0].split('/').pop() ?? src);
  } catch {
    return src;
  }
}

/** A 4:3 dashed box naming the image's host, kept in the image's place when it fails to load. */
export function brokenImagePlaceholder(doc: Document, src: string, alt = '', inline = false): HTMLElement {
  const box = doc.createElement('span');
  box.className = inline ? 'md-image-broken is-inline' : 'md-image-broken';
  box.setAttribute('role', 'img');
  box.setAttribute('aria-label', alt ? `${alt} (image unavailable)` : 'Image unavailable');
  box.title = src;
  const host = doc.createElement('span');
  host.className = 'md-image-broken-host';
  host.textContent = hostOf(src);
  const label = doc.createElement('span');
  label.textContent = 'Image unavailable';
  box.append(host, label);
  return box;
}

/** Swaps `img` for the placeholder when it fails to load. Attach before the load can finish. */
export function watchImageErrors(img: HTMLImageElement, onReplace?: () => void): void {
  const swap = (): void => {
    if (!img.isConnected && !img.parentNode) return;
    // Inside running text (formula images in web clips) a 160 px box would break every line, so use a chip.
    const block = img.closest('p, li, td, th, .cm-line');
    const inline = !!block && (block.textContent ?? '').trim().length > 0;
    img.replaceWith(brokenImagePlaceholder(img.ownerDocument, img.getAttribute('src') ?? '', img.alt, inline));
    onReplace?.();
  };
  img.addEventListener('error', swap, { once: true });
}
