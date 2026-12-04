import { isMap, parse, parseDocument, stringify } from 'yaml';
import { patchYaml } from './frontmatterEdit';
import { splitFrontmatter } from './frontmatterSplit';

export { splitFrontmatter, type FrontmatterSplit } from './frontmatterSplit';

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
 * Applies `mutator` to the note's frontmatter and returns the new text. Only the lines of entries
 * that change are rewritten, at any depth: comments, spacing, quoting, key order, blank lines and
 * line endings elsewhere stay byte for byte. New keys go last, the body is kept byte for byte and
 * an emptied block is removed. Throws when the existing YAML is invalid, so a bad block is never
 * overwritten.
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
  if (Object.keys(next).filter((k) => next[k] !== undefined).length === 0) return text.slice(split.bodyStart);
  const patched = patchYaml(split.yaml, next);
  if (patched !== null) {
    if (patched === split.yaml) return text;
    return text.slice(0, split.yamlStart) + patched + text.slice(split.yamlStart + split.yaml.length);
  }
  // Shapes the patcher cannot address (a top-level flow mapping, say) are re-serialized.
  if (!isMap(doc.contents)) doc.contents = doc.createNode({}) as unknown as typeof doc.contents;
  for (const key of Object.keys(original)) if (!(key in next) || next[key] === undefined) doc.delete(key);
  for (const [key, value] of Object.entries(next)) {
    if (value === undefined) continue;
    if (key in original && JSON.stringify(original[key]) === JSON.stringify(value)) continue;
    doc.set(key, value);
  }
  let yaml = doc.toString({ lineWidth: 0 });
  if (!yaml.endsWith('\n')) yaml += '\n';
  const nl = text[split.yamlStart - 2] === '\r' ? '\r\n' : '\n';
  if (nl !== '\n') yaml = yaml.replace(/\r?\n/g, nl);
  const head = text.charCodeAt(0) === 0xfeff ? '\ufeff' : '';
  const fence = text.slice(0, split.blockEnd).trimEnd().endsWith('...') ? '...' : '---';
  const tail = text.slice(split.blockEnd, split.bodyStart);
  return `${head}---${nl}${yaml}${fence}${tail}${text.slice(split.bodyStart)}`;
}
