import { iconMarkup, loadIcons } from '@/ui/icons';
import { deriveMermaidTheme, MERMAID_TOKENS, parseColor, type MermaidTheme, type MermaidToken, type Rgba } from '@/ui/mermaidTheme';

type Mermaid = typeof import('mermaid').default;

interface ThemeState {
  key: string;
  theme: MermaidTheme;
}

let mermaidLoad: Promise<Mermaid> | null = null;
let initializedKey: string | null = null;
let cached: ThemeState | null = null;
let counter = 0;
const live = new Map<HTMLElement, string>();
const generation = new WeakMap<HTMLElement, number>();
let observer: MutationObserver | null = null;
let observedRoot: Element | null = null;
let pendingFrame = false;

const STYLE_ROOT_ID = 'tessera-custom-css';
/** Diagrams narrower than this share of their natural width scroll instead of shrinking. */
const MIN_SCALE = 0.8;

/** Raw token text plus the font: cheap to read, and it changes whenever the theme does. */
function themeKey(doc: Document): { key: string; raw: string[]; font: string } {
  const css = getComputedStyle(doc.body ?? doc.documentElement);
  const raw = MERMAID_TOKENS.map((n) => css.getPropertyValue(n).trim());
  const font = css.getPropertyValue('--font-text').trim() || 'sans-serif';
  return { key: raw.join('|') + '|' + font, raw, font };
}

let canvasCtx: CanvasRenderingContext2D | null | undefined;

function context2d(doc: Document): CanvasRenderingContext2D | null {
  if (canvasCtx !== undefined) return canvasCtx;
  try {
    const canvas = doc.createElement('canvas');
    canvas.width = canvas.height = 1;
    canvasCtx = canvas.getContext('2d', { willReadFrequently: true }) ?? null;
  } catch {
    canvasCtx = null;
  }
  return canvasCtx;
}

/** Paints `color` into a 1x1 canvas and reads it back, so any CSS color syntax becomes sRGB bytes. */
function viaCanvas(doc: Document, color: string): Rgba | null {
  const ctx = context2d(doc);
  if (!ctx) return null;
  const sentinel = '#010203';
  ctx.fillStyle = sentinel;
  ctx.fillStyle = color;
  // An unparseable assignment keeps the sentinel.
  if (String(ctx.fillStyle).toLowerCase() === sentinel && color.toLowerCase() !== sentinel) return null;
  ctx.clearRect(0, 0, 1, 1);
  ctx.fillRect(0, 0, 1, 1);
  const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data;
  return { r, g, b, a: a / 255 };
}

/** Resolves each token through a probe element (which applies var() and color-mix) and the canvas. */
function resolveTokens(doc: Document, raw: string[]): Map<MermaidToken, Rgba | null> {
  const out = new Map<MermaidToken, Rgba | null>();
  const host = doc.body ?? doc.documentElement;
  const probe = doc.createElement('span');
  probe.style.display = 'none';
  host.append(probe);
  try {
    MERMAID_TOKENS.forEach((name, i) => {
      if (!raw[i]) return out.set(name, null);
      probe.style.color = '';
      probe.style.color = `var(${name})`;
      const computed = getComputedStyle(probe).color;
      out.set(name, viaCanvas(doc, computed) ?? parseColor(computed) ?? parseColor(raw[i]));
    });
  } finally {
    probe.remove();
  }
  return out;
}

function currentTheme(doc: Document): ThemeState {
  const { key, raw, font } = themeKey(doc);
  if (cached?.key === key) return cached;
  const colors = resolveTokens(doc, raw);
  cached = { key, theme: deriveMermaidTheme((t) => colors.get(t) ?? null, font) };
  return cached;
}

function shortHash(s: string): string {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (Math.imul(31, h) + s.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36);
}

function rerenderAll(): void {
  for (const [el, src] of [...live]) {
    if (!el.isConnected) live.delete(el);
    else void renderMermaid(src, el);
  }
}

function onMutations(doc: Document): void {
  attachStyleRoot(doc);
  if (pendingFrame) return;
  pendingFrame = true;
  const run = () => {
    pendingFrame = false;
    if (!live.size) return;
    if (themeKey(doc).key !== cached?.key) rerenderAll();
  };
  const win = doc.defaultView;
  if (win?.requestAnimationFrame) win.requestAnimationFrame(run);
  else setTimeout(run, 16);
}

/** Theme and snippet stylesheets live in a hidden root in <body>; switching themes rewrites their text. */
function attachStyleRoot(doc: Document): void {
  const root = doc.getElementById(STYLE_ROOT_ID);
  if (!observer || !root || root === observedRoot) return;
  observedRoot = root;
  observer.observe(root, { childList: true, subtree: true, characterData: true, attributes: true });
}

/** Re-renders mounted diagrams when the theme class, theme stylesheet, accent or CSS variables change. */
function watchTheme(doc: Document): void {
  if (observer || typeof MutationObserver === 'undefined') return;
  observer = new MutationObserver(() => onMutations(doc));
  const opts = { attributes: true, attributeFilter: ['class', 'style'] };
  observer.observe(doc.documentElement, opts);
  if (doc.body) observer.observe(doc.body, { ...opts, childList: true });
  // The head holds app styles; a late stylesheet (snippet, theme link) can change tokens.
  if (doc.head) observer.observe(doc.head, { childList: true });
  attachStyleRoot(doc);
}

function loadMermaid(): Promise<Mermaid> {
  // Mermaid imports d3 through a side-effect-free entry, so the bundle drops d3-transition's
  // selection patch and flowchart node mouseout throws "transition is not a function".
  mermaidLoad ??= Promise.all([import('mermaid'), import('d3-transition'), loadIcons()])
    .then(([m]) => m.default)
    .catch((err) => {
      mermaidLoad = null;
      throw err;
    });
  return mermaidLoad;
}

function icon(doc: Document, name: string, size = 16): SVGSVGElement {
  const svg = doc.createElementNS('http://www.w3.org/2000/svg', 'svg');
  for (const [k, val] of Object.entries({
    width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
    'stroke-width': 1.75, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true', class: 'md-mermaid-icon',
  })) svg.setAttribute(k, String(val));
  svg.innerHTML = iconMarkup(name);
  return svg;
}

function button(doc: Document, cls: string, label: string, iconName: string): HTMLButtonElement {
  const b = doc.createElement('button');
  b.type = 'button';
  b.className = cls;
  b.title = label;
  b.setAttribute('aria-label', label);
  b.append(icon(doc, iconName));
  // Live preview reveals the source on mousedown inside the widget.
  b.addEventListener('mousedown', (e) => e.stopPropagation());
  return b;
}

function showFallback(el: HTMLElement, source: string, err: unknown): void {
  const doc = el.ownerDocument;
  const pre = doc.createElement('pre');
  pre.className = 'md-mermaid-source';
  pre.textContent = source;
  const note = doc.createElement('div');
  note.className = 'md-mermaid-error';
  note.textContent = 'Diagram could not be rendered';
  const message = err instanceof Error ? err.message : typeof err === 'string' ? err : '';
  const children: Node[] = [pre, note];
  if (message.trim()) {
    const detail = doc.createElement('pre');
    detail.className = 'md-mermaid-error-detail';
    detail.textContent = message.trim();
    children.push(detail);
  }
  el.replaceChildren(...children);
  el.style.minHeight = '';
  el.classList.remove('is-rendered');
  el.classList.add('is-error');
}

/** Natural width from Mermaid's max-width style, else the viewBox, else the width attribute. */
function sizeSvg(svg: SVGSVGElement): void {
  const fromStyle = parseFloat(svg.style.maxWidth);
  const vb = (svg.getAttribute('viewBox') ?? '').trim().split(/[\s,]+/).map(Number);
  const attrW = parseFloat(svg.getAttribute('width') ?? '');
  const attrH = parseFloat(svg.getAttribute('height') ?? '');
  if (vb.length !== 4 || vb.some((n) => !Number.isFinite(n))) {
    if (attrW > 0 && attrH > 0 && !String(svg.getAttribute('width')).includes('%')) svg.setAttribute('viewBox', `0 0 ${attrW} ${attrH}`);
  }
  const width = fromStyle > 0 ? fromStyle : vb.length === 4 && vb[2] > 0 ? vb[2] : attrW > 0 ? attrW : 0;
  svg.style.removeProperty('max-width');
  svg.removeAttribute('width');
  svg.removeAttribute('height');
  if (width > 0) {
    svg.style.setProperty('--mermaid-width', `${Math.round(width * 100) / 100}px`);
    svg.style.setProperty('--mermaid-min-width', `${Math.round(width * MIN_SCALE)}px`);
  }
}

/** d3's schemeTableau10, which sankey uses for nodes and link gradients regardless of theme. */
const TABLEAU10 = ['#4e79a7', '#f28e2c', '#e15759', '#76b7b2', '#59a14f', '#edc949', '#af7aa1', '#ff9da7', '#9c755f', '#bab0ab'];
const ARCH_ICON_BLUE = new Set(['#087ebf', 'rgb(8, 126, 191)']);
const WHITE = new Set(['#ffffff', '#fff', 'white', 'rgb(255, 255, 255)']);
const BLACK = new Set(['#000000', '#000', 'black', 'rgb(0, 0, 0)']);

/**
 * C4 and wardley write colors as attributes or inline `!important` styles that no theme variable
 * or stylesheet can reach. Swap only Mermaid's defaults, so colors set in the diagram source stay.
 */
function patchHardcodedColors(svg: SVGSVGElement, vars: Record<string, unknown>): void {
  const role = svg.getAttribute('aria-roledescription');
  const text = String(vars.textColor);
  const muted = String(vars.lineColor);
  if (role === 'c4') {
    for (const n of svg.querySelectorAll<SVGElement>('.c4-shape .label, .c4-shape text')) {
      if (WHITE.has(n.style.getPropertyValue('fill').toLowerCase())) n.style.setProperty('fill', text, 'important');
      if (WHITE.has(n.style.getPropertyValue('color').toLowerCase())) n.style.setProperty('color', text, 'important');
    }
    for (const t of svg.querySelectorAll('text[fill]')) {
      const f = (t.getAttribute('fill') ?? '').toLowerCase();
      if (f === '#444444') t.setAttribute('fill', muted);
      else if (BLACK.has(f)) t.setAttribute('fill', text);
    }
    for (const l of svg.querySelectorAll('line[stroke="#444444"], path[stroke="#444444"]')) l.setAttribute('stroke', muted);
  } else if (role === 'sankey') {
    const palette = [0, 1, 5, 4, 2, 6, 3, 7, 8, 9].map((i) => String(vars[`cScale${i}`]));
    const swap = (v: string | null) => {
      const i = TABLEAU10.indexOf((v ?? '').toLowerCase());
      return i < 0 ? null : palette[i];
    };
    for (const attr of ['fill', 'stroke', 'stop-color']) {
      for (const n of svg.querySelectorAll(`[${attr}]`)) {
        const next = swap(n.getAttribute(attr));
        if (next) n.setAttribute(attr, next);
      }
    }
  } else if (role === 'architecture') {
    for (const r of svg.querySelectorAll<SVGElement>('rect[style]')) {
      if (ARCH_ICON_BLUE.has(r.style.getPropertyValue('fill').toLowerCase())) r.style.setProperty('fill', String(vars.cScale0));
    }
  } else if (role === 'wardley') {
    for (const t of svg.querySelectorAll('text[fill]')) if (BLACK.has((t.getAttribute('fill') ?? '').toLowerCase())) t.setAttribute('fill', text);
    for (const l of svg.querySelectorAll('[stroke]')) if (BLACK.has((l.getAttribute('stroke') ?? '').toLowerCase())) l.setAttribute('stroke', String(vars.border2));
    for (const c of svg.querySelectorAll('[fill="#eee"]')) c.setAttribute('fill', String(vars.rowEven));
  }
}

function mount(el: HTMLElement, svgText: string, source: string, vars: Record<string, unknown>): SVGSVGElement | null {
  const doc = el.ownerDocument;
  const scroller = doc.createElement('div');
  scroller.className = 'md-mermaid-scroll';
  scroller.innerHTML = svgText;
  const svg = scroller.querySelector('svg');
  if (svg) {
    sizeSvg(svg);
    patchHardcodedColors(svg, vars);
  }

  const toolbar = doc.createElement('div');
  toolbar.className = 'md-mermaid-toolbar';
  const copy = button(doc, 'md-mermaid-btn md-mermaid-copy', 'Copy source', 'copy');
  let copyTimer: ReturnType<typeof setTimeout> | undefined;
  copy.addEventListener('click', () => {
    void doc.defaultView?.navigator.clipboard?.writeText(source).then(() => {
      copy.replaceChildren(icon(doc, 'check'));
      copy.classList.add('is-copied');
      clearTimeout(copyTimer);
      copyTimer = setTimeout(() => {
        copy.replaceChildren(icon(doc, 'copy'));
        copy.classList.remove('is-copied');
      }, 1500);
    });
  });
  const expand = button(doc, 'md-mermaid-btn md-mermaid-expand', 'View larger', 'maximize-2');
  expand.addEventListener('click', () => {
    const current = el.querySelector<SVGSVGElement>(':scope > .md-mermaid-scroll > svg');
    if (current) openViewer(current, expand);
  });
  toolbar.append(copy, expand);
  el.replaceChildren(scroller, toolbar);
  return svg;
}

/** A scratch box inside `el`, so diagrams that size themselves to their parent (gantt) get the column width. */
function scratchFor(el: HTMLElement): HTMLElement | undefined {
  if (!el.isConnected || el.clientWidth <= 0) return undefined;
  const scratch = el.ownerDocument.createElement('div');
  scratch.className = 'md-mermaid-scratch';
  scratch.setAttribute('aria-hidden', 'true');
  el.append(scratch);
  return scratch;
}

/** Renders a Mermaid diagram into `el`. Falls back to the source and the full parse error if loading or parsing fails. */
export async function renderMermaid(source: string, el: HTMLElement): Promise<void> {
  el.classList.add('md-mermaid');
  const doc = el.ownerDocument;
  const id = `md-mermaid-${++counter}`;
  const gen = (generation.get(el) ?? 0) + 1;
  generation.set(el, gen);
  // Hold the old height while a theme change re-renders, so the page does not jump.
  if (el.classList.contains('is-rendered')) {
    const h = el.getBoundingClientRect().height;
    if (h > 0) el.style.minHeight = `${h}px`;
  }
  let scratch: HTMLElement | undefined;
  try {
    const mermaid = await loadMermaid();
    const { key, theme } = currentTheme(doc);
    if (key !== initializedKey) {
      mermaid.initialize({
        startOnLoad: false,
        theme: 'base',
        darkMode: theme.darkMode,
        themeVariables: theme.themeVariables,
        themeCSS: theme.themeCSS,
        fontFamily: theme.themeVariables.fontFamily as string,
        securityLevel: 'strict',
        ...theme.config,
      });
      initializedKey = key;
    }
    scratch = scratchFor(el);
    const { svg, bindFunctions } = await mermaid.render(id, source, scratch);
    scratch?.remove();
    if (generation.get(el) !== gen) return;
    // Mermaid sanitizes labels itself under securityLevel "strict"; DOMPurify would strip the SVG styles it needs.
    mount(el, svg, source, theme.themeVariables);
    bindFunctions?.(el);
    el.style.minHeight = '';
    el.classList.remove('is-error');
    el.classList.add('is-rendered');
    el.dataset.mermaidTheme = shortHash(key);
    live.set(el, source);
    watchTheme(doc);
  } catch (err) {
    scratch?.remove();
    // Mermaid leaves its scratch element behind when parsing fails.
    doc.getElementById(id)?.remove();
    doc.getElementById('d' + id)?.remove();
    if (generation.get(el) !== gen) return;
    live.delete(el);
    showFallback(el, source, err);
  }
}

/* ------------------------------------------------------------------------------------------------
 * Viewer: a modal with the diagram, drag to pan, wheel or pinch to zoom.
 * ---------------------------------------------------------------------------------------------- */

const ZOOM_MIN = 0.2;
const ZOOM_MAX = 8;

function openViewer(svg: SVGSVGElement, opener: HTMLElement): void {
  const doc = opener.ownerDocument;
  const win = doc.defaultView!;
  const backdrop = doc.createElement('div');
  backdrop.className = 'md-mermaid-modal-backdrop';
  const dialog = doc.createElement('div');
  dialog.className = 'md-mermaid-modal';
  dialog.setAttribute('role', 'dialog');
  dialog.setAttribute('aria-modal', 'true');
  dialog.setAttribute('aria-label', 'Diagram');
  dialog.tabIndex = -1;

  const bar = doc.createElement('div');
  bar.className = 'md-mermaid-modal-bar';
  const zoomOut = button(doc, 'md-mermaid-btn', 'Zoom out', 'minus');
  const zoomLabel = doc.createElement('span');
  zoomLabel.className = 'md-mermaid-zoom-level';
  const zoomIn = button(doc, 'md-mermaid-btn', 'Zoom in', 'plus');
  const reset = button(doc, 'md-mermaid-btn', 'Reset view', 'rotate-ccw');
  const close = button(doc, 'md-mermaid-btn', 'Close', 'x');
  bar.append(zoomOut, zoomLabel, zoomIn, reset, close);

  const stage = doc.createElement('div');
  stage.className = 'md-mermaid-stage';
  const canvas = doc.createElement('div');
  canvas.className = 'md-mermaid-canvas';
  const clone = svg.cloneNode(true) as SVGSVGElement;
  const natural = parseFloat(svg.style.getPropertyValue('--mermaid-width')) || svg.getBoundingClientRect().width;
  const ratio = svg.getBoundingClientRect().height / Math.max(1, svg.getBoundingClientRect().width);
  clone.style.width = `${natural}px`;
  clone.style.height = `${natural * ratio}px`;
  clone.style.minWidth = '0';
  clone.style.maxWidth = 'none';
  canvas.append(clone);
  stage.append(canvas);
  dialog.append(bar, stage);
  backdrop.append(dialog);
  doc.body.append(backdrop);

  let scale = 1;
  let x = 0;
  let y = 0;
  const apply = () => {
    canvas.style.transform = `translate(${x}px, ${y}px) scale(${scale})`;
    zoomLabel.textContent = `${Math.round(scale * 100)}%`;
  };
  const fit = () => {
    const r = stage.getBoundingClientRect();
    const w = natural;
    const h = natural * ratio;
    scale = Math.min(2, Math.max(ZOOM_MIN, Math.min((r.width - 48) / w, (r.height - 48) / h)));
    x = (r.width - w * scale) / 2;
    y = (r.height - h * scale) / 2;
    apply();
  };
  /** Zooms by `factor` keeping the stage point (px, py) fixed. */
  const zoomAt = (factor: number, px: number, py: number) => {
    const next = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, scale * factor));
    const k = next / scale;
    x = px - (px - x) * k;
    y = py - (py - y) * k;
    scale = next;
    apply();
  };
  const center = () => {
    const r = stage.getBoundingClientRect();
    return [r.width / 2, r.height / 2] as const;
  };
  zoomIn.addEventListener('click', () => zoomAt(1.25, ...center()));
  zoomOut.addEventListener('click', () => zoomAt(0.8, ...center()));
  reset.addEventListener('click', fit);

  stage.addEventListener('wheel', (e) => {
    e.preventDefault();
    const r = stage.getBoundingClientRect();
    // Trackpad pinch arrives as ctrl+wheel with small deltas; mouse wheels send larger steps.
    const factor = Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0015));
    zoomAt(factor, e.clientX - r.left, e.clientY - r.top);
  }, { passive: false });

  const pointers = new Map<number, { x: number; y: number }>();
  let pinchDist = 0;
  stage.addEventListener('pointerdown', (e) => {
    stage.setPointerCapture(e.pointerId);
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      pinchDist = Math.hypot(a.x - b.x, a.y - b.y);
    }
    stage.classList.add('is-dragging');
  });
  stage.addEventListener('pointermove', (e) => {
    const prev = pointers.get(e.pointerId);
    if (!prev) return;
    const cur = { x: e.clientX, y: e.clientY };
    pointers.set(e.pointerId, cur);
    if (pointers.size === 1) {
      x += cur.x - prev.x;
      y += cur.y - prev.y;
      apply();
    } else if (pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      const dist = Math.hypot(a.x - b.x, a.y - b.y);
      const r = stage.getBoundingClientRect();
      if (pinchDist > 0) zoomAt(dist / pinchDist, (a.x + b.x) / 2 - r.left, (a.y + b.y) / 2 - r.top);
      pinchDist = dist;
    }
  });
  const release = (e: PointerEvent) => {
    pointers.delete(e.pointerId);
    pinchDist = 0;
    if (!pointers.size) stage.classList.remove('is-dragging');
  };
  stage.addEventListener('pointerup', release);
  stage.addEventListener('pointercancel', release);

  const focusables = () => [...dialog.querySelectorAll<HTMLElement>('button')];
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      dismiss();
    } else if (e.key === 'Tab') {
      const f = focusables();
      const i = f.indexOf(doc.activeElement as HTMLElement);
      if (e.shiftKey && i <= 0) {
        e.preventDefault();
        f[f.length - 1].focus();
      } else if (!e.shiftKey && i === f.length - 1) {
        e.preventDefault();
        f[0].focus();
      }
    } else if (e.key === '+' || e.key === '=') {
      zoomAt(1.25, ...center());
    } else if (e.key === '-') {
      zoomAt(0.8, ...center());
    } else if (e.key === '0') {
      fit();
    }
  };
  const dismiss = () => {
    doc.removeEventListener('keydown', onKey, true);
    backdrop.remove();
    if (opener.isConnected) opener.focus();
  };
  doc.addEventListener('keydown', onKey, true);
  close.addEventListener('click', dismiss);
  backdrop.addEventListener('mousedown', (e) => {
    e.stopPropagation();
    if (e.target === backdrop) dismiss();
  });
  win.requestAnimationFrame(() => {
    fit();
    backdrop.classList.add('is-open');
  });
  close.focus();
}
