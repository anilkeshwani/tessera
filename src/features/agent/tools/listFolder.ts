import { normalizePath } from '@/core/path';
import type { VaultEntry } from '@/core/vault';
import { yieldTask } from '@/core/yieldTask';
import type { VaultTool } from '../types';
import { assertVisible, byText, canonicalPath, capped, defineTool, limitProp, objectSchema, optBool, optString, readLimit, stringProp, ToolError } from './shared';

const describe = (e: VaultEntry) =>
  e.isFolder ? `${e.path}/` : `${e.path}\t${e.stat.size} bytes\t${new Date(e.stat.mtime).toISOString().slice(0, 10)}`;

export function listFolderTool(): VaultTool {
  return defineTool({
    name: 'list_folder',
    kind: 'read',
    description: 'Lists a folder: subfolders first, then files with size and modification date. Use it instead of ls or find.',
    inputSchema: objectSchema({
      path: stringProp('Folder path; omit for the vault root.'),
      recursive: { type: 'boolean', description: 'Include everything below the folder.' },
      limit: limitProp,
    }),
    async run(app, input, ctx) {
      const limit = readLimit(input);
      const recursive = optBool(input, 'recursive') ?? false;
      const asked = normalizePath(optString(input, 'path') ?? '');
      const folder = asked && canonicalPath(app, asked);
      if (folder) {
        assertVisible(ctx, folder, asked);
        if (!app.vault.get(folder)?.isFolder) throw new ToolError(`"${asked}" is not a folder.`);
      }
      const found: VaultEntry[] = [];
      const pending = [folder];
      for (let i = 0; i < pending.length; i++) {
        if (i && i % 500 === 0) await yieldTask();
        for (const entry of app.vault.childrenOf(pending[i])) {
          if (ctx.isExcluded(entry.path)) continue;
          found.push(entry);
          if (recursive && entry.isFolder) pending.push(entry.path);
        }
      }
      found.sort((a, b) => Number(b.isFolder) - Number(a.isFolder) || byText(a.path, b.path));
      return found.length ? capped(found.map(describe), limit, 'entries') : 'The folder is empty.';
    },
  });
}
