import vendor from '../../../scripts/drawio_vendor.json';
import type { FrameFont } from './protocol';

/*
 * Files the frame needs but may not request itself: its policy allows no fonts or text from the
 * network. The app reads them from its own origin once and hands the bytes over.
 */

let strings: Promise<string> | null = null;

/** The engine's English interface strings, used for palette titles and stock dialogs. */
export function engineStrings(): Promise<string> {
  strings ??= fetch(new URL(`drawio/${vendor.version}/resources/dia.txt`, document.baseURI).href)
    .then((r) => (r.ok ? r.text() : ''))
    .catch(() => '');
  return strings;
}

const faces = new Map<string, Promise<FrameFont[]>>();

const unquote = (s: string) => s.trim().replace(/^["']|["']$/g, '');

/**
 * The faces of one bundled web font family, read from the app's own `@font-face` rules. A family
 * the app does not bundle (a system font) returns nothing: the frame can use it as it is.
 */
export function fontFaces(family: string): Promise<FrameFont[]> {
  const key = family.toLowerCase();
  let p = faces.get(key);
  if (!p) {
    p = loadFaces(family).catch(() => []);
    faces.set(key, p);
  }
  return p;
}

async function loadFaces(family: string): Promise<FrameFont[]> {
  const want = family.toLowerCase();
  const rules: { url: string; weight: string; style: string; range: string }[] = [];
  for (const sheet of Array.from(document.styleSheets)) {
    let list: CSSRuleList;
    try {
      list = sheet.cssRules;
    } catch {
      continue;
    }
    for (const rule of Array.from(list)) {
      if (!(rule instanceof CSSFontFaceRule)) continue;
      const st = rule.style;
      if (unquote(st.getPropertyValue('font-family')).toLowerCase() !== want) continue;
      const m = /url\(\s*["']?([^"')]+)["']?\s*\)/.exec(st.getPropertyValue('src'));
      if (!m) continue;
      const url = new URL(m[1], sheet.href ?? document.baseURI);
      // Only the app's own files; a theme snippet could point anywhere.
      if (url.origin !== location.origin && url.protocol !== 'app:' && url.protocol !== 'data:') continue;
      rules.push({ url: url.href, weight: st.getPropertyValue('font-weight') || 'normal', style: st.getPropertyValue('font-style') || 'normal', range: st.getPropertyValue('unicode-range') });
    }
  }
  const out = await Promise.all(
    rules.slice(0, 8).map(async (r) => {
      const res = await fetch(r.url);
      if (!res.ok) return null;
      const font: FrameFont = { family, data: await res.arrayBuffer(), weight: r.weight, style: r.style };
      if (r.range) font.unicodeRange = r.range;
      return font;
    }),
  );
  return out.filter((f): f is FrameFont => !!f);
}
