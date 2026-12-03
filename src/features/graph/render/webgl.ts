import { FLAG_HIDDEN, MIN_RADIUS_PX, type Camera, type DrawOptions, type GraphRenderer } from './types';

/**
 * Hand-written WebGL2 renderer. Node state (x, y, radius, flags) lives in one RGBA32F texture
 * that every shader reads with texelFetch, so links are a static index buffer and a layout tick
 * is a single texture upload. Pan and zoom only change uniforms.
 */

const TEX_W = 2048;

const COMMON = /* glsl */ `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
uniform sampler2D u_nodes;
uniform vec2 u_view;
uniform vec2 u_cam;
uniform float u_zoom;
uniform float u_minR;
vec4 node(uint i) {
  return texelFetch(u_nodes, ivec2(int(i % ${TEX_W}u), int(i / ${TEX_W}u)), 0);
}
vec2 toScreen(vec2 w) { return (w - u_cam) * u_zoom + u_view * 0.5; }
vec4 toClip(vec2 s) { return vec4(s.x / u_view.x * 2.0 - 1.0, 1.0 - s.y / u_view.y * 2.0, 0.0, 1.0); }
bool hasFlag(float f, int bit) { return (int(f + 0.5) & bit) != 0; }
float radiusPx(float r) { return max(r * u_zoom, u_minR); }
`;

const NODE_VS = /* glsl */ `${COMMON}
layout(location = 0) in vec2 a_corner;
layout(location = 1) in vec4 a_color;
uniform int u_hover;
uniform float u_dim;
out vec2 v_local;
out float v_r;
out vec4 v_color;
out float v_ring;
void main() {
  uint i = uint(gl_InstanceID);
  vec4 d = node(i);
  if (hasFlag(d.w, 4)) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
  float r = radiusPx(d.z);
  bool hovered = gl_InstanceID == u_hover;
  float extent = r + (hovered ? 5.0 : 1.5);
  vec2 local = a_corner * extent;
  gl_Position = toClip(toScreen(d.xy) + local);
  v_local = local;
  v_r = r;
  v_ring = hovered ? 1.0 : 0.0;
  float a = a_color.a;
  if (hasFlag(d.w, 1)) a *= u_dim;
  v_color = vec4(a_color.rgb, a);
}`;

const NODE_FS = /* glsl */ `#version 300 es
precision highp float;
in vec2 v_local;
in float v_r;
in vec4 v_color;
in float v_ring;
uniform vec4 u_ringColor;
uniform float u_dpr;
out vec4 outColor;
void main() {
  float d = length(v_local);
  float fill = clamp((v_r - d) * u_dpr + 0.5, 0.0, 1.0);
  vec4 c = vec4(v_color.rgb * v_color.a, v_color.a) * fill;
  if (v_ring > 0.5) {
    float ring = clamp((1.0 - abs(d - (v_r + 2.75))) * u_dpr + 0.5, 0.0, 1.0);
    c = c + vec4(u_ringColor.rgb, 1.0) * u_ringColor.a * ring * (1.0 - c.a);
  }
  if (c.a <= 0.002) discard;
  outColor = c;
}`;

const LINK_VS = /* glsl */ `${COMMON}
layout(location = 0) in vec2 a_vert;
layout(location = 1) in uvec2 a_link;
uniform float u_width;
uniform float u_arrowLen;
uniform int u_hover;
uniform float u_dim;
uniform vec4 u_color;
uniform vec4 u_hiColor;
out float v_offset;
out float v_half;
out vec4 v_color;
void main() {
  vec4 A = node(a_link.x);
  vec4 B = node(a_link.y);
  if (hasFlag(A.w, 4) || hasFlag(B.w, 4)) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
  vec2 sa = toScreen(A.xy);
  vec2 sb = toScreen(B.xy);
  vec2 delta = sb - sa;
  float len = length(delta);
  float ra = radiusPx(A.z);
  float rb = radiusPx(B.z) + u_arrowLen;
  if (len < ra + rb + 0.5) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
  vec2 dir = delta / len;
  vec2 nrm = vec2(-dir.y, dir.x);
  vec2 p0 = sa + dir * ra;
  vec2 p1 = sb - dir * rb;
  float half_ = u_width * 0.5 + 1.0;
  vec2 p = mix(p0, p1, a_vert.x) + nrm * a_vert.y * half_;
  gl_Position = toClip(p);
  v_offset = a_vert.y * half_;
  v_half = u_width * 0.5;
  bool hi = u_hover >= 0 && (a_link.x == uint(u_hover) || a_link.y == uint(u_hover));
  vec4 c = hi ? u_hiColor : u_color;
  if (u_hover >= 0 && !hi) c.a *= u_dim;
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
uniform float u_arrowLen;
uniform int u_hover;
uniform float u_dim;
uniform vec4 u_color;
uniform vec4 u_hiColor;
out vec4 v_color;
void main() {
  vec4 A = node(a_link.x);
  vec4 B = node(a_link.y);
  if (hasFlag(A.w, 4) || hasFlag(B.w, 4)) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
  vec2 sa = toScreen(A.xy);
  vec2 sb = toScreen(B.xy);
  vec2 delta = sb - sa;
  float len = length(delta);
  float rb = radiusPx(B.z);
  if (len < radiusPx(A.z) + rb + u_arrowLen) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
  vec2 dir = delta / len;
  vec2 nrm = vec2(-dir.y, dir.x);
  vec2 tip = sb - dir * (rb + 0.5);
  vec2 p = tip - dir * a_vert.x * u_arrowLen + nrm * a_vert.y * u_arrowLen * 0.5;
  gl_Position = toClip(p);
  bool hi = u_hover >= 0 && (a_link.x == uint(u_hover) || a_link.y == uint(u_hover));
  vec4 c = hi ? u_hiColor : u_color;
  if (u_hover >= 0 && !hi) c.a *= u_dim;
  v_color = c;
}`;

const ARROW_FS = /* glsl */ `#version 300 es
precision highp float;
in vec4 v_color;
out vec4 outColor;
void main() { outColor = vec4(v_color.rgb * v_color.a, v_color.a); }`;

function compile(gl: WebGL2RenderingContext, vs: string, fs: string): WebGLProgram {
  const prog = gl.createProgram()!;
  for (const [type, src] of [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]] as const) {
    const sh = gl.createShader(type)!;
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) throw new Error(`graph shader: ${gl.getShaderInfoLog(sh)}`);
    gl.attachShader(prog, sh);
  }
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(`graph program: ${gl.getProgramInfoLog(prog)}`);
  return prog;
}

type Uniforms = Record<string, WebGLUniformLocation | null>;

function uniforms(gl: WebGL2RenderingContext, prog: WebGLProgram, names: string[]): Uniforms {
  const out: Uniforms = {};
  for (const n of names) out[n] = gl.getUniformLocation(prog, n);
  return out;
}

const SHARED = ['u_nodes', 'u_view', 'u_cam', 'u_zoom', 'u_minR', 'u_hover', 'u_dim', 'u_dpr'];

export class WebGLRenderer implements GraphRenderer {
  readonly kind = 'webgl2' as const;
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
  private colorBuf: WebGLBuffer;
  private linkBuf: WebGLBuffer;
  private tex: WebGLTexture;
  private texRows = 0;
  private n = 0;
  private linkCount = 0;
  private data = new Float32Array(0);
  private dirty = false;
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
      return new WebGLRenderer(gl);
    } catch (err) {
      console.warn('graph: WebGL2 unavailable, using 2D canvas', err);
      return null;
    }
  }

  private constructor(gl: WebGL2RenderingContext) {
    this.gl = gl;
    this.nodeProg = compile(gl, NODE_VS, NODE_FS);
    this.linkProg = compile(gl, LINK_VS, LINK_FS);
    this.arrowProg = compile(gl, ARROW_VS, ARROW_FS);
    this.nodeU = uniforms(gl, this.nodeProg, [...SHARED, 'u_ringColor']);
    this.linkU = uniforms(gl, this.linkProg, [...SHARED, 'u_width', 'u_arrowLen', 'u_color', 'u_hiColor']);
    this.arrowU = uniforms(gl, this.arrowProg, [...SHARED, 'u_arrowLen', 'u_color', 'u_hiColor']);

    const quad = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, quad);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    const strip = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, strip);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, -1, 1, -1, 0, 1, 1, 1]), gl.STATIC_DRAW);
    const tri = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, tri);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, -1, 1, 1]), gl.STATIC_DRAW);

    this.colorBuf = gl.createBuffer()!;
    this.linkBuf = gl.createBuffer()!;

    this.nodeVao = gl.createVertexArray()!;
    gl.bindVertexArray(this.nodeVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, quad);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.colorBuf);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 4, gl.UNSIGNED_BYTE, true, 0, 0);
    gl.vertexAttribDivisor(1, 1);

    const linkVao = (corner: WebGLBuffer) => {
      const vao = gl.createVertexArray()!;
      gl.bindVertexArray(vao);
      gl.bindBuffer(gl.ARRAY_BUFFER, corner);
      gl.enableVertexAttribArray(0);
      gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.linkBuf);
      gl.enableVertexAttribArray(1);
      gl.vertexAttribIPointer(1, 2, gl.UNSIGNED_INT, 0, 0);
      gl.vertexAttribDivisor(1, 1);
      return vao;
    };
    this.linkVao = linkVao(strip);
    this.arrowVao = linkVao(tri);
    gl.bindVertexArray(null);

    this.tex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, this.tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  }

  resize(w: number, h: number, dpr: number): void {
    this.width = Math.max(1, w);
    this.height = Math.max(1, h);
    this.dpr = dpr;
    const c = this.gl.canvas as HTMLCanvasElement;
    c.width = Math.round(this.width * dpr);
    c.height = Math.round(this.height * dpr);
  }

  setTopology(n: number, links: Uint32Array): void {
    const gl = this.gl;
    this.n = n;
    this.linkCount = links.length / 2;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.linkBuf);
    gl.bufferData(gl.ARRAY_BUFFER, links.length ? links : new Uint32Array(2), gl.STATIC_DRAW);
    if (this.data.length !== n * 4) {
      const next = new Float32Array(n * 4);
      next.set(this.data.subarray(0, Math.min(this.data.length, next.length)));
      this.data = next;
    }
    this.dirty = true;
  }

  setNodeStyle(radii: Float32Array, colors: Uint8Array): void {
    for (let i = 0; i < this.n; i++) this.data[i * 4 + 2] = radii[i];
    const gl = this.gl;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.colorBuf);
    gl.bufferData(gl.ARRAY_BUFFER, colors.length ? colors : new Uint8Array(4), gl.STATIC_DRAW);
    this.dirty = true;
  }

  setPositions(p: Float32Array): void {
    const n = Math.min(this.n, p.length / 2);
    const d = this.data;
    for (let i = 0; i < n; i++) {
      d[i * 4] = p[i * 2];
      d[i * 4 + 1] = p[i * 2 + 1];
    }
    this.dirty = true;
  }

  setFlags(flags: Uint8Array): void {
    for (let i = 0; i < this.n; i++) this.data[i * 4 + 3] = flags[i];
    this.dirty = true;
  }

  private upload(): void {
    const gl = this.gl;
    const rows = Math.max(1, Math.ceil(this.n / TEX_W));
    const padded = rows * TEX_W * 4;
    let src = this.data;
    if (src.length !== padded) {
      src = new Float32Array(padded);
      src.set(this.data);
      // Pad texels are flagged hidden so stray reads never draw.
      for (let i = this.n; i < rows * TEX_W; i++) src[i * 4 + 3] = FLAG_HIDDEN;
    }
    gl.bindTexture(gl.TEXTURE_2D, this.tex);
    if (rows !== this.texRows) {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, TEX_W, rows, 0, gl.RGBA, gl.FLOAT, src);
      this.texRows = rows;
    } else {
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, TEX_W, rows, gl.RGBA, gl.FLOAT, src);
    }
    this.dirty = false;
  }

  render(cam: Camera, o: DrawOptions): void {
    const gl = this.gl;
    if (this.dirty) this.upload();
    gl.viewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    if (!this.n) return;
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.tex);
    const t = o.theme;
    const dim = o.dimming ? 0.16 : 1;
    const shared = (u: Uniforms) => {
      gl.uniform1i(u.u_nodes, 0);
      gl.uniform2f(u.u_view, this.width, this.height);
      gl.uniform2f(u.u_cam, cam.x, cam.y);
      gl.uniform1f(u.u_zoom, cam.zoom);
      gl.uniform1f(u.u_minR, MIN_RADIUS_PX);
      gl.uniform1i(u.u_hover, o.hover);
      gl.uniform1f(u.u_dim, dim);
      gl.uniform1f(u.u_dpr, this.dpr);
    };
    const arrowLen = o.arrows ? Math.min(10, Math.max(4, 7 * Math.sqrt(cam.zoom))) * Math.max(0.8, Math.sqrt(o.lineWidthPx)) : 0;
    const showArrows = o.arrows && cam.zoom > 0.25;

    if (this.linkCount) {
      gl.useProgram(this.linkProg);
      shared(this.linkU);
      gl.uniform1f(this.linkU.u_width, o.lineWidthPx);
      gl.uniform1f(this.linkU.u_arrowLen, showArrows ? arrowLen * 0.85 : 0);
      gl.uniform4f(this.linkU.u_color, ...t.line);
      gl.uniform4f(this.linkU.u_hiColor, ...t.lineHighlight);
      gl.bindVertexArray(this.linkVao);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, this.linkCount);

      if (showArrows) {
        gl.useProgram(this.arrowProg);
        shared(this.arrowU);
        gl.uniform1f(this.arrowU.u_arrowLen, arrowLen);
        gl.uniform4f(this.arrowU.u_color, t.line[0], t.line[1], t.line[2], Math.min(1, t.line[3] * 1.6));
        gl.uniform4f(this.arrowU.u_hiColor, ...t.lineHighlight);
        gl.bindVertexArray(this.arrowVao);
        gl.drawArraysInstanced(gl.TRIANGLES, 0, 3, this.linkCount);
      }
    }

    gl.useProgram(this.nodeProg);
    shared(this.nodeU);
    gl.uniform4f(this.nodeU.u_ringColor, ...t.accent);
    gl.bindVertexArray(this.nodeVao);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, this.n);
    gl.bindVertexArray(null);
  }

  dispose(): void {
    const gl = this.gl;
    gl.deleteTexture(this.tex);
    gl.deleteBuffer(this.colorBuf);
    gl.deleteBuffer(this.linkBuf);
    gl.deleteProgram(this.nodeProg);
    gl.deleteProgram(this.linkProg);
    gl.deleteProgram(this.arrowProg);
    gl.getExtension('WEBGL_lose_context')?.loseContext();
  }
}
