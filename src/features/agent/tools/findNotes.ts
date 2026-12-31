import type { VaultTool } from '../types';
import { allNotes, byText, capped, defineTool, eachVisible, limitProp, objectSchema, optString, readLimit, stringProp, ToolError, type Input } from './shared';

function optScalar(input: Input, key: string): string | undefined {
  const v = input[key];
  return typeof v === 'number' || typeof v === 'boolean' ? String(v) : optString(input, key);
}

export function findNotesTool(): VaultTool {
  return defineTool({
    name: 'find_notes',
    kind: 'read',
    description:
      'Lists notes by tag, property (optionally with a value) and part of the path; all given filters must match. ' +
      'Prefer it to grep for metadata questions such as "which notes have status draft".',
    inputSchema: objectSchema({
      tag: stringProp('Tag, with or without "#"; nested tags match.'),
      property: stringProp('Frontmatter property name.'),
      value: stringProp('Value the property must have; for lists, one element.'),
      name: stringProp('Text the path must contain.'),
      limit: limitProp,
    }),
    async run(app, input, ctx) {
      const limit = readLimit(input);
      const tag = optString(input, 'tag')?.trim().replace(/^#/, '');
      const property = optString(input, 'property')?.trim().toLowerCase();
      const value = optScalar(input, 'value')?.toLowerCase();
      const name = optString(input, 'name')?.trim().toLowerCase();
      if (!tag && !property && !name) throw new ToolError('Give at least one of "tag", "property" or "name".');
      if (value !== undefined && !property) throw new ToolError('"value" needs "property".');
      let paths = tag ? app.metadata.filesWithTag(`#${tag.toLowerCase()}`) : allNotes(app);
      if (name) paths = paths.filter((p) => p.toLowerCase().includes(name));
      const found: string[] = [];
      await eachVisible(ctx, paths, (path) => {
        if (property) {
          const entry = Object.entries(app.metadata.getCache(path)?.frontmatter ?? {}).find(([k]) => k.toLowerCase() === property);
          if (!entry) return;
          if (value !== undefined) {
            const values = Array.isArray(entry[1]) ? entry[1] : [entry[1]];
            if (!values.some((v) => String(v).toLowerCase() === value)) return;
          }
        }
        found.push(path);
      });
      return found.length ? capped(found.sort(byText), limit, 'notes') : 'No notes match.';
    },
  });
}
