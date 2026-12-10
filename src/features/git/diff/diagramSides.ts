import type { App } from '@/core/app';
import type { GitDiffRequest, NativeGit } from '@/platform/gitNative';
import type { GitStore } from '../api';

type Read = () => Promise<string | null>;

export function diagramSides(
  app: { vault: Pick<App['vault'], 'get' | 'read'> },
  store: Pick<GitStore, 'vaultId' | 'toVaultPath'> & { native: Pick<NativeGit, 'showFile'> | null },
  req: GitDiffRequest,
  paths: { oldPath: string | null; newPath: string | null },
): { old: Read; new: Read } {
  const git = (ref: string, path: string | null): Read => async () =>
    path === null ? null : await store.native?.showFile(store.vaultId, ref, path) ?? null;
  const vault: Read = async () => {
    const p = paths.newPath && store.toVaultPath(paths.newPath);
    if (!p || !app.vault.get(p)) return null;
    return app.vault.read(p);
  };
  switch (req.kind) {
    case 'worktree':
      return { old: git('', paths.oldPath), new: vault };
    case 'staged':
      return { old: git('HEAD', paths.oldPath), new: git('', paths.newPath) };
    case 'head':
      return { old: git('HEAD', paths.oldPath), new: vault };
    case 'commit':
    case 'stash':
      return { old: git(`${req.ref}~1`, paths.oldPath), new: git(req.ref!, paths.newPath) };
    case 'range':
      return { old: git(req.from!, paths.oldPath), new: git(req.to!, paths.newPath) };
  }
}
