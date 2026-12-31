import type { VaultTool } from '../types';
import { assertVisible, byText, capped, defineTool, limitProp, MAX_LIMIT, objectSchema, optString, readLimit, reqString, resolveFile, stringProp } from './shared';

export function getBacklinksTool(): VaultTool {
  return defineTool({
    name: 'get_backlinks',
    kind: 'read',
    description:
      'Lists every link pointing at a note, with source path, line and the link as written. Prefer it to grep: it follows aliases and relative paths.',
    inputSchema: objectSchema({ path: stringProp('Note path or name.'), limit: limitProp }, ['path']),
    async run(app, input, ctx) {
      const limit = readLimit(input);
      const { path } = resolveFile(app, ctx, reqString(input, 'path'));
      const lines = app.metadata
        .backlinks(path)
        .filter((b) => !ctx.isExcluded(b.source))
        .sort((a, b) => byText(a.source, b.source))
        .flatMap((b) => b.refs.map((r) => `${b.source} L${r.pos.line + 1}: ${r.original}`));
      return lines.length ? capped(lines, limit, 'links') : `No links point to ${path}.`;
    },
  });
}

export function getOutgoingLinksTool(): VaultTool {
  return defineTool({
    name: 'get_outgoing_links',
    kind: 'read',
    description: 'Lists what a note links to and embeds: resolved target paths, then unresolved links as written.',
    inputSchema: objectSchema({ path: stringProp('Note path or name.') }, ['path']),
    async run(app, input, ctx) {
      const { path } = resolveFile(app, ctx, reqString(input, 'path'));
      const cache = app.metadata.getCache(path);
      const resolved = new Set<string>();
      const unresolved = new Set<string>();
      for (const ref of [...(cache?.links ?? []), ...(cache?.embeds ?? [])]) {
        if (!ref.path) continue;
        const target = app.metadata.resolve(ref.path, path);
        if (target === null) unresolved.add(ref.path);
        else if (!ctx.isExcluded(target)) resolved.add(target);
      }
      const lines = [...resolved, ...[...unresolved].map((u) => `unresolved: ${u}`)];
      return lines.length ? capped(lines, MAX_LIMIT, 'links') : `${path} has no links.`;
    },
  });
}

/** The target path inside "[[Note#H|alias]]", "[text](Note.md)" or a bare link text. */
function linkTarget(link: string): string {
  const text = link.trim().replace(/^!/, '');
  const markdown = /^\[[^[\]]*\]\(\s*<?(.*?)>?\s*\)$/.exec(text);
  let target = markdown ? markdown[1] : text.replace(/^\[\[|\]\]$/g, '').split('|')[0];
  if (markdown) {
    try {
      target = decodeURIComponent(target);
    } catch {
      // A stray "%" means the target was not encoded.
    }
  }
  return target.split('#')[0].replace(/\\$/, '').trim();
}

export function resolveLinkTool(): VaultTool {
  return defineTool({
    name: 'resolve_link',
    kind: 'read',
    description: 'Says which file a link such as [[Note]] points to under this vault\'s rules, or "unresolved". Use it instead of guessing paths.',
    inputSchema: objectSchema(
      { link: stringProp('The link as written.'), from: stringProp('Path of the note that contains the link.') },
      ['link'],
    ),
    async run(app, input, ctx) {
      const link = reqString(input, 'link');
      const from = optString(input, 'from');
      const source = from?.trim() ? resolveFile(app, ctx, from).path : '';
      const target = linkTarget(link);
      const found = target ? app.metadata.resolve(target, source) : source || null;
      if (found === null) return 'unresolved';
      assertVisible(ctx, found, link);
      return found;
    },
  });
}
