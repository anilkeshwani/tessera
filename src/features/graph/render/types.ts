/** RGBA in 0..1, straight (not premultiplied) alpha. */
export type Rgba = [number, number, number, number];

export interface GraphTheme {
  bg: Rgba;
  line: Rgba;
  lineHighlight: Rgba;
  text: Rgba;
  accent: Rgba;
  note: Rgba;
  unresolved: Rgba;
  attachment: Rgba;
  tag: Rgba;
  /** Link type colors, indexed by `linkTypeSlot`. */
  linkTypes: Rgba[];
  /** Folder glazes `--glaze-1` to `--glaze-9` (layout option `folderColor`). */
  glazes: Rgba[];
  font: string;
  /** Family of node labels (token `--gr-label-font`); falls back to `font`. */
  labelFont: string;
  /** Corner radius of square nodes in CSS px (token `--gr-node-radius`); 0 keeps sharp corners. */
  nodeRadius: number;
  /** Folder captions in the global graph (token `--gr-captions: 1`). */
  captions: boolean;
  /** Canvas font shorthand, letter spacing in px and color of folder captions. */
  captionFont: string;
  captionSpacing: number;
  captionColor: Rgba;
  /** Zoomed node radius in CSS px above which a label starts to show (token `--gr-label-threshold`). */
  labelThreshold: number;
  /** Node radius is `base + spread * ln(1 + links)` in world units (tokens `--gr-node-base`, `--gr-node-spread`). */
  nodeBase: number;
  nodeSpread: number;
  /** Radius follows each note's rank by link count, so the size range stays visible when counts are close (token `--gr-node-rank: 1`). */
  nodeRank: boolean;
}

/** Slots in the link type palette; slot 0 stands for untyped links. */
export const LINK_PALETTE_SLOTS = 32;

/** World point at the viewport center plus scale (CSS pixels per world unit). */
export interface Camera {
  x: number;
  y: number;
  zoom: number;
}

export const FLAG_DIM = 1;
/** Neighbor of the hovered node. */
export const FLAG_HIGHLIGHT = 2;
export const FLAG_HIDDEN = 4;
export const FLAG_PINNED = 8;
export const FLAG_DIAGRAM = 16;

export interface DrawOptions {
  arrows: boolean;
  /** Link width in CSS pixels at the current zoom. */
  lineWidthPx: number;
  /** Hovered or focused node, -1 for none. Links touching it are drawn highlighted. */
  hover: number;
  /** Selected node (the active note), drawn with a ring; -1 for none. */
  selected: number;
  /** 0..1: how far non-highlighted items have faded while something is hovered. */
  dim: number;
  /** Multiplies the link color's alpha; lower when many links overlap. */
  linkAlpha: number;
  /** Share of links to draw, 0..1; below 1 when links would cover the view many times over. */
  linkFraction: number;
  /** Entrance animation progress, 0..1. */
  enter: number;
  theme: GraphTheme;
  /** Draw nodes as squares of the same area as their circle (layout option `graphNodes: square`). */
  square?: boolean;
  /** Draw nodes as hollow rings in their color (layout option `graphNodes: ring`); implies squares for the selected node. */
  ring?: boolean;
  /** Draw the selected node in the accent color instead of its own (square and ring nodes). */
  accentSelected?: boolean;
  /** Skip ordinary links and draw only those of the hovered node (mosaic). */
  hideLinks?: boolean;
  /** Node radius grows in step with zoom, so tiles stay on their lattice (mosaic). */
  linear?: boolean;
}

/** Half side of a square node with the area of a circle of radius 1: sqrt(pi) / 2. */
export const SQUARE_HALF = 0.8862;
export const DIAMOND_HALF = Math.sqrt(Math.PI / 2);

/**
 * Draws nodes and links. Topology and colors change rarely; positions change on every layout
 * tick; the camera changes on every pan frame and costs only uniforms in the WebGL renderer.
 */
export interface GraphRenderer {
  readonly kind: 'webgl2' | 'canvas2d';
  resize(cssWidth: number, cssHeight: number, dpr: number): void;
  /** `linkTypes` holds one palette slot per link (0 untyped), in the order of `links`. */
  setTopology(nodeCount: number, links: Uint32Array, linkTypes?: Uint8Array | null): void;
  /**
   * RGBA per palette slot (LINK_PALETTE_SLOTS * 4 floats, slot 0 unused). Typed links take their
   * slot's color; a slot with alpha 0 hides its links.
   */
  setLinkPalette(colors: Float32Array): void;
  /** Per node: radius in world units, RGBA bytes and entrance order (0 first .. 1 last). */
  setNodeStyle(radii: Float32Array, colors: Uint8Array, enterOrder: Float32Array): void;
  /** Interleaved x, y per node. The renderer may keep a reference until the next call. */
  setPositions(positions: Float32Array): void;
  /** Per node bit flags (FLAG_*). */
  setFlags(flags: Uint8Array): void;
  /** Links of the hovered node as [source, target] pairs (the first `count`) with their palette slots, drawn on top. */
  setHighlightLinks(pairs: Uint32Array, count: number, types?: Uint8Array): void;
  render(cam: Camera, opts: DrawOptions): void;
  dispose(): void;
}

/** Minimum on-screen node radius so far-zoomed graphs stay visible. */
export const MIN_RADIUS_PX = 1.4;

/**
 * On-screen radius of a node of world radius `r`. Nodes scale with zoom up to 1x, then with its
 * square root, so zooming in spreads nodes apart instead of inflating them, and the result is
 * capped so hubs stay discs instead of filling the view. Mirrored in the WebGL shaders.
 */
export function screenRadius(r: number, zoom: number, linear = false): number {
  if (linear) return Math.max(r * zoom, MIN_RADIUS_PX);
  const s = zoom <= 1 ? r * zoom : r * Math.sqrt(zoom);
  return Math.min(Math.max(s, MIN_RADIUS_PX), 12 + r * 0.6);
}

export const SCREEN_RADIUS_GLSL = /* glsl */ `
uniform float u_linear;
float radiusPx(float r) {
  if (u_linear > 0.5) return max(r * u_zoom, ${MIN_RADIUS_PX.toFixed(2)});
  float s = u_zoom <= 1.0 ? r * u_zoom : r * sqrt(u_zoom);
  return min(max(s, ${MIN_RADIUS_PX.toFixed(2)}), 12.0 + r * 0.6);
}`;
