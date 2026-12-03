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

const FETCH_FUNCTIONS = /(?:^|[^\w-])(?:-webkit-)?(?:image-set|image|src|cross-fade|element)\s*\(/i;

/** Resolves CSS escapes and drops comments, so `u\72l(` and `ur/**\/l` forms read as written by the parser. */
function normalize(value: string): string {
  return value
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\\([0-9a-f]{1,6})[ \t\n\r\f]?/gi, (_, hex: string) => {
      const cp = parseInt(hex, 16);
      return cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : '�';
    })
    .replace(/\\([^\n])/g, '$1');
}

const isData = (s: string) => /^data:/i.test(s.trim().replace(/^["']|["']$/g, ''));

/** The first unsafe reference in a value, or null. */
export function unsafeReference(rawValue: string): string | null {
  const v = normalize(rawValue);
  for (const m of v.matchAll(/url\(\s*("[^"]*"|'[^']*'|[^)]*)\)/gi)) {
    if (!isData(m[1])) return `url(${m[1].trim()})`;
  }
  const fn = FETCH_FUNCTIONS.exec(v);
  if (fn) {
    // These functions take strings, or var()/env() that could build one, so any non-data string is unsafe.
    if (/\b(?:var|env|attr)\s*\(/i.test(v)) return v.slice(fn.index, fn.index + 60).trim();
    const strings = [...v.matchAll(/"([^"]*)"|'([^']*)'/g)].map((m) => m[1] ?? m[2] ?? '');
    const bad = strings.find((s) => !isData(s));
    if (bad !== undefined) return `${fn[0].replace(/[^\w-]/g, '')}("${bad}")`;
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
