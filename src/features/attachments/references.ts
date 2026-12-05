import { parseDocument } from 'yaml';

export interface SourceReferences { paths: string[]; bases?: string[]; warning?: string; error?: string }

export function* strings(value: unknown): Generator<string> {
  const stack = [value];
  const seen = new Set<object>();
  while (stack.length) {
    const item = stack.pop();
    if (typeof item === 'string') yield item;
    else if (item && typeof item === 'object' && !seen.has(item)) {
      seen.add(item);
      stack.push(...Object.values(item));
    }
  }
}

export function localTarget(value: string): string | null {
  let s = value.trim().replace(/^!?(?:\[\[)([\s\S]*?)\]\]$/, '$1').split('|')[0];
  if (!s || /^(?:[a-z][a-z\d+.-]*:|\/\/|#)/i.test(s)) return null;
  s = s.split('#')[0].split('?')[0];
  try { s = decodeURIComponent(s); } catch { /* Malformed escapes can be literal file names. */ }
  return s.replace(/\\([ ()[\]])/g, '$1');
}

export function* referenceDefinitions(text: string): Generator<{ from: number; to: number; value: string; angle: boolean }> {
  for (const m of text.matchAll(/^([ \t]*\[(?:\\[^\r\n]|[^\]\\\r\n])+\]:[ \t]*(?:\r?\n[ \t]*)?)(?:<([^>\r\n]+)>|((?:\\[^\r\n]|[^\s\\])+))/gm)) {
    const angle = m[2] !== undefined;
    const value = m[2] ?? m[3];
    const from = m.index! + m[1].length + (angle ? 1 : 0);
    yield { from, to: from + value.length, value, angle };
  }
}

/** Raw syntax also protects examples inside code, comments and reference definitions. */
export function rawLinkTargets(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(/!?\[\[([^\]\n]+)\]\]/g)) out.push(m[1]);
  for (const match of text.matchAll(/\]\(\s*/g)) {
    let i = match.index! + match[0].length;
    const angle = text[i] === '<';
    if (angle) i++;
    const start = i;
    let depth = 0;
    for (; i < text.length; i++) {
      const ch = text[i];
      if (ch === '\\') { i++; continue; }
      if (angle ? ch === '>' : /\s/.test(ch) || (ch === ')' && depth === 0)) break;
      if (!angle && ch === '(') depth++;
      if (!angle && ch === ')') depth--;
    }
    if (i > start) out.push(text.slice(start, i));
  }
  for (const definition of referenceDefinitions(text)) out.push(definition.value);
  return out;
}

function dataTargets(text: string, bases?: string[]): string[] {
  const doc = parseDocument(text);
  if (doc.errors.length) throw new Error('Could not parse database references.');
  const data = doc.toJS({ maxAliasCount: 100 });
  if (bases && data?.formulas) bases.push(text);
  const literals = bases && data?.formulas ? {
    ...data, formulas: undefined, filters: undefined,
    views: Array.isArray(data.views) ? data.views.map((view: unknown) => view && typeof view === 'object' ? { ...view, filters: undefined } : view) : data.views,
  } : data;
  const out = [...strings(literals)];
  for (const value of [...out]) {
    out.push(...rawLinkTargets(value));
    for (const m of value.matchAll(/["'`]([^"'`\n]+)["'`]/g)) out.push(m[1]);
  }
  return out;
}

function frontmatterTextTargets(text: string): string[] {
  const paths = rawLinkTargets(text);
  for (const line of text.split(/\r?\n/)) {
    const value = line.replace(/^\s*(?:[^:]+:\s*|-\s*)/, '').trim();
    paths.push(value);
    for (const match of value.matchAll(/[^\s"'`\[\]{},:]+\.[\p{L}\p{N}]+/gu)) paths.push(match[0]);
    for (const part of value.split(/[,\[\]{}"'`]/)) {
      const candidate = part.trim().replace(/\s+#.*$/, '');
      if (candidate) paths.push(candidate);
    }
  }
  return paths;
}

export function sourceReferences(text: string, kind: 'markdown' | 'canvas' | 'database' | 'css'): SourceReferences {
  try {
    const bases: string[] = [];
    const blocks = kind === 'markdown' ? [...text.matchAll(/^\s*(`{3,}|~{3,})\s*base\s*\r?\n([\s\S]*?)^\s*\1\s*$/gm)] : [];
    let prose = text;
    for (const block of [...blocks].reverse()) prose = prose.slice(0, block.index) + prose.slice(block.index! + block[0].length);
    const paths = kind === 'database' ? [] : rawLinkTargets(prose);
    let warning: string | undefined;
    if (kind === 'canvas') {
      const data: unknown = JSON.parse(text);
      if (!data || typeof data !== 'object' || !Array.isArray((data as { nodes?: unknown }).nodes)) throw new Error('Invalid canvas.');
      for (const node of (data as { nodes: { type?: string; file?: string; background?: string }[] }).nodes) {
        if (node.type === 'file') {
          if (typeof node.file !== 'string') throw new Error('Invalid canvas file node.');
          paths.push(node.file);
        }
        if (node.type === 'group' && typeof node.background === 'string') paths.push(node.background);
      }
    } else if (kind === 'database') paths.push(...dataTargets(text, bases));
    else if (kind === 'css') {
      for (const m of text.matchAll(/url\(\s*(?:"([^"]*)"|'([^']*)'|([^)]*?))\s*\)|@import\s+["']([^"']+)["']/gi)) {
        paths.push((m[1] ?? m[2] ?? m[3] ?? m[4]).replace(/\\(?:([0-9a-f]{1,6})\s?|([\s\S]))/gi, (_, hex: string, char: string) => {
          const code = hex ? parseInt(hex, 16) : 0;
          return hex ? String.fromCodePoint(code > 0 && code <= 0x10ffff ? code : 0xfffd) : /[\r\n\f]/.test(char) ? '' : char;
        }));
      }
    } else {
      const fm = text.match(/^\uFEFF?---\r?\n([\s\S]*?)\r?\n(?:---|\.\.\.)\s*(?:\r?\n|$)/);
      if (fm) {
        try { paths.push(...dataTargets(fm[1])); }
        catch {
          paths.push(...frontmatterTextTargets(fm[1]));
          warning = 'Invalid note frontmatter. Checked its text for attachment references.';
        }
      }
      for (const block of blocks) paths.push(...dataTargets(block[2], bases));
    }
    return { paths: [...new Set(paths)], ...(bases.length ? { bases } : {}), ...(warning ? { warning } : {}) };
  } catch (error) {
    return { paths: [], error: error instanceof Error ? error.message : String(error) };
  }
}

export function matchesIgnore(path: string, pattern: string): boolean {
  const p = pattern.trim().replace(/^\/+|\/+$/g, '').normalize('NFC');
  if (!p) return false;
  if (!/[?*]/.test(p)) return path.toLowerCase() === p.toLowerCase() || path.toLowerCase().startsWith(p.toLowerCase() + '/');
  let expression = '';
  for (let i = 0; i < p.length; i++) {
    const ch = p[i];
    if (ch === '*' && p[i + 1] === '*') {
      i++;
      if (p[i + 1] === '/') { i++; expression += '(?:.*/)?'; }
      else expression += '.*';
    } else if (ch === '*') expression += '[^/]*';
    else if (ch === '?') expression += '[^/]';
    else expression += ch.replace(/[\\^$+.()|[\]{}]/g, '\\$&');
  }
  return new RegExp(`^(?:${expression})(?:/.*)?$`, 'i').test(path);
}
