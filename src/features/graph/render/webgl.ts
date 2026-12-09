import { DIAMOND_HALF, FLAG_DIAGRAM, LINK_PALETTE_SLOTS, SCREEN_RADIUS_GLSL, SQUARE_HALF, type Camera, type DrawOptions, type GraphRenderer } from './types';

/**
 * Hand-written WebGL2 renderer. Node positions live in an RG32F texture and node style (radius,
 * flags, entrance order) in an RGBA32F texture; every shader reads them with texelFetch, so links
 * are a static instance buffer, nodes and links are one instanced draw each, and a layout tick is a
 * single sub-image upload straight from the transferred positions array, with no copy. Pan and
 * zoom only change uniforms.
 */

const TEX_W = 2048;

const COMMON = /* glsl */ `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
uniform sampler2D u_pos;
uniform sampler2D u_style;
uniform sampler2D u_flags;
uniform vec2 u_view;
uniform vec2 u_cam;
uniform float u_zoom;
uniform float u_enter;
uniform float u_dim;
uniform int u_hover;
ivec2 texel(uint i) { return ivec2(int(i % ${TEX_W}u), int(i / ${TEX_W}u)); }
vec2 nodePos(uint i) { return texelFetch(u_pos, texel(i), 0).xy; }
// x radius, y flags, z entrance order.
vec4 nodeStyle(uint i) {
  ivec2 t = texel(i);
  vec4 s = texelFetch(u_style, t, 0);
  s.y = floor(texelFetch(u_flags, t, 0).r * 255.0 + 0.5);
  return s;
}
vec2 toScreen(vec2 w) { return (w - u_cam) * u_zoom + u_view * 0.5; }
vec4 toClip(vec2 s) { return vec4(s.x / u_view.x * 2.0 - 1.0, 1.0 - s.y / u_view.y * 2.0, 0.0, 1.0); }
bool hasFlag(float f, int bit) { return (int(f + 0.5) & bit) != 0; }
float entrance(float order) { return clamp((u_enter - order * 0.55) / 0.45, 0.0, 1.0); }
${SCREEN_RADIUS_GLSL}
`;

// Typed links read their color from a palette uniform by slot. A hidden type has alpha 0 and its
// links are moved off screen; typed links draw stronger than untyped ones so they stand out.
const LINK_TYPE_GLSL = /* glsl */ `
layout(location = 2) in uint a_type;
uniform vec4 u_types[${LINK_PALETTE_SLOTS}];
bool typeHidden() { return a_type > 0u && a_type < ${LINK_PALETTE_SLOTS}u && u_types[a_type].a <= 0.0; }
vec4 typeColor(vec4 base) {
  if (a_type == 0u || a_type >= ${LINK_PALETTE_SLOTS}u) return base;
  return vec4(u_types[a_type].rgb, min(1.0, max(base.a * 1.7, 0.32)));
}`;

const OFFSCREEN = 'gl_Position = vec4(2.0, 2.0, 2.0, 1.0)';

const NODE_VS = /* glsl */ `${COMMON}
layout(location = 0) in vec2 a_corner;
layout(location = 1) in vec4 a_color;
uniform int u_selected;
uniform vec4 u_ringColor;
uniform vec4 u_pinColor;
uniform float u_square;
uniform float u_hollow;
uniform float u_accentSel;
out float v_solid;
out float v_diamond;
out vec2 v_local;
out float v_r;
out vec4 v_color;
out float v_ring;
out vec4 v_ringColor;
void main() {
  uint i = uint(gl_InstanceID);
  vec4 st = nodeStyle(i);
  if (hasFlag(st.y, 4)) { ${OFFSCREEN}; return; }
  float e = entrance(st.z);
  float grow = 1.0 - pow(1.0 - e, 3.0);
  bool hovered = gl_InstanceID == u_hover;
  bool selected = gl_InstanceID == u_selected;
  bool solid = selected && u_accentSel > 0.5;
  bool diamond = hasFlag(st.y, ${FLAG_DIAGRAM});
  float r = radiusPx(st.x) * grow * (solid && u_hollow > 0.5 ? 1.2 : 1.0);
  bool pinned = hasFlag(st.y, 8);
  float ring = hovered ? 2.0 : selected ? (u_hollow > 0.5 ? 0.0 : 1.6) : pinned ? 1.0 : 0.0;
  float shapeExtent = diamond ? ${DIAMOND_HALF.toFixed(4)} : 1.0 + 0.13 * max(u_square, solid ? 1.0 : 0.0);
  float extent = r * shapeExtent + (ring > 0.0 ? 6.0 : 1.5);
  vec2 local = a_corner * extent;
  vec2 s = toScreen(nodePos(i));
  if (s.x + extent < 0.0 || s.y + extent < 0.0 || s.x - extent > u_view.x || s.y - extent > u_view.y) { ${OFFSCREEN}; return; }
  gl_Position = toClip(s + local);
  v_local = local;
  v_r = r;
  v_ring = ring;
  v_solid = solid ? 1.0 : 0.0;
  v_diamond = diamond ? 1.0 : 0.0;
  v_ringColor = pinned && !hovered && !selected ? u_pinColor : u_ringColor;
  if (hovered) v_ringColor.a *= max(u_dim, 0.35);
  float a = a_color.a * e;
  if (u_hover >= 0 && !hovered && !hasFlag(st.y, 2)) a *= 1.0 - 0.82 * u_dim;
  v_color = vec4(solid ? u_ringColor.rgb : a_color.rgb, a);
}`;

const NODE_FS = /* glsl */ `#version 300 es
precision highp float;
in vec2 v_local;
in float v_r;
in vec4 v_color;
in float v_ring;
in float v_solid;
in float v_diamond;
in vec4 v_ringColor;
uniform float u_dpr;
uniform float u_square;
uniform float u_hollow;
uniform vec4 u_bg;
uniform float u_corner;
out vec4 outColor;
void main() {
  // Squares use the Chebyshev distance, scaled so a square has its circle's area.
  float sq = max(u_square, v_solid);
  float d = mix(length(v_local), max(abs(v_local.x), abs(v_local.y)) / ${SQUARE_HALF.toFixed(4)}, sq);
  if (v_diamond > 0.5) {
    d = (abs(v_local.x) + abs(v_local.y)) / ${DIAMOND_HALF.toFixed(4)};
  } else if (sq > 0.5 && u_corner > 0.0) {
    float half_ = v_r * ${SQUARE_HALF.toFixed(4)};
    float rad = min(u_corner, half_ * 0.6);
    vec2 q = abs(v_local) - (half_ - rad);
    d = (length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - rad + half_) / ${SQUARE_HALF.toFixed(4)};
  }
  float fill = clamp((v_r - d) * u_dpr + 0.5, 0.0, 1.0);
  // A faint radial shade gives larger nodes some depth; small ones stay flat.
  float q = clamp(d / max(v_r, 1.0), 0.0, 1.0);
  vec3 rgb = v_color.rgb * (1.0 - 0.14 * q * q * clamp((v_r - 3.0) / 6.0, 0.0, 1.0));
  if (u_hollow > 0.5 && v_solid < 0.5) {
    // Hollow ring: the node color as a 1.5 px band over the background color.
    float band = clamp((d - (v_r - 1.5)) * u_dpr + 0.5, 0.0, 1.0);
    rgb = mix(u_bg.rgb, v_color.rgb, band);
  }
  vec4 c = vec4(rgb * v_color.a, v_color.a) * fill;
  if (v_ring > 0.0) {
    // A ring with a hairline gap, drawn behind the fill.
    float w = v_ring * 0.75;
    float center = v_r + 1.25 + w;
    float ring = clamp((w - abs(d - center)) * u_dpr + 0.5, 0.0, 1.0);
    c += vec4(v_ringColor.rgb, 1.0) * v_ringColor.a * ring * (1.0 - c.a);
  }
  if (c.a <= 0.002) discard;
  outColor = c;
}`;

const LINK_VS = /* glsl */ `${COMMON}
layout(location = 0) in vec2 a_vert;
layout(location = 1) in uvec2 a_link;
${LINK_TYPE_GLSL}
uniform float u_width;
uniform float u_arrowLen;
uniform vec4 u_color;
uniform vec4 u_hiColor;
uniform int u_pass;
uniform float u_dpr;
out float v_offset;
out float v_half;
out vec4 v_color;
void main() {
  vec4 SA = nodeStyle(a_link.x);
  vec4 SB = nodeStyle(a_link.y);
  if (hasFlag(SA.y, 4) || hasFlag(SB.y, 4) || typeHidden()) { ${OFFSCREEN}; return; }
  vec2 sa = toScreen(nodePos(a_link.x));
  vec2 sb = toScreen(nodePos(a_link.y));
  // Links with both ends beyond the same viewport edge cannot cross it.
  if ((sa.x < 0.0 && sb.x < 0.0) || (sa.y < 0.0 && sb.y < 0.0) || (sa.x > u_view.x && sb.x > u_view.x) || (sa.y > u_view.y && sb.y > u_view.y)) { ${OFFSCREEN}; return; }
  vec2 delta = sb - sa;
  float len = length(delta);
  float ra = radiusPx(SA.x);
  float rb = radiusPx(SB.x) + u_arrowLen;
  if (len < ra + rb + 0.5) { ${OFFSCREEN}; return; }
  vec2 dir = delta / len;
  vec2 nrm = vec2(-dir.y, dir.x);
  vec2 p0 = sa + dir * ra;
  vec2 p1 = sb - dir * rb;
  bool hi = u_hover >= 0 && (a_link.x == uint(u_hover) || a_link.y == uint(u_hover));
  // The hovered node's links are drawn in their own pass, on top and never thinned out.
  if (hi != (u_pass == 1)) { ${OFFSCREEN}; return; }
  float width = hi ? u_width + 0.35 * u_dim : u_width;
  // Half a device pixel of margin is enough for the antialiased edge.
  float half_ = max(width * 0.5, 0.5 / u_dpr) + 0.75 / u_dpr;
  vec2 p = mix(p0, p1, a_vert.x) + nrm * a_vert.y * half_;
  gl_Position = toClip(p);
  v_offset = a_vert.y * half_;
  v_half = width * 0.5;
  vec4 c = typeColor(u_color);
  if (hi) c = mix(c, u_hiColor, u_dim);
  else if (u_hover >= 0) c.a *= 1.0 - 0.85 * u_dim;
  c.a *= min(entrance(SA.z), entrance(SB.z));
  v_color = c;
}`;

const LINK_FS = /* glsl */ `#version 300 es
precision highp float;
in float v_offset;
in float v_half;
in vec4 v_color;
uniform float u_dpr;
out vec4 outColor;
void main() {
  // Hairlines thinner than a device pixel fade instead of shrinking, which avoids shimmer.
  float h = max(v_half, 0.5 / u_dpr);
  float cover = clamp((h - abs(v_offset)) * u_dpr + 0.5, 0.0, 1.0) * min(1.0, v_half * 2.0 * u_dpr);
  float a = v_color.a * cover;
  if (a <= 0.002) discard;
  outColor = vec4(v_color.rgb * a, a);
}`;

const ARROW_VS = /* glsl */ `${COMMON}
layout(location = 0) in vec2 a_vert;
layout(location = 1) in uvec2 a_link;
${LINK_TYPE_GLSL}
uniform float u_arrowLen;
uniform vec4 u_color;
uniform vec4 u_hiColor;
out vec4 v_color;
void main() {
  vec4 SA = nodeStyle(a_link.x);
  vec4 SB = nodeStyle(a_link.y);
  if (hasFlag(SA.y, 4) || hasFlag(SB.y, 4) || typeHidden()) { ${OFFSCREEN}; return; }
  vec2 sa = toScreen(nodePos(a_link.x));
  vec2 sb = toScreen(nodePos(a_link.y));
  if (sb.x < -20.0 || sb.y < -20.0 || sb.x > u_view.x + 20.0 || sb.y > u_view.y + 20.0) { ${OFFSCREEN}; return; }
  vec2 delta = sb - sa;
  float len = length(delta);
  float rb = radiusPx(SB.x);
  if (len < radiusPx(SA.x) + rb + u_arrowLen) { ${OFFSCREEN}; return; }
  vec2 dir = delta / len;
  vec2 nrm = vec2(-dir.y, dir.x);
  vec2 tip = sb - dir * (rb + 1.0);
  vec2 p = tip - dir * a_vert.x * u_arrowLen + nrm * a_vert.y * u_arrowLen * 0.42;
  gl_Position = toClip(p);
  bool hi = u_hover >= 0 && (a_link.x == uint(u_hover) || a_link.y == uint(u_hover));
  vec4 c = typeColor(u_color);
  if (hi) c = mix(c, u_hiColor, u_dim);
  else if (u_hover >= 0) c.a *= 1.0 - 0.85 * u_dim;
  c.a *= min(entrance(SA.z), entrance(SB.z));
  v_color = c;
}`;

const ARROW_FS = /* glsl */ `#version 300 es
precision highp float;
in vec4 v_color;
out vec4 outColor;
void main() { outColor = vec4(v_color.rgb * v_color.a, v_color.a); }`;

function compile(gl: WebGL2RenderingContext, vs: string, fs: string): WebGLProgram {
  const prog = gl.createProgram()!;
  const shaders: WebGLShader[] = [];
  for (const [type, src] of [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]] as const) {
    const sh = gl.createShader(type)!;
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) throw new Error(`graph shader: ${gl.getShaderInfoLog(sh)}`);
    gl.attachShader(prog, sh);
    shaders.push(sh);
  }
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(`graph program: ${gl.getProgramInfoLog(prog)}`);
  for (const sh of shaders) {
    gl.detachShader(prog, sh);
    gl.deleteShader(sh);
  }
  return prog;
}

type Uniforms = Record<string, WebGLUniformLocation | null>;

function uniforms(gl: WebGL2RenderingContext, prog: WebGLProgram, names: string[]): Uniforms {
  const out: Uniforms = {};
  for (const n of names) out[n] = gl.getUniformLocation(prog, n);
  return out;
}

const SHARED = ['u_pos', 'u_style', 'u_flags', 'u_view', 'u_cam', 'u_zoom', 'u_enter', 'u_dim', 'u_hover', 'u_dpr', 'u_linear'];

export class WebGLRenderer implements GraphRenderer {
  readonly kind = 'webgl2' as const;
  /** GPU name from WEBGL_debug_renderer_info, for diagnostics. */
  readonly gpu: string;
  private gl: WebGL2RenderingContext;
  private nodeProg: WebGLProgram;
  private linkProg: WebGLProgram;
  private arrowProg: WebGLProgram;
  private nodeU: Uniforms;
  private linkU: Uniforms;
  private arrowU: Uniforms;
  private nodeVao: WebGLVertexArrayObject;
  private linkVao: WebGLVertexArrayObject;
  private arrowVao: WebGLVertexArrayObject;
  private buffers: WebGLBuffer[] = [];
  private colorBuf: WebGLBuffer;
  private linkBuf: WebGLBuffer;
  private linkTypeBuf: WebGLBuffer;
  private hoverBuf: WebGLBuffer;
  private hoverTypeBuf: WebGLBuffer;
  private hoverTypes = new Uint8Array(4096);
  private palette = new Float32Array(LINK_PALETTE_SLOTS * 4);
  private hoverVao: WebGLVertexArrayObject;
  private hoverCount = 0;
  private posTex: WebGLTexture;
  private styleTex: WebGLTexture;
  private flagTex: WebGLTexture;
  private flags = new Uint8Array(0);
  private flagsDirty = false;
  private texRows = 0;
  private n = 0;
  private linkCount = 0;
  private style = new Float32Array(0);
  private pos: Float32Array | null = null;
  private posDirty = false;
  private styleDirty = false;
  private width = 1;
  private height = 1;
  private dpr = 1;

  static create(canvas: HTMLCanvasElement, allowSoftware = false): WebGLRenderer | null {
    try {
      const gl = canvas.getContext('webgl2', { antialias: false, alpha: true, premultipliedAlpha: true, preserveDrawingBuffer: false, powerPreference: 'high-performance' });
      if (!gl) return null;
      // Software rasterizers (SwiftShader, llvmpipe) draw instanced geometry far slower than
      // the 2D canvas path, which Chromium can still accelerate or defer to its raster threads.
      const info = gl.getExtension('WEBGL_debug_renderer_info');
      const name = String(info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER));
      if (!allowSoftware && /swiftshader|llvmpipe|softpipe|software/i.test(name)) {
        gl.getExtension('WEBGL_lose_context')?.loseContext();
        return null;
      }
      return new WebGLRenderer(gl, name);
    } catch (err) {
      console.warn('graph: WebGL2 unavailable, using 2D canvas', err);
      return null;
    }
  }

  private constructor(gl: WebGL2RenderingContext, gpu: string) {
    this.gl = gl;
    this.gpu = gpu;
    this.nodeProg = compile(gl, NODE_VS, NODE_FS);
    this.linkProg = compile(gl, LINK_VS, LINK_FS);
    this.arrowProg = compile(gl, ARROW_VS, ARROW_FS);
    this.nodeU = uniforms(gl, this.nodeProg, [...SHARED, 'u_selected', 'u_ringColor', 'u_pinColor', 'u_square', 'u_hollow', 'u_accentSel', 'u_bg', 'u_corner']);
    this.linkU = uniforms(gl, this.linkProg, [...SHARED, 'u_width', 'u_arrowLen', 'u_color', 'u_hiColor', 'u_pass', 'u_types']);
    this.arrowU = uniforms(gl, this.arrowProg, [...SHARED, 'u_arrowLen', 'u_color', 'u_hiColor', 'u_types']);

    const buffer = (data: Float32Array) => {
      const b = gl.createBuffer()!;
      gl.bindBuffer(gl.ARRAY_BUFFER, b);
      gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
      this.buffers.push(b);
      return b;
    };
    const quad = buffer(new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]));
    const strip = buffer(new Float32Array([0, -1, 1, -1, 0, 1, 1, 1]));
    const tri = buffer(new Float32Array([0, 0, 1, -1, 1, 1]));
    this.colorBuf = gl.createBuffer()!;
    this.linkBuf = gl.createBuffer()!;
    this.linkTypeBuf = gl.createBuffer()!;
    this.hoverBuf = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.hoverBuf);
    gl.bufferData(gl.ARRAY_BUFFER, 4096 * 8, gl.DYNAMIC_DRAW);
    this.hoverTypeBuf = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.hoverTypeBuf);
    gl.bufferData(gl.ARRAY_BUFFER, 4096, gl.DYNAMIC_DRAW);
    this.buffers.push(this.colorBuf, this.linkBuf, this.linkTypeBuf, this.hoverBuf, this.hoverTypeBuf);

    this.nodeVao = gl.createVertexArray()!;
    gl.bindVertexArray(this.nodeVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, quad);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.colorBuf);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 4, gl.UNSIGNED_BYTE, true, 0, 0);
    gl.vertexAttribDivisor(1, 1);

    const linkVao = (corner: WebGLBuffer, links = this.linkBuf, types = this.linkTypeBuf) => {
      const vao = gl.createVertexArray()!;
      gl.bindVertexArray(vao);
      gl.bindBuffer(gl.ARRAY_BUFFER, corner);
      gl.enableVertexAttribArray(0);
      gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
      gl.bindBuffer(gl.ARRAY_BUFFER, links);
      gl.enableVertexAttribArray(1);
      gl.vertexAttribIPointer(1, 2, gl.UNSIGNED_INT, 0, 0);
      gl.vertexAttribDivisor(1, 1);
      gl.bindBuffer(gl.ARRAY_BUFFER, types);
      gl.enableVertexAttribArray(2);
      gl.vertexAttribIPointer(2, 1, gl.UNSIGNED_BYTE, 0, 0);
      gl.vertexAttribDivisor(2, 1);
      return vao;
    };
    this.linkVao = linkVao(strip);
    this.arrowVao = linkVao(tri);
    this.hoverVao = linkVao(strip, this.hoverBuf, this.hoverTypeBuf);
    gl.bindVertexArray(null);

    const texture = () => {
      const t = gl.createTexture()!;
      gl.bindTexture(gl.TEXTURE_2D, t);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      return t;
    };
    this.posTex = texture();
    this.styleTex = texture();
    this.flagTex = texture();
  }

  resize(w: number, h: number, dpr: number): void {
    this.width = Math.max(1, w);
    this.height = Math.max(1, h);
    this.dpr = dpr;
    const c = this.gl.canvas as HTMLCanvasElement;
    c.width = Math.round(this.width * dpr);
    c.height = Math.round(this.height * dpr);
  }

  setTopology(n: number, links: Uint32Array, linkTypes?: Uint8Array | null): void {
    const gl = this.gl;
    this.n = n;
    this.linkCount = links.length / 2;
    // Types go through the same shuffle as the links, so each slot stays with its link.
    const shuffled = shuffledLinks(links, linkTypes && linkTypes.length === this.linkCount ? linkTypes : new Uint8Array(this.linkCount));
    gl.bindBuffer(gl.ARRAY_BUFFER, this.linkBuf);
    gl.bufferData(gl.ARRAY_BUFFER, links.length ? shuffled.links : new Uint32Array(2), gl.STATIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.linkTypeBuf);
    gl.bufferData(gl.ARRAY_BUFFER, links.length ? shuffled.types : new Uint8Array(4), gl.STATIC_DRAW);
    this.hoverCount = 0;
    if (this.style.length !== n * 4) this.style = new Float32Array(n * 4);
    if (this.flags.length !== n) this.flags = new Uint8Array(n);
    const rows = Math.max(1, Math.ceil(n / TEX_W));
    if (rows !== this.texRows) {
      // Storage is allocated once per size; ticks only upload sub-images.
      gl.bindTexture(gl.TEXTURE_2D, this.posTex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RG32F, TEX_W, rows, 0, gl.RG, gl.FLOAT, null);
      gl.bindTexture(gl.TEXTURE_2D, this.styleTex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, TEX_W, rows, 0, gl.RGBA, gl.FLOAT, null);
      gl.bindTexture(gl.TEXTURE_2D, this.flagTex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, TEX_W, rows, 0, gl.RED, gl.UNSIGNED_BYTE, null);
      this.texRows = rows;
    }
    this.pos = null;
    this.styleDirty = true;
    this.flagsDirty = true;
  }

  setNodeStyle(radii: Float32Array, colors: Uint8Array, enterOrder: Float32Array): void {
    const s = this.style;
    for (let i = 0; i < this.n; i++) {
      s[i * 4] = radii[i];
      s[i * 4 + 2] = enterOrder[i] ?? 0;
    }
    const gl = this.gl;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.colorBuf);
    gl.bufferData(gl.ARRAY_BUFFER, colors.length ? colors : new Uint8Array(4), gl.STATIC_DRAW);
    this.styleDirty = true;
  }

  setPositions(p: Float32Array): void {
    this.pos = p;
    this.posDirty = true;
  }

  setFlags(flags: Uint8Array): void {
    this.flags.set(flags.subarray(0, this.n));
    this.flagsDirty = true;
  }

  setLinkPalette(colors: Float32Array): void {
    this.palette.set(colors.subarray(0, this.palette.length));
  }

  /** Links of the hovered node as [source, target] pairs, drawn in their own pass. */
  setHighlightLinks(pairs: Uint32Array, count: number, types?: Uint8Array): void {
    const gl = this.gl;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.hoverBuf);
    const bytes = count * 8;
    if (bytes > gl.getBufferParameter(gl.ARRAY_BUFFER, gl.BUFFER_SIZE)) gl.bufferData(gl.ARRAY_BUFFER, Math.max(bytes, 8192) * 2, gl.DYNAMIC_DRAW);
    if (count) gl.bufferSubData(gl.ARRAY_BUFFER, 0, pairs, 0, count * 2);
    if (this.hoverTypes.length < count) this.hoverTypes = new Uint8Array(count * 2);
    if (types) this.hoverTypes.set(types.subarray(0, count));
    else this.hoverTypes.fill(0, 0, count);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.hoverTypeBuf);
    if (count > gl.getBufferParameter(gl.ARRAY_BUFFER, gl.BUFFER_SIZE)) gl.bufferData(gl.ARRAY_BUFFER, this.hoverTypes.length, gl.DYNAMIC_DRAW);
    if (count) gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.hoverTypes, 0, count);
    this.hoverCount = count;
  }

  /** Uploads `count` texels of `channels` floats each, as full rows plus one partial row. */
  private uploadRows(tex: WebGLTexture, format: number, channels: number, data: Float32Array | Uint8Array, count: number): void {
    const gl = this.gl;
    const type = data instanceof Uint8Array ? gl.UNSIGNED_BYTE : gl.FLOAT;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    const full = Math.floor(count / TEX_W);
    const rest = count - full * TEX_W;
    if (full) gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, TEX_W, full, format, type, data, 0);
    if (rest) gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, full, rest, 1, format, type, data, full * TEX_W * channels);
  }

  render(cam: Camera, o: DrawOptions): void {
    const gl = this.gl;
    const n = this.n;
    if (this.posDirty && this.pos && this.pos.length >= n * 2) {
      this.uploadRows(this.posTex, gl.RG, 2, this.pos, n);
      this.posDirty = false;
    }
    if (this.styleDirty) {
      this.uploadRows(this.styleTex, gl.RGBA, 4, this.style, n);
      this.styleDirty = false;
    }
    if (this.flagsDirty) {
      this.uploadRows(this.flagTex, gl.RED, 1, this.flags, n);
      this.flagsDirty = false;
    }
    gl.viewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    if (!n || !this.pos) return;
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.posTex);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.styleTex);
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, this.flagTex);
    const t = o.theme;
    const shared = (u: Uniforms) => {
      gl.uniform1i(u.u_pos, 0);
      gl.uniform1i(u.u_style, 1);
      gl.uniform1i(u.u_flags, 2);
      gl.uniform2f(u.u_view, this.width, this.height);
      gl.uniform2f(u.u_cam, cam.x, cam.y);
      gl.uniform1f(u.u_zoom, cam.zoom);
      gl.uniform1f(u.u_enter, o.enter);
      gl.uniform1f(u.u_dim, o.dim);
      gl.uniform1i(u.u_hover, o.hover);
      gl.uniform1f(u.u_dpr, this.dpr);
      gl.uniform1f(u.u_linear, o.linear ? 1 : 0);
    };
    const arrowLen = Math.min(11, Math.max(4, 7 * Math.sqrt(cam.zoom))) * Math.max(0.8, Math.sqrt(o.lineWidthPx));
    const showArrows = o.arrows && cam.zoom > 0.25;
    const line = t.line;

    if (this.linkCount) {
      // Level of detail: when links would cover the view many times over, draw a random subset
      // (links are shuffled once per topology) with alpha raised so the overall density matches.
      const f = Math.min(1, Math.max(0.02, o.linkFraction));
      const drawn = Math.max(1, Math.ceil(this.linkCount * f));
      const a = Math.min(1, line[3] * o.linkAlpha);
      const alpha = f < 1 ? Math.min(1, 1 - Math.pow(1 - a, 1 / f)) : a;
      gl.useProgram(this.linkProg);
      shared(this.linkU);
      gl.uniform1f(this.linkU.u_width, o.lineWidthPx);
      gl.uniform1f(this.linkU.u_arrowLen, showArrows ? arrowLen * 0.85 : 0);
      gl.uniform4f(this.linkU.u_color, line[0], line[1], line[2], alpha);
      // A hub's hundreds of highlighted links would flood the view at full strength.
      const hiAlpha = 0.72 * Math.max(0.22, Math.min(1, Math.sqrt(60 / Math.max(1, this.hoverCount))));
      gl.uniform4f(this.linkU.u_hiColor, t.lineHighlight[0], t.lineHighlight[1], t.lineHighlight[2], t.lineHighlight[3] * hiAlpha);
      gl.uniform1i(this.linkU.u_pass, 0);
      gl.uniform4fv(this.linkU.u_types, this.palette);
      gl.bindVertexArray(this.linkVao);
      if (!o.hideLinks) gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, drawn);
      if (o.hover >= 0 && this.hoverCount) {
        gl.uniform4f(this.linkU.u_color, line[0], line[1], line[2], a);
        gl.uniform1i(this.linkU.u_pass, 1);
        gl.bindVertexArray(this.hoverVao);
        gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, this.hoverCount);
      }

      if (showArrows && !o.hideLinks) {
        gl.useProgram(this.arrowProg);
        shared(this.arrowU);
        gl.uniform1f(this.arrowU.u_arrowLen, arrowLen);
        gl.uniform4f(this.arrowU.u_color, line[0], line[1], line[2], Math.min(1, line[3] * 1.6 * o.linkAlpha));
        gl.uniform4f(this.arrowU.u_hiColor, ...t.lineHighlight);
        gl.uniform4fv(this.arrowU.u_types, this.palette);
        gl.bindVertexArray(this.arrowVao);
        gl.drawArraysInstanced(gl.TRIANGLES, 0, 3, this.linkCount);
      }
    }

    gl.useProgram(this.nodeProg);
    shared(this.nodeU);
    gl.uniform1i(this.nodeU.u_selected, o.selected);
    gl.uniform1f(this.nodeU.u_square, o.square ? 1 : 0);
    gl.uniform1f(this.nodeU.u_hollow, o.ring ? 1 : 0);
    gl.uniform1f(this.nodeU.u_accentSel, o.accentSelected ? 1 : 0);
    gl.uniform4f(this.nodeU.u_bg, ...t.bg);
    gl.uniform1f(this.nodeU.u_corner, t.nodeRadius);
    gl.uniform4f(this.nodeU.u_ringColor, ...t.accent);
    gl.uniform4f(this.nodeU.u_pinColor, t.text[0], t.text[1], t.text[2], 0.45);
    gl.bindVertexArray(this.nodeVao);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, n);
    gl.bindVertexArray(null);
  }

  dispose(): void {
    const gl = this.gl;
    gl.deleteTexture(this.posTex);
    gl.deleteTexture(this.styleTex);
    gl.deleteTexture(this.flagTex);
    gl.deleteVertexArray(this.hoverVao);
    for (const b of this.buffers) gl.deleteBuffer(b);
    gl.deleteVertexArray(this.nodeVao);
    gl.deleteVertexArray(this.linkVao);
    gl.deleteVertexArray(this.arrowVao);
    gl.deleteProgram(this.nodeProg);
    gl.deleteProgram(this.linkProg);
    gl.deleteProgram(this.arrowProg);
    gl.getExtension('WEBGL_lose_context')?.loseContext();
  }
}

/** Link pairs and their types in a fixed pseudo-random order, so any prefix is an unbiased sample for level of detail. */
export function shuffledLinks(links: Uint32Array, linkTypes: Uint8Array): { links: Uint32Array; types: Uint8Array } {
  const out = links.slice();
  const types = linkTypes.slice();
  const m = out.length >> 1;
  let seed = 0x2545f491;
  for (let i = m - 1; i > 0; i--) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    const j = seed % (i + 1);
    const a = out[i * 2];
    const b = out[i * 2 + 1];
    out[i * 2] = out[j * 2];
    out[i * 2 + 1] = out[j * 2 + 1];
    out[j * 2] = a;
    out[j * 2 + 1] = b;
    const t = types[i];
    types[i] = types[j];
    types[j] = t;
  }
  return { links: out, types };
}
