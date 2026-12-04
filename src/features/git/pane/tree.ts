import type { GitFileChange } from '@/platform/gitNative';
import type { GroupId } from '../commitState';

export type PaneRow =
  | { t: 'group'; key: string; g: GroupId; title: string; count: number; files: GitFileChange[] }
  | { t: 'folder'; key: string; g: GroupId; path: string; name: string; depth: number; files: GitFileChange[] }
  | { t: 'file'; key: string; g: GroupId; file: GitFileChange; depth: number };

interface Folder {
  name: string;
  path: string;
  folders: Map<string, Folder>;
  files: GitFileChange[];
  all: GitFileChange[];
}

const newFolder = (name: string, path: string): Folder => ({ name, path, folders: new Map(), files: [], all: [] });

/** Builds a folder tree and merges chains of single-child folders into one row ("a/b/c"), as VS Code does. */
export function buildTree(files: readonly GitFileChange[]): Folder {
  const root = newFolder('', '');
  for (const f of files) {
    const parts = f.path.split('/');
    let cur = root;
    cur.all.push(f);
    for (let i = 0; i < parts.length - 1; i++) {
      const path = parts.slice(0, i + 1).join('/');
      let next = cur.folders.get(parts[i]);
      if (!next) cur.folders.set(parts[i], (next = newFolder(parts[i], path)));
      next.all.push(f);
      cur = next;
    }
    cur.files.push(f);
  }
  const compress = (d: Folder): Folder => {
    for (const [k, child] of d.folders) {
      let c = child;
      while (c.files.length === 0 && c.folders.size === 1) {
        const only = [...c.folders.values()][0];
        c = { ...only, name: `${c.name}/${only.name}` };
      }
      d.folders.set(k, compress(c));
    }
    return d;
  };
  return compress(root);
}

export const fileKey = (g: GroupId, path: string) => `${g}\u0000${path}`;
export const folderKey = (g: GroupId, path: string) => `${g}\u0000${path}/`;

/** Flattens the groups into list rows. Collapsed groups and folders contribute only their own row. */
export function paneRows(groups: { g: GroupId; title: string; files: GitFileChange[] }[], tree: boolean, collapsed: ReadonlySet<string>): PaneRow[] {
  const out: PaneRow[] = [];
  for (const { g, title, files } of groups) {
    if (!files.length) continue;
    const gk = `group:${g}`;
    out.push({ t: 'group', key: gk, g, title, count: files.length, files });
    if (collapsed.has(gk)) continue;
    if (!tree) {
      for (const file of files) out.push({ t: 'file', key: fileKey(g, file.path), g, file, depth: 0 });
      continue;
    }
    const walk = (d: Folder, depth: number) => {
      const folders = [...d.folders.values()].sort((a, b) => a.name.localeCompare(b.name));
      for (const sub of folders) {
        const key = folderKey(g, sub.path);
        out.push({ t: 'folder', key, g, path: sub.path, name: sub.name, depth, files: sub.all });
        if (!collapsed.has(key)) walk(sub, depth + 1);
      }
      for (const file of [...d.files].sort((a, b) => a.path.localeCompare(b.path))) out.push({ t: 'file', key: fileKey(g, file.path), g, file, depth });
    };
    walk(buildTree(files), 0);
  }
  return out;
}
