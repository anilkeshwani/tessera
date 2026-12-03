import { parseYaml, splitFrontmatter, updateFrontmatter } from '@/core/frontmatter';
import { mergeProperties } from './templateVars';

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
