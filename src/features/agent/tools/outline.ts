import type { VaultTool } from '../types';
import { capped, defineTool, MAX_LIMIT, objectSchema, reqString, resolveFile, stringProp, ToolError } from './shared';

export function getOutlineTool(): VaultTool {
  return defineTool({
    name: 'get_outline',
    kind: 'read',
    description:
      'Returns a note\'s headings with line numbers, property names, tags and word count. Use it before reading a long note to pick a section.',
    inputSchema: objectSchema({ path: stringProp('Note path or name.') }, ['path']),
    async run(app, input, ctx) {
      const { path } = resolveFile(app, ctx, reqString(input, 'path'));
      const cache = app.metadata.getCache(path);
      if (!cache) throw new ToolError(`"${path}" is not in the index.`);
      const keys = Object.keys(cache.frontmatter ?? {});
      const headings = cache.headings.map((h) => `L${h.pos.line + 1} ${'#'.repeat(h.level)} ${h.heading}`);
      return [
        path,
        `Words: ${cache.wordCount}`,
        `Properties: ${keys.join(', ') || 'none'}`,
        `Tags: ${app.metadata.allTags(path).join(' ') || 'none'}`,
        headings.length ? `Headings:\n${capped(headings, MAX_LIMIT, 'headings')}` : 'Headings: none',
      ].join('\n');
    },
  });
}
