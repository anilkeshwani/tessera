import { parseYaml, splitFrontmatter, updateFrontmatter } from '@/core/frontmatter';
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

export interface TemplateParts {
  properties: Record<string, unknown> | null;
  body: string;
}

/** Separates the template's frontmatter from the text that gets inserted at the cursor. */
export function splitTemplate(template: string): TemplateParts {
  const s = splitFrontmatter(template);
  if (s.yaml === null) return { properties: null, body: template };
  const properties = parseYaml(s.yaml);
  // Invalid YAML stays in the body so nothing the user wrote is lost.
  if (properties === null) return { properties: null, body: template };
  return { properties, body: s.body };
}

export interface TextEdit {
  from: number;
  to: number;
  insert: string;
}

/** The edit that merges `incoming` properties into a note, or null when nothing changes or the note's YAML is invalid. */
export function propertiesEdit(noteText: string, incoming: Record<string, unknown>): TextEdit | null {
  if (!Object.keys(incoming).length) return null;
  let next: string;
  try {
    next = updateFrontmatter(noteText, (fm) => mergeProperties(fm, incoming));
  } catch {
    return null;
  }
  if (next === noteText) return null;
  const oldEnd = splitFrontmatter(noteText).bodyStart;
  const newEnd = splitFrontmatter(next).bodyStart;
  return { from: 0, to: oldEnd, insert: next.slice(0, newEnd) };
}

/** Applies `fn` to every string inside a parsed YAML value, keeping its shape. */
export function mapStrings(value: unknown, fn: (s: string) => string): unknown {
  if (typeof value === 'string') return fn(value);
  if (Array.isArray(value)) return value.map((v) => mapStrings(v, fn));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, mapStrings(v, fn)]));
  return value;
}
