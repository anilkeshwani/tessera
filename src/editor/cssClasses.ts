/** Normalizes a `cssclasses` property (list, or one string split on commas and whitespace) to unique valid class tokens. */
export function normalizeCssClasses(value: unknown): string[] {
  const raw = Array.isArray(value) ? value : typeof value === 'string' ? value.split(/[\s,]+/) : [];
  const out: string[] = [];
  for (const v of raw) {
    if (typeof v !== 'string') continue;
    for (const c of v.split(/[\s,]+/)) if (c && !out.includes(c)) out.push(c);
  }
  return out;
}
