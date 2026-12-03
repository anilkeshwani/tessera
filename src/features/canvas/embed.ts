import type { App } from '@/core/app';
import { basename } from '@/core/path';
import './embed.css';
import { anchor, arrowHead, autoSides, bounds, edgeGeometry } from './geometry';
import { colorCss, parseCanvas, type CanvasData, type CanvasNode } from './model';

export interface CanvasEmbedOptions {
  /** Vault path of the `.canvas` file. */
  path: string;
  /** Tallest the preview may be, in px. */
  maxHeight?: number;
}

const PAD = 40;
const SVG = 'http://www.w3.org/2000/svg';

function div(cls: string, text?: string): HTMLDivElement {
  const d = document.createElement('div');
  d.className = cls;
  if (text !== undefined) d.textContent = text;
  return d;
}

// Plain text on purpose: rendering card Markdown could embed this canvas again.
function cardText(n: CanvasNode): string {
  if (n.type === 'text') return String(n.text ?? '');
  if (n.type === 'file') {
    const name = basename(String(n.file ?? ''));
    return (name.replace(/\.(md|markdown)$/i, '') + (typeof n.subpath === 'string' ? ` ${n.subpath}` : '')).trim();
  }
  if (n.type === 'link') return String(n.url ?? '');
  if (n.type === 'group') return typeof n.label === 'string' ? n.label : '';
  return '';
}

function buildWorld(data: CanvasData): { world: HTMLDivElement; width: number; height: number } | null {
  const box = bounds(data.nodes);
  if (!box) return null;
  const ox = box.x - PAD;
  const oy = box.y - PAD;
  const width = box.width + PAD * 2;
  const height = box.height + PAD * 2;
  const world = div('cv-embed-world');
  world.style.width = `${width}px`;
  world.style.height = `${height}px`;

  // Groups first so cards paint above them.
  const ordered = [...data.nodes].sort((a, b) => Number(b.type === 'group') - Number(a.type === 'group'));
  for (const n of ordered) {
    const card = div(`cv-embed-node cv-embed-${n.type === 'group' ? 'group' : 'card'}`);
    card.dataset.nodeType = n.type;
    card.dataset.nodeId = n.id;
    card.style.left = `${n.x - ox}px`;
    card.style.top = `${n.y - oy}px`;
    card.style.width = `${n.width}px`;
    card.style.height = `${n.height}px`;
    const color = colorCss(n.color);
    if (color) card.style.setProperty('--cv-embed-c', color);
    const text = cardText(n);
    if (n.type === 'group') {
      if (text) card.append(div('cv-embed-group-label', text));
    } else {
      card.append(div(n.type === 'text' ? 'cv-embed-text' : 'cv-embed-file', text));
    }
    world.append(card);
  }

  const by = new Map(data.nodes.map((n) => [n.id, n]));
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('class', 'cv-embed-edges');
  svg.setAttribute('width', String(width));
  svg.setAttribute('height', String(height));
  svg.setAttribute('viewBox', `${ox} ${oy} ${width} ${height}`);
  for (const e of data.edges) {
    const a = by.get(e.fromNode);
    const b = by.get(e.toNode);
    if (!a || !b) continue;
    const [fs, ts] = autoSides(a, b);
    const from = e.fromSide ?? fs;
    const to = e.toSide ?? ts;
    const geo = edgeGeometry(anchor(a, from), from, anchor(b, to), to);
    const g = document.createElementNS(SVG, 'g');
    g.setAttribute('class', 'cv-embed-edge');
    const color = colorCss(e.color);
    if (color) g.setAttribute('style', `--cv-embed-c: ${color}`);
    const path = document.createElementNS(SVG, 'path');
    path.setAttribute('d', geo.d);
    g.append(path);
    const ends: [boolean, typeof geo.p1, typeof geo.startDir][] = [
      [(e.toEnd ?? 'arrow') === 'arrow', geo.p2, geo.endDir],
      [e.fromEnd === 'arrow', geo.p1, geo.startDir],
    ];
    for (const [show, tip, dir] of ends) {
      if (!show) continue;
      const head = document.createElementNS(SVG, 'polygon');
      head.setAttribute('points', arrowHead(tip, dir));
      g.append(head);
    }
    svg.append(g);
  }
  world.prepend(svg);
  return { world, width, height };
}

/**
 * Renders a read-only preview of a canvas file into `container`, scaled to fit its width.
 * Used by the editor for `![[file.canvas]]`. Returns a function that removes it.
 */
export function renderCanvasEmbed(app: App, container: HTMLElement, opts: CanvasEmbedOptions): () => void {
  const maxHeight = opts.maxHeight ?? 400;
  const root = div('cv-embed');
  container.replaceChildren(root);
  let observer: ResizeObserver | null = null;
  let disposed = false;

  const show = (msg: string) => root.replaceChildren(div('cv-embed-message', msg));

  void (async () => {
    let data: CanvasData;
    try {
      data = parseCanvas(await app.vault.read(opts.path));
    } catch (err) {
      if (!disposed) show(`Could not read "${basename(opts.path)}": ${err instanceof Error ? err.message : String(err)}`);
      return;
    }
    if (disposed) return;
    const built = buildWorld(data);
    if (!built) return show('Empty canvas');
    const { world, width, height } = built;
    root.replaceChildren(world);
    // The host has no width until the editor lays it out, so the scale follows its size.
    const fit = () => {
      const avail = root.clientWidth || width;
      const scale = Math.min(avail / width, maxHeight / height, 1);
      world.style.transform = `scale(${scale})`;
      root.style.height = `${Math.ceil(height * scale)}px`;
    };
    fit();
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(fit);
      observer.observe(root);
    }
  })();

  return () => {
    disposed = true;
    observer?.disconnect();
    root.remove();
  };
}
