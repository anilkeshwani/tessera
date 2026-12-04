import type { FileApp } from '@/core/fileRename';
import { encodeMarkdownLinkPath } from '@/core/links';
import { updateFrontmatter, parseFrontmatter } from '@/core/frontmatter';
import { isMarkdown } from '@/core/path';
import { applyEdits, diffEdits, mapRange, type Edit } from '@/core/replace/plan';
import { localTarget, referenceDefinitions, strings } from './references';
import type { AttachmentMove } from './follow';

export function extraReferenceRewriter(app: FileApp, text: string, source: string, destination: string, moves: AttachmentMove[]): (current: string) => string {
  const targets = new Map(moves.map((m) => [m.from, m.to]));
  const replacement = (value: string, onlyMoved = true) => {
    const target = localTarget(value);
    const path = target && app.metadata.resolve(target, source);
    if (!path || isMarkdown(path) || (onlyMoved && !targets.has(path))) return null;
    if (!onlyMoved && !targets.has(path) && app.metadata.resolve(target!, destination) === path) return null;
    const next = targets.get(path) ?? path;
    const suffix = value.match(/[?#|][\s\S]*$/)?.[0] ?? '';
    return next + suffix;
  };
  const properties = new Map<string, string>();
  for (const value of strings(parseFrontmatter(text))) {
    if (/\[\[|\]\(/.test(value)) continue;
    const next = replacement(value, false);
    if (next && next !== value) properties.set(value, next);
  }
  const tokens = new Map<string, string>();
  const definitions: Edit[] = [];
  for (const definition of referenceDefinitions(text)) {
    const next = replacement(definition.value, false);
    if (next && next !== definition.value) definitions.push({ from: definition.from, to: definition.to, insert: definition.angle ? next : encodeMarkdownLinkPath(next) });
  }
  const bases = [...text.matchAll(/^\s*(`{3,}|~{3,})\s*base\s*\r?\n([\s\S]*?)^\s*\1\s*$/gm)].map((m) => [m.index!, m.index! + m[0].length]);
  for (const m of text.matchAll(/!?\[\[([^\]\n]+)\]\]|!?\[[^\]\n]*\]\(\s*(?:<([^>\n]+)>|((?:\\.|[^\s()]|\([^()]*\))+))/g)) {
    const value = m[1] ?? m[2] ?? m[3] ?? m[4];
    const next = replacement(value);
    if (next && next !== value) tokens.set(m[0], m[0].replace(value, m[3] ? encodeMarkdownLinkPath(next) : next));
  }
  for (const [start, end] of bases) for (const m of text.slice(start, end).matchAll(/["']([^"'\n]+)["']/g)) {
    const next = replacement(m[1]);
    if (next && next !== m[1]) tokens.set(m[0], m[0].replace(m[1], next));
  }
  return (current) => {
    const since = definitions.length ? diffEdits(text, current) : [];
    const edits: Edit[] = [];
    for (const definition of definitions) {
      const from = mapRange(since, definition.from, definition.to);
      const length = definition.to - definition.from;
      if (from !== null && current.slice(from, from + length) === text.slice(definition.from, definition.to)) edits.push({ from, to: from + length, insert: definition.insert });
    }
    let next = applyEdits(current, edits);
    for (const [from, to] of tokens) next = next.split(from).join(to);
    if (!properties.size) return next;
    return updateFrontmatter(next, (data) => {
      const stack: Record<string, unknown>[] = [data];
      const seen = new Set<object>();
      while (stack.length) {
        const item = stack.pop()!;
        if (seen.has(item)) continue;
        seen.add(item);
        for (const [key, value] of Object.entries(item)) {
          if (typeof value === 'string' && properties.has(value)) item[key] = properties.get(value)!;
          else if (value && typeof value === 'object') stack.push(value as Record<string, unknown>);
        }
      }
    });
  };
}
