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
  font: string;
}

/** World point at the viewport center plus scale (CSS pixels per world unit). */
export interface Camera {
  x: number;
  y: number;
  zoom: number;
}

export const FLAG_DIM = 1;
export const FLAG_HIGHLIGHT = 2;
export const FLAG_HIDDEN = 4;

export interface DrawOptions {
  arrows: boolean;
  /** Link width in CSS pixels at the current zoom. */
  lineWidthPx: number;
  /** Hovered or focused node, -1 for none. Links touching it are drawn highlighted. */
  hover: number;
  /** True while something is hovered, so non-highlighted items fade. */
  dimming: boolean;
  theme: GraphTheme;
}

/**
 * Draws nodes and links. Topology and colors change rarely; positions change on every layout
 * tick; the camera changes on every pan frame and costs only uniforms in the WebGL renderer.
 */
export interface GraphRenderer {
  readonly kind: 'webgl2' | 'canvas2d';
  resize(cssWidth: number, cssHeight: number, dpr: number): void;
  setTopology(nodeCount: number, links: Uint32Array): void;
  /** Per node: radius in world units and RGBA bytes. */
  setNodeStyle(radii: Float32Array, colors: Uint8Array): void;
  /** Interleaved x, y per node. */
  setPositions(positions: Float32Array): void;
  /** Per node bit flags (FLAG_*). */
  setFlags(flags: Uint8Array): void;
  render(cam: Camera, opts: DrawOptions): void;
  dispose(): void;
}

/** Minimum on-screen node radius so far-zoomed graphs stay visible. */
export const MIN_RADIUS_PX = 1.4;
