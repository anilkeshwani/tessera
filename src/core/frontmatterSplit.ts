// Kept apart from frontmatter.ts so code that only locates the block does not load the YAML library.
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
