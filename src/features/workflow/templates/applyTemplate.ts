import { parseYaml, splitFrontmatter, updateFrontmatter } from '@/core/frontmatter';
import { applyTemplate, mapStrings, mergeProperties, type TemplateContext } from './templateVars';

export { applyTemplate, mapStrings, mergeProperties, type TemplateContext } from './templateVars';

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

export function prepareNewNote(template: string, ctx: TemplateContext, properties: Record<string, unknown> = {}, supplied?: string): { content: string; cursor?: number } {
  let content = supplied ?? template;
  if (supplied === undefined) {
    const split = splitFrontmatter(template);
    const expand = (text: string) => applyTemplate(text, ctx);
    // Unquoted variables resemble YAML flow maps. Parse them as strings before expanding values.
    let prefix = 'TESSERA_TEMPLATE_';
    while (template.includes(prefix) || ctx.title.includes(prefix)) prefix += '_';
    const variables: string[] = [];
    const masked = split.yaml?.replace(/\{\{[^{}\r\n]*\}\}/g, (variable) => `${prefix}${variables.push(variable) - 1}_END`);
    const restore = (text: string) => text.replace(new RegExp(`${prefix}(\\d+)_END`, 'g'), (token, i: string) => variables[Number(i)] ?? token);
    const parsed = masked === undefined ? null : parseYaml(masked);
    if (parsed) {
      const safe = template.slice(0, split.yamlStart) + masked + template.slice(split.yamlStart + split.yaml!.length);
      content = variables.length && Object.keys(parsed).length
        ? restore(updateFrontmatter(safe, () => mapStrings(parsed, (text) => expand(restore(text))) as Record<string, unknown>))
        : template;
      const expanded = splitFrontmatter(content);
      content = content.slice(0, expanded.bodyStart) + expand(expanded.body);
    } else content = expand(template);
  }
  if (Object.keys(properties).length) content = updateFrontmatter(content, (fm) => creatorProperties(fm, properties));
  if (supplied !== undefined) return { content };
  const split = splitFrontmatter(content);
  const marker = /\{\{\s*cursor\s*\}\}/gi;
  const first = marker.exec(split.body);
  if (!first) return { content };
  return { content: content.slice(0, split.bodyStart) + split.body.replace(marker, ''), cursor: split.bodyStart + first.index };
}

function creatorProperties(template: Record<string, unknown>, creator: Record<string, unknown>): Record<string, unknown> {
  const result = { ...template };
  const mapping = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
  for (const [key, value] of Object.entries(creator)) {
    const merged = Object.hasOwn(template, key) && mapping(template[key]) && mapping(value) ? creatorProperties(template[key], value) : value;
    Object.defineProperty(result, key, { value: merged, enumerable: true, configurable: true, writable: true });
  }
  return result;
}
