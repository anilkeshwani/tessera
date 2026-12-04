const FALLBACK = { bg: '#ffffff', bg2: '#f6f6f4', border: '#cfcfcb', text: '#1f2024', muted: '#63656d', accent: '#7c6cf0', font: 'sans-serif' };

/** Builds Mermaid `themeVariables` from a map of computed CSS custom properties. Missing values fall back to light defaults. */
export function mermaidThemeVariables(get: (name: string) => string): Record<string, string> {
  const v = (name: string, fb: string) => get(name).trim() || fb;
  const bg = v('--bg-primary', FALLBACK.bg);
  const bg2 = v('--bg-secondary', FALLBACK.bg2);
  const border = v('--border-strong', FALLBACK.border);
  const text = v('--text-normal', FALLBACK.text);
  const muted = v('--text-muted', FALLBACK.muted);
  const accent = v('--text-accent', FALLBACK.accent);
  return {
    background: bg,
    fontFamily: v('--font-text', FALLBACK.font),
    primaryColor: bg2,
    primaryTextColor: text,
    primaryBorderColor: border,
    secondaryColor: bg2,
    tertiaryColor: bg,
    lineColor: muted,
    textColor: text,
    mainBkg: bg2,
    nodeBorder: border,
    clusterBkg: bg,
    clusterBorder: border,
    titleColor: text,
    edgeLabelBackground: bg,
    noteBkgColor: bg2,
    noteTextColor: text,
    noteBorderColor: border,
    actorBkg: bg2,
    actorBorder: border,
    actorTextColor: text,
    signalColor: muted,
    signalTextColor: text,
    labelBoxBkgColor: bg2,
    labelBoxBorderColor: border,
    labelTextColor: text,
    loopTextColor: text,
    activationBkgColor: accent,
    activationBorderColor: border,
  };
}

/* ------------------------------------------------------------------------------------------------
 * Full theme derivation for Mermaid's `base` theme. Every color is resolved to sRGB first, because
 * Mermaid runs khroma math on its variables and cannot read `hsl(...)` or `color-mix(...)` text.
 * ---------------------------------------------------------------------------------------------- */

/** An sRGB color with 0-255 channels and alpha in 0-1. */
export interface Rgba {
  r: number;
  g: number;
  b: number;
  a: number;
}

/** WCAG AA for normal text, plus headroom so hex rounding cannot land at 4.49. */
export const MIN_CONTRAST = 4.6;

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));

const NAMED: Record<string, Rgba> = {
  black: { r: 0, g: 0, b: 0, a: 1 },
  white: { r: 255, g: 255, b: 255, a: 1 },
  transparent: { r: 0, g: 0, b: 0, a: 0 },
};

/** Splits the arguments of a CSS function at top-level commas (or whitespace when there are none). */
function splitArgs(body: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let cur = '';
  for (const ch of body) {
    if (ch === '(') depth++;
    if (ch === ')') depth--;
    if (ch === ',' && depth === 0) {
      out.push(cur.trim());
      cur = '';
    } else cur += ch;
  }
  out.push(cur.trim());
  return out;
}

function channel(s: string, scale: number): number {
  return s.endsWith('%') ? (parseFloat(s) / 100) * scale : parseFloat(s);
}

function alphaOf(s: string | undefined): number {
  if (s === undefined || s === '') return 1;
  return clamp(s.endsWith('%') ? parseFloat(s) / 100 : parseFloat(s), 0, 1);
}

function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  const k = (n: number) => (n + h / 30) % 12;
  const a = s * Math.min(l, 1 - l);
  const f = (n: number) => l - a * Math.max(-1, Math.min(k(n) - 3, 9 - k(n), 1));
  return [f(0) * 255, f(8) * 255, f(4) * 255];
}

/**
 * Parses the CSS color syntaxes that computed styles and theme tokens use: hex, rgb(), hsl(),
 * color(srgb ...), color-mix(in srgb, ...) and a few keywords. Returns null for anything else.
 * This is the fallback path when no canvas is available (unit tests, workers).
 */
export function parseColor(input: string): Rgba | null {
  const s = input.trim().toLowerCase();
  if (!s) return null;
  if (s in NAMED) return { ...NAMED[s] };
  const hex = /^#([0-9a-f]{3,8})$/.exec(s);
  if (hex) {
    let h = hex[1];
    if (h.length === 3 || h.length === 4) h = [...h].map((c) => c + c).join('');
    if (h.length !== 6 && h.length !== 8) return null;
    const n = (i: number) => parseInt(h.slice(i, i + 2), 16);
    return { r: n(0), g: n(2), b: n(4), a: h.length === 8 ? n(6) / 255 : 1 };
  }
  const fn = /^([a-z-]+)\((.*)\)$/.exec(s);
  if (!fn) return null;
  const [, name, body] = fn;
  if (name === 'color-mix') {
    const args = splitArgs(body);
    if (args.length !== 3 || !/^in srgb$/.test(args[0])) return null;
    const part = (a: string) => {
      const m = /^(.*?)(?:\s+([\d.]+)%)?$/.exec(a.trim())!;
      return { color: parseColor(m[1]), pct: m[2] === undefined ? undefined : parseFloat(m[2]) / 100 };
    };
    const p1 = part(args[1]);
    const p2 = part(args[2]);
    if (!p1.color || !p2.color) return null;
    let w1 = p1.pct ?? (p2.pct === undefined ? 0.5 : 1 - p2.pct);
    let w2 = p2.pct ?? 1 - w1;
    const sum = w1 + w2;
    if (sum <= 0) return null;
    w1 /= sum;
    w2 /= sum;
    const a = p1.color.a * w1 + p2.color.a * w2;
    if (a === 0) return { r: 0, g: 0, b: 0, a: 0 };
    // CSS color-mix mixes premultiplied channels.
    const ch = (k: 'r' | 'g' | 'b') => (p1.color![k] * p1.color!.a * w1 + p2.color![k] * p2.color!.a * w2) / a;
    const alphaScale = Math.min(1, sum);
    return { r: ch('r'), g: ch('g'), b: ch('b'), a: a * alphaScale };
  }
  // Modern space syntax: "r g b / a"; legacy comma syntax: "r, g, b, a".
  const parts = body.includes(',') ? splitArgs(body) : body.split('/').map((x) => x.trim());
  let comps: string[];
  let alpha: string | undefined;
  if (body.includes(',')) {
    comps = parts.slice(0, 3);
    alpha = parts[3];
  } else {
    comps = parts[0].split(/\s+/);
    alpha = parts[1];
  }
  if (name === 'rgb' || name === 'rgba') {
    if (comps.length < 3) return null;
    return { r: channel(comps[0], 255), g: channel(comps[1], 255), b: channel(comps[2], 255), a: alphaOf(alpha) };
  }
  if (name === 'hsl' || name === 'hsla') {
    if (comps.length < 3) return null;
    const [r, g, b] = hslToRgb(((parseFloat(comps[0]) % 360) + 360) % 360, channel(comps[1], 1) / (comps[1].endsWith('%') ? 1 : 100), channel(comps[2], 1) / (comps[2].endsWith('%') ? 1 : 100));
    return { r, g, b, a: alphaOf(alpha) };
  }
  if (name === 'color') {
    if (comps[0] !== 'srgb' || comps.length < 4) return null;
    return { r: channel(comps[1], 1) * 255, g: channel(comps[2], 1) * 255, b: channel(comps[3], 1) * 255, a: alphaOf(alpha) };
  }
  return null;
}

/** Lowercase `#rrggbb`, or `rgba(...)` when the color is translucent. */
export function formatColor(c: Rgba): string {
  const r = Math.round(clamp(c.r, 0, 255));
  const g = Math.round(clamp(c.g, 0, 255));
  const b = Math.round(clamp(c.b, 0, 255));
  if (c.a < 1) return `rgba(${r}, ${g}, ${b}, ${Math.round(clamp(c.a, 0, 1) * 1000) / 1000})`;
  return '#' + [r, g, b].map((n) => n.toString(16).padStart(2, '0')).join('');
}

/** Rounds channels to whole numbers so contrast checks match what is drawn. */
function rounded(c: Rgba): Rgba {
  return { r: Math.round(clamp(c.r, 0, 255)), g: Math.round(clamp(c.g, 0, 255)), b: Math.round(clamp(c.b, 0, 255)), a: c.a };
}

/** WCAG relative luminance of an opaque color. */
export function luminance(c: Rgba): number {
  const lin = (v: number) => {
    const s = clamp(v, 0, 255) / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(c.r) + 0.7152 * lin(c.g) + 0.0722 * lin(c.b);
}

/** WCAG contrast ratio between two opaque colors (1 to 21). */
export function contrast(a: Rgba, b: Rgba): number {
  const la = luminance(a);
  const lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

/** Shifts HSL lightness by `delta` percentage points, like khroma's lighten and darken. */
export function shiftLightness(c: Rgba, delta: number): Rgba {
  const r = c.r / 255;
  const g = c.g / 255;
  const b = c.b / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  const d = max - min;
  let h = 0;
  let s = 0;
  if (d > 0) {
    s = d / (1 - Math.abs(2 * l - 1));
    h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
    h = (h * 60 + 360) % 360;
  }
  const [nr, ng, nb] = hslToRgb(h, s, clamp(l + delta / 100, 0, 1));
  return { r: nr, g: ng, b: nb, a: c.a };
}

/** sRGB mix like `color-mix(in srgb, a w, b)`: `w` is the weight of `a`. */
export function mix(a: Rgba, b: Rgba, w: number): Rgba {
  const t = clamp(w, 0, 1);
  return { r: a.r * t + b.r * (1 - t), g: a.g * t + b.g * (1 - t), b: a.b * t + b.b * (1 - t), a: a.a * t + b.a * (1 - t) };
}

/** Flattens a translucent color over an opaque backdrop. */
export function over(c: Rgba, backdrop: Rgba): Rgba {
  return c.a >= 1 ? c : { ...mix({ ...c, a: 1 }, { ...backdrop, a: 1 }, c.a), a: 1 };
}

/** True when white text would read better than black on `bg`, i.e. the scheme is dark. */
export function isDark(bg: Rgba): boolean {
  return contrast(bg, NAMED.white) > contrast(bg, NAMED.black);
}

/**
 * Moves `fill` toward `toward` until `label` on it reaches `min` contrast. Returns the fill closest
 * to the original that passes, or `toward` itself when nothing in between does.
 */
export function ensureContrast(fill: Rgba, label: Rgba, toward: Rgba, min = MIN_CONTRAST): Rgba {
  if (contrast(rounded(fill), label) >= min) return fill;
  if (contrast(rounded(toward), label) < min) return toward;
  // Contrast grows monotonically along the segment for the anchors used here, so bisect it.
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 20; i++) {
    const mid = (lo + hi) / 2;
    if (contrast(rounded(mix(toward, fill, mid)), label) >= min) hi = mid;
    else lo = mid;
  }
  return rounded(mix(toward, fill, hi));
}

/**
 * Picks one label color that reads on every fill: the first candidate that already clears `min`
 * on all of them, else the candidate with the best worst case. Near-black or near-white is the last
 * resort when no candidate reaches `min` on the backdrop the fills are pulled toward.
 */
export function pickLabel(fills: Rgba[], candidates: Rgba[], min = MIN_CONTRAST): Rgba {
  const worst = (l: Rgba) => Math.min(...fills.map((f) => contrast(rounded(f), l)));
  for (const c of candidates) if (worst(c) >= min) return c;
  let best = candidates[0];
  for (const c of candidates) if (worst(c) > worst(best)) best = c;
  return best;
}

/** Tokens the derivation reads, in a fixed order so their raw values can key a cache. */
export const MERMAID_TOKENS = [
  '--bg-primary', '--bg-secondary', '--bg-tertiary', '--border', '--border-strong',
  '--text-normal', '--text-muted', '--text-faint', '--text-accent', '--accent',
  '--color-red', '--color-orange', '--color-yellow', '--color-green', '--color-cyan', '--color-blue', '--color-purple', '--color-pink',
  '--chart-1', '--chart-2', '--chart-3', '--chart-4', '--chart-5', '--chart-6', '--chart-7', '--chart-8',
] as const;

export type MermaidToken = (typeof MERMAID_TOKENS)[number];

const LIGHT_DEFAULTS: Partial<Record<MermaidToken, string>> = {
  '--bg-primary': '#ffffff', '--bg-secondary': '#f6f6f4', '--bg-tertiary': '#ececea', '--border': '#e2e2df', '--border-strong': '#cfcfcb',
  '--text-normal': '#1f2024', '--text-muted': '#63656d', '--text-faint': '#9a9ca4', '--text-accent': '#4a37c6', '--accent': '#7c6cf0',
  '--color-red': '#e5484d', '--color-orange': '#e8833a', '--color-yellow': '#d9a514', '--color-green': '#2fa35f',
  '--color-cyan': '#12a5b8', '--color-blue': '#2f80ed', '--color-purple': '#8a63d2', '--color-pink': '#d6499b',
};

const HUES = ['red', 'orange', 'yellow', 'green', 'cyan', 'blue', 'purple', 'pink'] as const;
/** Palette order: neighbors differ in hue and lightness, so adjacent pie slices stay apart. */
const ORDER = [5, 1, 3, 6, 4, 0, 2, 7];

const NEAR_BLACK: Rgba = { r: 17, g: 17, b: 19, a: 1 };
const NEAR_WHITE: Rgba = { r: 247, g: 247, b: 248, a: 1 };

export interface MermaidTheme {
  darkMode: boolean;
  /** Passed as Mermaid's `themeVariables` under `theme: 'base'`. */
  themeVariables: Record<string, unknown>;
  /** Extra top-level Mermaid config: C4 colors live outside `themeVariables`. */
  config: Record<string, unknown>;
  /** Scoped CSS for colors Mermaid hard-codes (C4 and journey text). */
  themeCSS: string;
}

/**
 * Derives every Mermaid theme variable from resolved app tokens. `resolve` returns null for a
 * missing token; light defaults fill the gaps so the result is always complete.
 */
export function deriveMermaidTheme(resolve: (token: MermaidToken) => Rgba | null, fontFamily = 'sans-serif'): MermaidTheme {
  const bgRaw = resolve('--bg-primary') ?? parseColor(LIGHT_DEFAULTS['--bg-primary']!)!;
  const bg = { ...bgRaw, a: 1 };
  const get = (t: MermaidToken): Rgba => {
    const c = resolve(t) ?? parseColor(LIGHT_DEFAULTS[t] ?? '') ?? bg;
    return rounded(over(c, bg));
  };
  const dark = isDark(bg);
  const bg2 = get('--bg-secondary');
  const bg3 = get('--bg-tertiary');
  const border = get('--border');
  const borderStrong = get('--border-strong');
  const accent = resolve('--accent') ? get('--accent') : get('--text-accent');
  const hue = Object.fromEntries(HUES.map((h) => [h, get(`--color-${h}` as MermaidToken)])) as Record<(typeof HUES)[number], Rgba>;

  // Body text: the theme's own color when it reads on the background, else near-black or near-white.
  const opposite = dark ? NEAR_WHITE : NEAR_BLACK;
  let text = get('--text-normal');
  if (contrast(text, bg) < 4.5) text = opposite;
  let muted = get('--text-muted');
  if (contrast(muted, bg) < 3) muted = mix(muted, text, 0.5);
  const faint = get('--text-faint');

  const ratio = dark ? 0.55 : 0.7;
  const chart = HUES.map((h, i) => {
    const t = resolve(`--chart-${i + 1}` as MermaidToken);
    return t ? rounded(over(t, bg)) : rounded(mix(hue[h], bg, ratio));
  });
  const base = ORDER.map((i) => chart[i]);
  // Slots 9 to 12 reuse the first four hues, pulled further toward the background.
  const twelve = [...base, ...base.slice(0, 4).map((c) => rounded(mix(c, bg, 0.55)))];

  // One label for the whole categorical palette, since pie and others use a single text color. The
  // theme's text reads on its background, so pulling fills toward the background always converges.
  const label = text;
  const anchor = bg;
  const palette = twelve.map((c) => ensureContrast(c, label, anchor));
  const strokeOf = (c: Rgba) => rounded(mix(c, text, dark ? 0.75 : 0.8));
  const tint = (c: Rgba, w = dark ? 0.2 : 0.14) => ensureContrast(rounded(mix(c, bg, w)), text, bg);
  const edge = (c: Rgba) => rounded(mix(c, borderStrong, 0.45));
  const solid = (c: Rgba, w: number) => ensureContrast(rounded(mix(c, bg, w)), text, bg);

  const hx = formatColor;
  const P = palette.map(hx);
  const L = hx(label);
  const T = hx(text);
  const M = hx(muted);
  const BG = hx(bg);

  const primary = tint(accent);
  const primaryBorder = edge(accent);
  const secondary = tint(hue.cyan);
  const tertiary = bg2;
  const note = tint(hue.yellow, dark ? 0.18 : 0.16);
  const taskFill = solid(accent, dark ? 0.45 : 0.4);
  const critFill = solid(hue.red, dark ? 0.45 : 0.4);
  const activeTask = tint(accent, dark ? 0.25 : 0.18);
  const seqNumber = pickLabel([muted], [bg, text, opposite]);

  const v: Record<string, unknown> = {
    darkMode: dark,
    background: BG,
    fontFamily,
    fontSize: '15px',
    useGradient: false,
    dropShadow: 'none',
    strokeWidth: 1,

    primaryColor: hx(primary),
    primaryTextColor: T,
    primaryBorderColor: hx(primaryBorder),
    secondaryColor: hx(secondary),
    secondaryTextColor: T,
    secondaryBorderColor: hx(edge(hue.cyan)),
    tertiaryColor: hx(tertiary),
    tertiaryTextColor: T,
    tertiaryBorderColor: hx(borderStrong),
    lineColor: M,
    arrowheadColor: M,
    textColor: T,
    border2: hx(borderStrong),
    nodeBkg: hx(primary),
    mainBkg: hx(primary),
    nodeBorder: hx(primaryBorder),
    nodeTextColor: T,
    clusterBkg: hx(bg2),
    clusterBorder: hx(borderStrong),
    defaultLinkColor: M,
    titleColor: T,
    edgeLabelBackground: BG,
    flowContainerStroke: hx(borderStrong),

    noteBkgColor: hx(note),
    noteTextColor: T,
    noteBorderColor: hx(edge(hue.yellow)),

    actorBkg: hx(primary),
    actorBorder: hx(primaryBorder),
    actorTextColor: T,
    actorLineColor: hx(borderStrong),
    signalColor: M,
    signalTextColor: T,
    labelBoxBkgColor: hx(bg2),
    secondBkg: hx(secondary),
    usecaseActorBkg: hx(bg2),
    usecaseActorBorder: M,
    labelBoxBorderColor: hx(borderStrong),
    labelTextColor: T,
    loopTextColor: T,
    activationBkgColor: hx(activeTask),
    activationBorderColor: hx(primaryBorder),
    sequenceNumberColor: hx(seqNumber),

    rectBkgColor: hx(bg2),
    sectionBkgColor: hx(rounded(mix(accent, bg, dark ? 0.08 : 0.05))),
    altSectionBkgColor: BG,
    sectionBkgColor2: hx(rounded(mix(hue.cyan, bg, dark ? 0.08 : 0.05))),
    excludeBkgColor: hx(bg3),
    taskBorderColor: hx(edge(accent)),
    taskBkgColor: hx(taskFill),
    activeTaskBorderColor: hx(edge(accent)),
    activeTaskBkgColor: hx(activeTask),
    gridColor: hx(border),
    doneTaskBkgColor: hx(bg3),
    doneTaskBorderColor: hx(borderStrong),
    critBorderColor: hx(edge(hue.red)),
    critBkgColor: hx(critFill),
    todayLineColor: hx(hue.red),
    vertLineColor: hx(accent),
    taskTextColor: T,
    taskTextOutsideColor: T,
    taskTextLightColor: T,
    taskTextDarkColor: T,
    taskTextClickableColor: hx(get('--text-accent')),

    personBorder: hx(primaryBorder),
    personBkg: hx(primary),
    rowOdd: BG,
    rowEven: hx(bg2),
    attributeBackgroundColorOdd: BG,
    attributeBackgroundColorEven: hx(bg2),

    transitionColor: M,
    transitionLabelColor: T,
    stateLabelColor: T,
    stateBkg: hx(primary),
    labelBackgroundColor: BG,
    compositeBackground: hx(bg2),
    altBackground: hx(bg3),
    compositeTitleBackground: hx(primary),
    compositeBorder: hx(primaryBorder),
    innerEndBackground: hx(primaryBorder),
    specialStateColor: M,
    errorBkgColor: hx(tint(hue.red)),
    errorTextColor: T,

    classText: T,

    pieTitleTextColor: T,
    pieSectionTextColor: L,
    pieLegendTextColor: T,
    pieStrokeColor: BG,
    pieStrokeWidth: '1.5px',
    pieOuterStrokeColor: hx(borderStrong),
    pieOuterStrokeWidth: '1px',
    pieOpacity: '1',

    vennTitleTextColor: T,
    vennSetTextColor: T,

    scaleLabelColor: L,
    branchLabelColor: L,
    commitLabelColor: T,
    commitLabelBackground: hx(bg2),
    tagLabelColor: T,
    tagLabelBackground: hx(note),
    tagLabelBorder: hx(edge(hue.yellow)),

    quadrant1Fill: hx(tint(hue.green, dark ? 0.16 : 0.1)),
    quadrant2Fill: hx(tint(hue.blue, dark ? 0.16 : 0.1)),
    quadrant3Fill: hx(tint(hue.orange, dark ? 0.12 : 0.08)),
    quadrant4Fill: hx(tint(hue.purple, dark ? 0.16 : 0.1)),
    quadrant1TextFill: T,
    quadrant2TextFill: T,
    quadrant3TextFill: T,
    quadrant4TextFill: T,
    quadrantPointFill: hx(rounded(mix(accent, text, 0.85))),
    quadrantPointTextFill: T,
    quadrantXAxisTextFill: T,
    quadrantYAxisTextFill: T,
    quadrantInternalBorderStrokeFill: hx(border),
    quadrantExternalBorderStrokeFill: hx(borderStrong),
    quadrantTitleFill: T,

    requirementBackground: hx(primary),
    requirementBorderColor: hx(primaryBorder),
    requirementTextColor: T,
    relationColor: M,
    relationLabelBackground: BG,
    relationLabelColor: T,

    archEdgeColor: M,
    archEdgeArrowColor: M,
    archEdgeWidth: '2',
    archGroupBorderColor: hx(borderStrong),
    archGroupBorderWidth: '1px',

    wardleyEvolutionColor: hx(hue.red),
    faceColor: hx(tint(hue.yellow, dark ? 0.45 : 0.35)),

    emUiFill: hx(bg2),
    emUiStroke: hx(borderStrong),
    emProcessorFill: hx(tint(hue.purple, dark ? 0.3 : 0.22)),
    emProcessorStroke: hx(edge(hue.purple)),
    emReadModelFill: hx(tint(hue.green, dark ? 0.3 : 0.22)),
    emReadModelStroke: hx(edge(hue.green)),
    emCommandFill: hx(tint(hue.blue, dark ? 0.3 : 0.22)),
    emCommandStroke: hx(edge(hue.blue)),
    emEventFill: hx(tint(hue.orange, dark ? 0.3 : 0.22)),
    emEventStroke: hx(edge(hue.orange)),
    emSwimlaneBackgroundOdd: hx(bg2),
    emSwimlaneBackgroundStroke: hx(border),
    emArrowhead: M,
    emRelationStroke: M,

    xyChart: {
      backgroundColor: BG,
      titleColor: T,
      dataLabelColor: L,
      legendTextColor: T,
      xAxisTitleColor: T,
      xAxisLabelColor: M,
      xAxisTickColor: hx(borderStrong),
      xAxisLineColor: hx(borderStrong),
      yAxisTitleColor: T,
      yAxisLabelColor: M,
      yAxisTickColor: hx(borderStrong),
      yAxisLineColor: hx(borderStrong),
      plotColorPalette: P.slice(0, 8).join(','),
    },
    radar: {
      axisColor: M,
      axisStrokeWidth: 1,
      graticuleColor: hx(borderStrong),
      graticuleOpacity: 0.35,
      graticuleStrokeWidth: 1,
      curveOpacity: 0.35,
      curveStrokeWidth: 2,
    },
    cynefin: {
      boundaryColor: hx(borderStrong),
      cliffColor: hx(hue.red),
      arrowColor: M,
      complexBg: hx(tint(hue.green)),
      complicatedBg: hx(tint(hue.blue)),
      chaoticBg: hx(tint(hue.red)),
      clearBg: hx(tint(hue.yellow)),
      confusionBg: hx(tint(hue.purple)),
      textColor: T,
      labelColor: T,
    },
    wardley: {
      backgroundColor: BG,
      axisColor: M,
      axisTextColor: T,
      gridColor: hx(border),
      componentFill: BG,
      componentStroke: T,
      componentLabelColor: T,
      linkStroke: M,
      evolutionStroke: hx(hue.red),
      annotationStroke: M,
      annotationTextColor: T,
      annotationFill: BG,
    },
    packet: {
      startByteColor: M,
      endByteColor: M,
      labelColor: T,
      titleColor: T,
      blockStrokeColor: hx(borderStrong),
      blockFillColor: hx(primary),
    },
    treemap: {
      sectionStrokeColor: hx(borderStrong),
      sectionFillColor: hx(bg2),
      leafStrokeColor: BG,
      leafFillColor: hx(primary),
      titleColor: T,
      labelColor: L,
      valueColor: L,
    },
    railroad: {
      terminalFill: hx(secondary),
      terminalStroke: hx(edge(hue.cyan)),
      terminalTextColor: T,
      nonTerminalFill: hx(primary),
      nonTerminalStroke: hx(primaryBorder),
      nonTerminalTextColor: T,
      lineColor: M,
      markerFill: M,
      commentFill: hx(bg2),
      commentStroke: hx(border),
      commentTextColor: M,
      specialFill: hx(note),
      specialStroke: hx(edge(hue.yellow)),
      ruleNameColor: T,
    },
    treeView: {
      labelColor: T,
      lineColor: hx(borderStrong),
      iconColor: M,
      descriptionColor: hx(faint),
      highlightBg: hx(tint(accent)),
      highlightStroke: hx(accent),
    },
  };

  // Venn draws each set at 10% opacity and its label 30 points darker (lighter in dark mode) than
  // the set color, so move the base until that derived label reads on the tinted circle.
  const vennBase = (c: Rgba): Rgba => {
    let base = c;
    for (let i = 0; i < 40; i++) {
      const label = rounded(shiftLightness(base, dark ? 30 : -30));
      if (contrast(label, rounded(mix(base, bg, 0.1))) >= MIN_CONTRAST) return rounded(base);
      base = shiftLightness(base, dark ? 2 : -2);
    }
    return rounded(base);
  };
  for (let i = 0; i < 12; i++) {
    v[`cScale${i}`] = P[i];
    v[`cScaleLabel${i}`] = L;
    v[`cScalePeer${i}`] = hx(strokeOf(palette[i]));
    v[`cScaleInv${i}`] = hx(strokeOf(palette[i]));
    v[`pie${i + 1}`] = P[i];
  }
  for (let i = 0; i < 8; i++) {
    v[`git${i}`] = P[i];
    v[`gitInv${i}`] = BG;
    v[`gitBranchLabel${i}`] = L;
    v[`fillType${i}`] = P[i];
    v[`venn${i + 1}`] = hx(vennBase(palette[i]));
  }
  for (let i = 0; i < 6; i++) v[`actor${i}`] = P[i];
  for (let i = 0; i < 5; i++) {
    v[`surface${i}`] = hx(rounded(mix(text, bg, 0.03 + i * 0.025)));
    v[`surfacePeer${i}`] = hx(rounded(mix(text, bg, 0.05 + i * 0.025)));
  }

  const c4Fill = (c: Rgba) => hx(ensureContrast(rounded(mix(c, bg, dark ? 0.45 : 0.3)), text, bg));
  const c4: Record<string, string> = {};
  const c4Types: [string, Rgba][] = [['person', hue.blue], ['system', hue.blue], ['container', hue.cyan], ['component', hue.green]];
  for (const [type, c] of c4Types) {
    for (const suffix of ['', '_db', '_queue']) {
      c4[`${type}${suffix}_bg_color`] = c4Fill(c);
      c4[`${type}${suffix}_border_color`] = hx(edge(c));
      c4[`external_${type}${suffix}_bg_color`] = hx(bg3);
      c4[`external_${type}${suffix}_border_color`] = hx(borderStrong);
    }
  }

  // Journey hard-codes gray strokes and legend text. C4 and wardley write inline colors that only a DOM pass can reach (see mermaid.ts).
  const themeCSS = [
    `.task-line, .face { stroke: ${M}; }`,
    `.legend text, .legend { fill: ${T}; color: ${T}; }`,
  ].join('\n');

  return { darkMode: dark, themeVariables: v, config: { c4, journey: { titleFontFamily: fontFamily } }, themeCSS };
}
