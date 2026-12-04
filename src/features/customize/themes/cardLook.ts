import { BUNDLED_FONTS } from '@/ui/fonts';
import { VAR_PAIRS } from './compat';

/**
 * What a theme card needs to draw a theme in its own colors and type, read from the theme's
 * stylesheet text. The stylesheet is untrusted, so nothing is copied through: every output is a
 * color, a short pixel length or a font stack rebuilt from a closed list, and anything else falls
 * back to the stock value.
 */
export type CardScheme = 'light' | 'dark';

export interface CardLook {
  /** Window background behind the panes. */
  chrome: string;
  /** Sidebar surface. */
  side: string;
  /** Page surface. */
  surface: string;
  text: string;
  muted: string;
  accent: string;
  border: string;
  /** Three categorical colors for folder dots. */
  hues: [string, string, string];
  /** Heading font stack, rebuilt from known family names. */
  font: string;
  /** Page corner radius, scaled to the card, in px. */
  radius: number;
  /** Gap between panes, scaled to the card, in px. */
  gap: number;
}

export type TokenMap = ReadonlyMap<string, string>;

/** Largest stylesheet read for a card. Themes are tens of kilobytes; the rest is ignored. */
export const CARD_CSS_LIMIT = 600_000;
const MAX_VALUE = 300;
const MAX_TOKENS = 2000;

const NAME = /^--[A-Za-z0-9_-]{1,64}$/;
const SCHEME_CLASS = /\.theme-(light|dark)\b/g;

/** Selector parts that apply to every scheme: `:root`, `html`, `body` and the universal selector. */
const GENERIC = /^(?::root|html|body|\*)$/i;

function stripComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, ' ');
}

/** Top-level rules as `[selector, body]` pairs. At-rules and nested blocks are skipped. */
function rules(css: string): [string, string][] {
  const out: [string, string][] = [];
  let depth = 0;
  let start = 0;
  let open = -1;
  for (let i = 0; i < css.length && out.length < 5000; i++) {
    const c = css[i];
    if (c === '{') {
      if (depth === 0) open = i;
      depth++;
    } else if (c === '}') {
      if (depth === 0) {
        start = i + 1;
        continue;
      }
      depth--;
      if (depth === 0) {
        const selector = css.slice(start, open).trim();
        if (selector && !selector.startsWith('@')) out.push([selector, css.slice(open + 1, i)]);
        start = i + 1;
      }
    } else if (c === ';' && depth === 0) {
      start = i + 1;
    }
  }
  return out;
}

/** Which schemes a selector list reaches: 'all' for a generic part, else the scheme its parts name. */
function reach(selector: string, scheme: CardScheme): 'all' | 'scheme' | null {
  let hit: 'all' | 'scheme' | null = null;
  for (const part of selector.split(',')) {
    const p = part.trim();
    if (GENERIC.test(p)) {
      hit ??= 'all';
      continue;
    }
    const named = [...p.matchAll(SCHEME_CLASS)].map((m) => m[1]);
    const rest = p.replace(SCHEME_CLASS, '').trim();
    // Only `.theme-dark`, `body.theme-dark` and the like: no descendants, attributes or states.
    if (named.length && named.every((n) => n === scheme) && /^(?:html|body|:root)?$/i.test(rest)) hit = 'scheme';
  }
  return hit;
}

function declarations(body: string, into: Map<string, string>): void {
  for (const decl of body.split(';')) {
    const colon = decl.indexOf(':');
    if (colon < 0) continue;
    const name = decl.slice(0, colon).trim();
    if (!NAME.test(name)) continue;
    const value = decl.slice(colon + 1).replace(/!important\s*$/i, '').trim();
    if (!value || value.length > MAX_VALUE || into.size >= MAX_TOKENS) continue;
    into.set(name, value);
  }
}

/** The custom properties a stylesheet sets for one scheme: shared rules first, then the scheme's own, so later and more specific rules win. */
export function collectTokens(css: string, scheme: CardScheme): Map<string, string> {
  const out = new Map<string, string>();
  const list = rules(stripComments(css.slice(0, CARD_CSS_LIMIT)));
  for (const pass of ['all', 'scheme'] as const) {
    for (const [selector, body] of list) {
      const r = reach(selector, scheme);
      if (r === pass) declarations(body, out);
    }
  }
  return out;
}

const VAR = /var\(\s*(--[A-Za-z0-9_-]{1,64})\s*(?:,((?:[^()]|\([^()]*\))*))?\)/g;

/** Replaces `var()` references from `tokens`, following chains up to a fixed depth. Null when one cannot be resolved. */
export function substitute(value: string, tokens: TokenMap): string | null {
  let v = value;
  for (let pass = 0; pass < 8; pass++) {
    if (!v.includes('var(')) return v;
    let failed = false;
    v = v.replace(VAR, (_m, name: string, fallback?: string) => {
      const found = tokens.get(name);
      if (found !== undefined) return found;
      if (fallback !== undefined && fallback.trim()) return fallback.trim();
      failed = true;
      return '';
    });
    if (failed || v.length > 600) return null;
  }
  return v.includes('var(') ? null : v;
}

const HEX = /^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
const COLOR_FN = /^(?:rgb|rgba|hsl|hsla)\(\s*-?[0-9.]+(?:deg|%)?(?:[\s,]+-?[0-9.]+%?){2}(?:\s*[,/]\s*[0-9.]+%?)?\s*\)$/i;

/** A color written as a hex value or an rgb or hsl function with plain numbers; null for anything else. */
export function safeColor(value: string | null | undefined): string | null {
  if (!value) return null;
  const v = value.trim();
  return HEX.test(v) || COLOR_FN.test(v) ? v : null;
}

/** A length in whole or fractional pixels from 0 to 64, as a number; null otherwise. */
export function safePx(value: string | null | undefined): number | null {
  const m = /^(\d{1,2}(?:\.\d{1,3})?)(?:px)?$/.exec((value ?? '').trim());
  if (!m) return null;
  const n = Number(m[1]);
  return n <= 64 ? n : null;
}

const GENERIC_FAMILIES = new Set(['serif', 'sans-serif', 'monospace', 'system-ui', 'ui-serif', 'ui-sans-serif', 'ui-monospace']);
const SYSTEM_FAMILIES = [
  'Georgia', 'Charter', 'Iowan Old Style', 'Palatino', 'Times New Roman', 'Times', 'Helvetica Neue', 'Helvetica', 'Arial', 'Avenir Next', 'SF Pro Text', 'SF Pro Display',
  'SF Mono', 'Menlo', 'Consolas', 'Segoe UI', 'Roboto', '-apple-system', 'BlinkMacSystemFont',
];
const KNOWN_FAMILIES = new Map<string, string>([...BUNDLED_FONTS.map((f) => f.family), ...SYSTEM_FAMILIES].map((f) => [f.toLowerCase(), f]));

/** A `font-family` stack rebuilt from known family names, at most six. Null when no known name is in the list. */
export function safeFontStack(value: string | null | undefined): string | null {
  if (!value) return null;
  const names: string[] = [];
  for (const raw of value.split(',').slice(0, 12)) {
    const bare = raw.trim().replace(/^["']|["']$/g, '').trim();
    const lower = bare.toLowerCase();
    if (GENERIC_FAMILIES.has(lower)) names.push(lower);
    else {
      const known = KNOWN_FAMILIES.get(lower);
      if (known) names.push(known.startsWith('-') || known === 'BlinkMacSystemFont' ? known : `"${known}"`);
    }
    if (names.length === 6) break;
  }
  return names.length ? names.join(', ') : null;
}

/** Bundled families named in a stack, so the card can load them. */
export function bundledFamiliesIn(stack: string): string[] {
  const out: string[] = [];
  for (const f of BUNDLED_FONTS) if (stack.includes(`"${f.family}"`)) out.push(f.family);
  return out;
}

/** The first of `names` whose resolved value `accept` takes. */
function pick<T>(tokens: TokenMap, names: string[], accept: (v: string) => T | null): T | null {
  for (const n of names) {
    const raw = tokens.get(n);
    const v = raw === undefined ? null : substitute(raw, tokens);
    const ok = v === null ? null : accept(v);
    if (ok !== null) return ok;
  }
  return null;
}

/** Color used when a theme's value cannot be read as a plain color. */
const NEUTRAL = '#808080';

/** Scale from a window pixel to a card pixel. */
const SCALE = 0.3;

/**
 * The card values for one scheme. `base` is the stock token set; the theme's own tokens sit on
 * top of it. A value the theme sets that is not a plain color, length or known font falls back
 * to the stock one.
 */
export function cardLook(base: TokenMap, theme: TokenMap | null): CardLook {
  const tokens = new Map(base);
  if (theme) {
    // A stylesheet written for Obsidian sets Obsidian's names; they stand for the Tessera tokens read below.
    for (const p of VAR_PAIRS) if (p.reverse !== false && theme.has(p.obsidian)) tokens.set(p.tessera, theme.get(p.obsidian)!);
    for (const [k, v] of theme) tokens.set(k, v);
  }
  const read = <T,>(names: string[], accept: (v: string) => T | null, stock: T): T => {
    for (const n of names) {
      const v = pick(tokens, [n], accept) ?? pick(base, [n], accept);
      if (v !== null) return v;
    }
    return stock;
  };
  const color = (names: string[]) => read(names, safeColor, NEUTRAL);
  const grout = read(['--grout'], safePx, 0);
  const radius = read(['--tile-radius', '--radius-m'], safePx, 6);
  return {
    chrome: color(['--chrome-bg', '--background-secondary']),
    side: color(['--sidebar-bg', '--bg-secondary', '--background-secondary']),
    surface: color(['--tile-bg', '--bg-primary', '--background-primary']),
    text: color(['--text-normal']),
    muted: color(['--text-muted']),
    accent: color(['--accent', '--interactive-accent', '--text-accent']),
    border: color(['--tile-border', '--border', '--background-modifier-border']),
    hues: [color(['--color-blue']), color(['--color-green']), color(['--color-orange'])],
    font: read(['--font-heading', '--font-text-default', '--font-text'], safeFontStack, 'sans-serif'),
    radius: Math.round(Math.min(radius, 24) * SCALE),
    gap: Math.round(Math.min(grout, 24) * SCALE),
  };
}
