import { isMap, parse, parseDocument, stringify } from 'yaml';

export interface FrontmatterSplit {
  /** YAML source between the fences, or null when the file has no frontmatter block. */
  yaml: string | null;
  body: string;
  /** Offset of `body` in the original text. */
  bodyStart: number;
  /** Offset of the first YAML character (after the opening fence line). -1 without frontmatter. */
  yamlStart: number;
  /** Offset just past the closing fence line content (before its line break). -1 without frontmatter. */
  blockEnd: number;
}

/**
 * Finds a frontmatter block: a first line of exactly "---" (a BOM is allowed) and a later line of
 * "---" or "...". Without a closing fence the file has no frontmatter.
 */
export function splitFrontmatter(text: string): FrontmatterSplit {
  const none: FrontmatterSplit = { yaml: null, body: text, bodyStart: 0, yamlStart: -1, blockEnd: -1 };
  let i = text.charCodeAt(0) === 0xfeff ? 1 : 0;
  if (!text.startsWith('---', i)) return none;
  let j = i + 3;
  while (text[j] === ' ' || text[j] === '\t') j++;
  if (text[j] === '\r') j++;
  if (text[j] !== '\n') return none;
  const yamlStart = j + 1;
  let lineStart = yamlStart;
  while (lineStart <= text.length) {
    let lineEnd = text.indexOf('\n', lineStart);
    if (lineEnd < 0) lineEnd = text.length;
    const contentEnd = lineEnd > lineStart && text[lineEnd - 1] === '\r' ? lineEnd - 1 : lineEnd;
    const line = text.slice(lineStart, contentEnd).trimEnd();
    if (line === '---' || line === '...') {
      let yamlEnd = lineStart;
      if (yamlEnd > yamlStart) yamlEnd--;
      if (yamlEnd > yamlStart && text[yamlEnd - 1] === '\r') yamlEnd--;
      const bodyStart = lineEnd < text.length ? lineEnd + 1 : text.length;
      return { yaml: text.slice(yamlStart, yamlEnd), body: text.slice(bodyStart), bodyStart, yamlStart, blockEnd: contentEnd };
    }
    if (lineEnd >= text.length) break;
    lineStart = lineEnd + 1;
  }
  return none;
}

/** Parses YAML source into a plain object. Invalid YAML or a non-mapping document yields null. */
export function parseYaml(yaml: string): Record<string, unknown> | null {
  if (!yaml.trim()) return {};
  try {
    const v = parse(yaml, { uniqueKeys: false, prettyErrors: false });
    if (v === null || v === undefined) return {};
    return typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** Frontmatter of a whole note, or null when there is none or it is invalid. */
export function parseFrontmatter(text: string): Record<string, unknown> | null {
  const { yaml } = splitFrontmatter(text);
  return yaml === null ? null : parseYaml(yaml);
}

/** A full frontmatter block with fences and a trailing newline, or "" for an empty object. */
export function stringifyFrontmatter(data: Record<string, unknown>): string {
  if (Object.keys(data).length === 0) return '';
  return `---\n${stringify(data, { lineWidth: 0 })}---\n`;
}

/**
 * Applies `mutator` to the note's frontmatter and returns the new text. Untouched keys keep their
 * formatting and comments, new keys go last, the body is kept byte for byte and an emptied block
 * is removed. Throws when the existing YAML is invalid, so a bad block is never overwritten.
 */
export function updateFrontmatter(
  text: string,
  mutator: (fm: Record<string, unknown>) => void | Record<string, unknown>,
): string {
  const split = splitFrontmatter(text);
  if (split.yaml === null) {
    const fm: Record<string, unknown> = {};
    const next = mutator(fm) ?? fm;
    const block = stringifyFrontmatter(next);
    return block + text;
  }
  const doc = parseDocument(split.yaml, { uniqueKeys: false });
  if (doc.errors.length) throw new Error(`Invalid frontmatter: ${doc.errors[0].message}`);
  const before = doc.contents === null ? {} : doc.toJS();
  if (typeof before !== 'object' || before === null || Array.isArray(before)) throw new Error('Frontmatter is not a mapping');
  const original = structuredClone(before) as Record<string, unknown>;
  const working = before as Record<string, unknown>;
  const next = mutator(working) ?? working;
  if (Object.keys(next).length === 0) return text.slice(split.bodyStart);
  if (!isMap(doc.contents)) doc.contents = doc.createNode({}) as unknown as typeof doc.contents;
  for (const key of Object.keys(original)) if (!(key in next)) doc.delete(key);
  for (const [key, value] of Object.entries(next)) {
    if (key in original && JSON.stringify(original[key]) === JSON.stringify(value)) continue;
    doc.set(key, value);
  }
  let yaml = doc.toString({ lineWidth: 0 });
  if (!yaml.endsWith('\n')) yaml += '\n';
  const nl = text[split.yamlStart - 2] === '\r' ? '\r\n' : '\n';
  if (nl !== '\n') yaml = yaml.replace(/\r?\n/g, nl);
  const head = text.charCodeAt(0) === 0xfeff ? '﻿' : '';
  const fence = text.slice(0, split.blockEnd).trimEnd().endsWith('...') ? '...' : '---';
  const tail = text.slice(split.blockEnd, split.bodyStart);
  return `${head}---${nl}${yaml}${fence}${tail}${text.slice(split.bodyStart)}`;
}
