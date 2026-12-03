import { compileExpression, runExpression } from './compile';
import type { Env } from './env';
import { Duration, asDate, isEmptyValue, equals, type Value } from './values';

export interface SummaryResult {
  name: string;
  value: Value;
}

export const BUILTIN_SUMMARIES = ['Average', 'Min', 'Max', 'Sum', 'Range', 'Median', 'Stddev', 'Earliest', 'Latest', 'Checked', 'Unchecked', 'Empty', 'Filled', 'Unique'] as const;

const nums = (v: Value[]) => v.filter((x): x is number => typeof x === 'number' && !Number.isNaN(x));
const dates = (v: Value[]) => v.map(asDate).filter((d): d is Date => d !== null);

function builtin(name: string, values: Value[]): Value | undefined {
  switch (name.toLowerCase()) {
    case 'average': { const n = nums(values); return n.length ? n.reduce((a, b) => a + b, 0) / n.length : null; }
    case 'sum': { const n = nums(values); return n.length ? n.reduce((a, b) => a + b, 0) : null; }
    case 'min': {
      const n = nums(values);
      if (n.length) return Math.min(...n);
      const d = dates(values);
      return d.length ? new Date(Math.min(...d.map((x) => x.getTime()))) : null;
    }
    case 'max': {
      const n = nums(values);
      if (n.length) return Math.max(...n);
      const d = dates(values);
      return d.length ? new Date(Math.max(...d.map((x) => x.getTime()))) : null;
    }
    case 'range': {
      const n = nums(values);
      if (n.length) return Math.max(...n) - Math.min(...n);
      const d = dates(values).map((x) => x.getTime());
      return d.length ? new Duration(Math.max(...d) - Math.min(...d)) : null;
    }
    case 'median': {
      const n = nums(values).sort((a, b) => a - b);
      if (!n.length) return null;
      const mid = n.length >> 1;
      return n.length % 2 ? n[mid] : (n[mid - 1] + n[mid]) / 2;
    }
    case 'stddev': {
      const n = nums(values);
      if (!n.length) return null;
      const mean = n.reduce((a, b) => a + b, 0) / n.length;
      return Math.sqrt(n.reduce((a, b) => a + (b - mean) ** 2, 0) / n.length);
    }
    case 'earliest': { const d = dates(values); return d.length ? new Date(Math.min(...d.map((x) => x.getTime()))) : null; }
    case 'latest': { const d = dates(values); return d.length ? new Date(Math.max(...d.map((x) => x.getTime()))) : null; }
    case 'checked': return values.filter((x) => x === true).length;
    case 'unchecked': return values.filter((x) => x === false).length;
    case 'empty': return values.filter(isEmptyValue).length;
    case 'filled': return values.filter((x) => !isEmptyValue(x)).length;
    case 'unique': {
      const seen: Value[] = [];
      for (const x of values) if (!isEmptyValue(x) && !seen.some((s) => equals(s, x))) seen.push(x);
      return seen.length;
    }
  }
  return undefined;
}

/** Applies a default summary by name, or a custom one from `custom` (a formula over `values`). */
export function summarize(name: string, values: Value[], custom: Record<string, string>, env: Env): SummaryResult {
  const b = builtin(name, values);
  if (b !== undefined) return { name, value: b };
  const src = custom[name];
  if (src === undefined) return { name, value: null };
  const compiled = compileExpression(src);
  const value = env.withLocals({ values }, () => runExpression(compiled, env));
  return { name, value };
}
