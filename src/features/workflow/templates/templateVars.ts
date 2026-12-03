// Variable expansion and property merging without the YAML library, for code that runs at startup.
import { formatDate } from '../shared/dates';

export interface TemplateContext {
  /** Replaces `{{title}}`. */
  title: string;
  /** Time of insertion. `{{time}}` always uses it. */
  now: Date;
  /** Replaces `{{date}}`. Defaults to `now`; daily notes pass the note's own date. */
  date?: Date;
  dateFormat: string;
  timeFormat: string;
}

const VARIABLE = /\{\{\s*(title|date|time)\s*(?::([^}]*))?\}\}/gi;

/** Expands `{{title}}`, `{{date}}`, `{{time}}`, `{{date:FORMAT}}` and `{{time:FORMAT}}`. Unknown text is kept. */
export function applyTemplate(text: string, ctx: TemplateContext): string {
  return text.replace(VARIABLE, (_m, name: string, format: string | undefined) => {
    const kind = name.toLowerCase();
    if (kind === 'title') return ctx.title;
    const custom = format?.trim();
    if (kind === 'date') return formatDate(ctx.date ?? ctx.now, custom || ctx.dateFormat);
    return formatDate(ctx.now, custom || ctx.timeFormat, 'HH:mm');
  });
}

function mergeValue(existing: unknown, incoming: unknown): unknown {
  if (Array.isArray(existing) && Array.isArray(incoming)) {
    const seen = new Set(existing.map((v) => JSON.stringify(v)));
    return [...existing, ...incoming.filter((v) => !seen.has(JSON.stringify(v)))];
  }
  if (Array.isArray(existing) && incoming !== undefined && incoming !== null && incoming !== '') return mergeValue(existing, [incoming]);
  if (existing === undefined || existing === null || existing === '') return incoming;
  return existing;
}

/** Template properties join the note's: missing keys are added, lists are united, set scalars win. */
export function mergeProperties(existing: Record<string, unknown>, incoming: Record<string, unknown>): void {
  for (const [k, v] of Object.entries(incoming)) existing[k] = mergeValue(existing[k], v);
}

/** Applies `fn` to every string inside a parsed YAML value, keeping its shape. */
export function mapStrings(value: unknown, fn: (s: string) => string): unknown {
  if (typeof value === 'string') return fn(value);
  if (Array.isArray(value)) return value.map((v) => mapStrings(v, fn));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, mapStrings(v, fn)]));
  return value;
}
