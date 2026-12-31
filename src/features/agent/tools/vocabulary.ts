import type { VaultTool } from '../types';
import { allNotes, byText, capped, defineTool, eachVisible, limitProp, objectSchema, optString, readLimit, stringProp } from './shared';

// Both tools count from the visible notes; the index's own totals would reveal what excluded notes hold.

const ranked = (counts: Map<string, number>) => [...counts].sort((a, b) => b[1] - a[1] || byText(a[0], b[0]));
const add = (counts: Map<string, number>, key: string) => counts.set(key, (counts.get(key) ?? 0) + 1);

export function listTagsTool(): VaultTool {
  return defineTool({
    name: 'list_tags',
    kind: 'read',
    description: 'Lists the vault\'s tags with the number of notes using each, most used first. Use it to learn the tag vocabulary before tagging or filtering.',
    inputSchema: objectSchema({ limit: limitProp }),
    async run(app, input, ctx) {
      const limit = readLimit(input);
      const counts = new Map<string, number>();
      await eachVisible(ctx, allNotes(app), (path) => {
        const tags = new Set<string>();
        for (const tag of app.metadata.allTags(path)) {
          const parts = tag.toLowerCase().split('/');
          for (let i = 1; i <= parts.length; i++) tags.add(parts.slice(0, i).join('/'));
        }
        for (const tag of tags) add(counts, tag);
      });
      return counts.size ? capped(ranked(counts).map(([t, n]) => `${t}\t${n}`), limit, 'tags') : 'No tags.';
    },
  });
}

export function listPropertiesTool(): VaultTool {
  return defineTool({
    name: 'list_properties',
    kind: 'read',
    description:
      'Without a name, lists frontmatter property names with note count and type; with a name, its distinct values. Use it before setting properties so names and values stay consistent.',
    inputSchema: objectSchema({ name: stringProp('Property whose values to list.'), limit: limitProp }),
    async run(app, input, ctx) {
      const limit = readLimit(input);
      const name = optString(input, 'name')?.trim().toLowerCase();
      const counts = new Map<string, number>();
      await eachVisible(ctx, allNotes(app), (path) => {
        for (const [key, value] of Object.entries(app.metadata.getCache(path)?.frontmatter ?? {})) {
          if (!name) add(counts, key);
          else if (key.toLowerCase() === name) {
            for (const v of Array.isArray(value) ? value : [value]) {
              if (v !== null && v !== '') add(counts, typeof v === 'object' ? JSON.stringify(v) : String(v));
            }
          }
        }
      });
      if (!counts.size) return name ? 'No values.' : 'No properties.';
      const types = name ? null : app.metadata.propertyNames();
      const lines = ranked(counts).map(([key, n]) => (types ? `${key}\t${n}\t${types.get(key)?.type ?? 'text'}` : `${key}\t${n}`));
      return capped(lines, limit, name ? 'values' : 'properties');
    },
  });
}
