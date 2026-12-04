import { createSignal } from 'solid-js';

/** The longest tail, in characters, that a shortened name keeps: its last words. */
const TAIL_MAX = 18;
/** A single long word keeps this many trailing characters. */
const TAIL_WORD = 9;

export interface NameSplit {
  head: string;
  tail: string;
}

/**
 * Shortens a name that is wider than `avail` in the middle: the head keeps whole leading words, the
 * tail keeps the last words and starts with its separating space, so no space precedes the ellipsis.
 * Returns null when the whole name fits. `measure` gives a string's rendered width.
 */
export function splitName(name: string, avail: number, measure: (text: string) => number): NameSplit | null {
  if (measure(name) <= avail) return null;
  let tailStart = name.length;
  for (let i = name.lastIndexOf(' '); i > 0; i = name.lastIndexOf(' ', i - 1)) {
    if (name.length - i > TAIL_MAX) break;
    if (tailStart < name.length && measure(`\u2026${name.slice(i)}`) > avail / 2) break;
    tailStart = i;
  }
  if (tailStart === name.length) tailStart = Math.max(1, name.length - TAIL_WORD);
  const tail = name.slice(tailStart);
  const budget = avail - measure(`…${tail}`);
  const words = name.slice(0, tailStart).split(' ');
  let head = '';
  for (const word of words) {
    const next = head ? `${head} ${word}` : word;
    if (measure(next) > budget) break;
    head = next;
  }
  if (!head) {
    // The first word alone is too wide: cut it by characters.
    const first = words[0];
    let lo = 0;
    let hi = first.length;
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2);
      if (measure(first.slice(0, mid)) <= budget) lo = mid;
      else hi = mid - 1;
    }
    head = first.slice(0, lo);
  }
  return { head, tail };
}

let canvas: CanvasRenderingContext2D | null | undefined;

/** Width measurer bound to an element's computed font, so a skin's font and size give right widths. */
export function measurerFor(el: HTMLElement): (text: string) => number {
  canvas ??= document.createElement('canvas').getContext('2d');
  const ctx = canvas;
  const cs = getComputedStyle(el);
  if (!ctx) return (text) => text.length * parseFloat(cs.fontSize) * 0.55;
  ctx.font = cs.font || `${cs.fontStyle} ${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
  (ctx as unknown as { letterSpacing?: string }).letterSpacing = cs.letterSpacing === 'normal' ? '0px' : cs.letterSpacing;
  return (text) => ctx.measureText(text).width;
}

const [epoch, setEpoch] = createSignal(0);
let watching = false;

/**
 * Bumps when anything that changes text widths changes: web fonts finishing, a theme or skin
 * swap, a font-size setting. Rows re-measure on it.
 */
export function fontEpoch(): number {
  if (!watching) {
    watching = true;
    let frame = 0;
    const bump = () => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        setEpoch((n) => n + 1);
      });
    };
    document.fonts?.addEventListener('loadingdone', bump);
    void document.fonts?.ready.then(bump);
    // Theme CSS lives in <style> elements in the head; skins and font sizes change html classes, attributes and style.
    new MutationObserver(bump).observe(document.documentElement, { attributes: true });
    new MutationObserver(bump).observe(document.head, { childList: true, characterData: true, subtree: true });
  }
  return epoch();
}
