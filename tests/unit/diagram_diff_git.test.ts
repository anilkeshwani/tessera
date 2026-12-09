import { describe, expect, it, vi } from 'vitest';
import type { GitDiffRequest, GitFileChange } from '@/platform/gitNative';
import { diagramSides } from '@/features/git/diff/diagramSides';
import { noteDiffKind, previousStatusPath } from '@/features/git/entryModel';

const oldPath = 'old/Flow.drawio';
const newPath = 'new/Flow.drawio';
const rename: GitFileChange = {
  path: newPath, origPath: oldPath, index: 'R', worktree: '.', untracked: false, conflicted: false,
};

describe('Git diagram diff paths', () => {
  it('uses the original path for the side that reports the rename', () => {
    expect(noteDiffKind(rename)).toBe('staged');
    expect(previousStatusPath(rename, 'staged')).toBe(oldPath);
    const editedAfterStaging = { ...rename, worktree: 'M' } as const;
    expect(noteDiffKind(editedAfterStaging)).toBe('worktree');
    expect(previousStatusPath(editedAfterStaging, 'worktree')).toBeUndefined();
    expect(previousStatusPath({ ...rename, index: '.', worktree: 'R' }, 'worktree')).toBe(oldPath);
  });

  it.each<{ request: GitDiffRequest; oldRef: string; newRef: string | null }>([
    { request: { kind: 'staged' }, oldRef: 'HEAD', newRef: '' },
    { request: { kind: 'worktree' }, oldRef: '', newRef: null },
    { request: { kind: 'head' }, oldRef: 'HEAD', newRef: null },
    { request: { kind: 'commit', ref: 'abc123' }, oldRef: 'abc123~1', newRef: 'abc123' },
    { request: { kind: 'range', from: 'main', to: 'feature' }, oldRef: 'main', newRef: 'feature' },
    { request: { kind: 'stash', ref: 'stash@{0}' }, oldRef: 'stash@{0}~1', newRef: 'stash@{0}' },
  ])('reads the old path in a $request.kind diff', async ({ request, oldRef, newRef }) => {
    const showFile = vi.fn().mockResolvedValue('Git text');
    const read = vi.fn().mockResolvedValue('Vault text');
    const app = { vault: { read, get: vi.fn().mockReturnValue({}) } };
    const store = { native: { showFile }, vaultId: 'vault', toVaultPath: (path: string) => path };
    const sides = diagramSides(app, store, request, { oldPath, newPath });

    await expect(sides.old()).resolves.toBe('Git text');
    await expect(sides.new()).resolves.toBe(newRef === null ? 'Vault text' : 'Git text');
    expect(showFile.mock.calls).toEqual(newRef === null ? [['vault', oldRef, oldPath]] : [
      ['vault', oldRef, oldPath], ['vault', newRef, newPath],
    ]);
    expect(read.mock.calls).toEqual(newRef === null ? [[newPath]] : []);
  });
});
