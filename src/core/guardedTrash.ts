import { joinPath } from './path';
import type { Vault } from './vault';

/** Defers delete notifications until both the moved text and the caller still agree to deletion. */
export async function guardedTrash(vault: Vault, path: string, text: string, unchanged: () => boolean, commit: () => void): Promise<boolean> {
  const entry = vault.get(path);
  if (!entry || entry.isFolder) return false;
  const fs = vault.fs;
  let dest = joinPath('.trash', entry.name);
  for (let i = 2; await fs.stat(dest); i++) dest = joinPath('.trash', `${entry.stem} ${i}.${entry.ext}`);
  await fs.mkdir('.trash');
  if (await fs.readText(path) !== text || !unchanged()) return false;
  await fs.rename(path, dest);
  let committed = false;
  try {
    const moved = await fs.readText(dest);
    const replacement = await fs.stat(path);
    committed = moved === text && !replacement && unchanged();
    if (committed) commit();
    return committed;
  } finally {
    if (!committed) {
      // A writer may have re-created the original path. Keep both versions in that case.
      if (!await fs.stat(path)) await fs.rename(dest, path);
      const stat = await fs.stat(path);
      if (stat) vault.applyExternalChanges([{ type: 'modify', path, stat }]);
    }
  }
}
