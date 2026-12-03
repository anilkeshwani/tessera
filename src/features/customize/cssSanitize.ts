/**
 * Removes every way a stylesheet could make the app fetch something: `@import`, `@namespace`
 * and any declaration whose value references a non-`data:` resource through `url()`,
 * `image-set()`, `src()`, `image()` and similar. A stylesheet that arrives with a vault may come
 * from someone else, so theme and snippet text is never injected as written.
 *
 * The text is parsed by the browser's CSS parser into a constructed `CSSStyleSheet`
 * (`replaceSync` drops `@import` by specification), cleaned in the CSSOM and serialized again,
 * so escapes (`@\69mport`) and comment-split tokens cannot hide a reference from the filter.
 */
export interface SanitizeResult {
  css: string;
  /** What was removed, for the warning shown to the user. */
  removed: string[];
}

/** True when the CSSOM features the sanitizer needs exist. */
export function canSanitize(): boolean {
  return typeof CSSStyleSheet !== 'undefined' && typeof CSSStyleSheet.prototype?.replaceSync === 'function';
}

/** Resolves CSS escapes and drops comments. Used only to count `@import` in the raw text for the report. */
function normalize(value: string): string {
  return value
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\\([0-9a-f]{1,6})[ \t\n\r\f]?/gi, (_, hex: string) => {
      const cp = parseInt(hex, 16);
      return cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : '\ufffd';
    })
    .replace(/\\([^\n])/g, '$1');
}

const FETCH_FUNCTION = /^(?:url|image-set|src|image|cross-fade|element|-webkit-image-set|-webkit-cross-fade)$/i;

/**
 * The first unsafe reference in a serialized value, or null. Fails closed.
 *
 * The value is scanned token by token so that string and comment contents are never mistaken for
 * syntax, nor syntax for string contents. Outside strings, a fetch function is unsafe unless it is
 * exactly `url("data:...")`. A value that mixes a backslash escape with a function call is unsafe
 * as a whole, since an escape can spell a function name this scan would not recognize.
 */
export function unsafeReference(value: string): string | null {
  if (value.includes('\\') && value.includes('(')) return value.slice(0, 60).trim();
  const n = value.length;
  let i = 0;
  let identStart = -1;
  const skipString = (quote: string, from: number): number => {
    const end = value.indexOf(quote, from + 1);
    return end < 0 ? n : end + 1;
  };
  while (i < n) {
    const c = value[i];
    if (c === '"' || c === "'") {
      i = skipString(c, i);
      identStart = -1;
    } else if (c === '/' && value[i + 1] === '*') {
      const end = value.indexOf('*/', i + 2);
      i = end < 0 ? n : end + 2;
      identStart = -1;
    } else if (/[\w-]/.test(c)) {
      if (identStart < 0) identStart = i;
      i++;
    } else if (c === '(' && identStart >= 0) {
      const name = value.slice(identStart, i);
      identStart = -1;
      if (!FETCH_FUNCTION.test(name)) {
        i++;
        continue;
      }
      // Only url( followed directly by a double-quoted data: string and the closing parenthesis passes.
      const close = value[i + 1] === '"' ? skipString('"', i + 1) : -1;
      const ok = name.toLowerCase() === 'url' && close > 0 && value[close] === ')' && /^"data:/i.test(value.slice(i + 1, close));
      if (!ok) return value.slice(i - name.length, i - name.length + 60).trim();
      i = close + 1;
    } else {
      identStart = -1;
      i++;
    }
  }
  return null;
}

/** Counts `@import` rules the way the parser reads them, to report what `replaceSync` dropped. */
export function countImports(raw: string): number {
  return (normalize(raw).match(/@import\b/gi) ?? []).length;
}

type Container = { cssRules: CSSRuleList; deleteRule(index: number): void };

/** `skip` collects rules that cannot be deleted in place: a namespace rule may not leave before other rules. */
function clean(container: Container, removed: string[], skip: Set<CSSRule>): void {
  const rules = container.cssRules;
  for (let i = rules.length - 1; i >= 0; i--) {
    const rule = rules[i] as CSSRule & { style?: CSSStyleDeclaration; cssRules?: CSSRuleList; deleteRule?: unknown };
    // 3 import, 10 namespace
    if (rule.type === 3 || rule.type === 10) {
      removed.push(rule.cssText.slice(0, 80));
      skip.add(rule);
      continue;
    }
    if (rule.style) {
      const style = rule.style;
      // A shorthand that contains var() serializes to "" per longhand, so its text is judged as a whole.
      const opaque: string[] = [];
      for (let p = style.length - 1; p >= 0; p--) {
        const name = style[p];
        const value = style.getPropertyValue(name);
        if (!value) {
          opaque.push(name);
          continue;
        }
        const bad = unsafeReference(value);
        if (bad) {
          removed.push(bad);
          style.removeProperty(name);
        }
      }
      const badOpaque = opaque.length ? unsafeReference(style.cssText) : null;
      if (badOpaque) {
        removed.push(badOpaque);
        for (const name of opaque) style.removeProperty(name);
      }
    }
    if (rule.cssRules && typeof rule.deleteRule === 'function') {
      clean(rule as unknown as Container, removed, skip);
    } else if (!rule.style && !rule.cssRules) {
      // Rules without declarations (@counter-style, @font-feature-values, @property): judge their text.
      const bad = unsafeReference(rule.cssText);
      if (bad) {
        removed.push(bad);
        container.deleteRule(i);
      }
    }
  }
}

/** Returns null when this runtime cannot sanitize; callers must then refuse the stylesheet. */
export function sanitizeCss(raw: string): SanitizeResult | null {
  if (!canSanitize()) return null;
  const removed: string[] = [];
  const imports = countImports(raw);
  const sheet = new CSSStyleSheet();
  try {
    sheet.replaceSync(raw);
  } catch {
    return null;
  }
  for (let i = 0; i < imports; i++) removed.push('@import');
  const skip = new Set<CSSRule>();
  clean(sheet as unknown as Container, removed, skip);
  return { css: Array.from(sheet.cssRules).filter((r) => !skip.has(r)).map((r) => r.cssText).join('\n'), removed };
}
