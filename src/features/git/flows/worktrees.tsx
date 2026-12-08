import type { GitWorktree } from '@/platform/gitNative';
import { shortHash } from '../history/format';
import { copyText, needsForceRemove, read, runWithForce, type Ctx } from './ctx';
import { pick, promptValid, type PickItem } from './pick';
import { pickAction } from './actions';
import { branchItems, pickRef } from './refs';
import { validateRefName } from './validate';

const ADD = Symbol('add');

const label = (w: GitWorktree) => w.branch ?? (w.detached && w.head ? `detached at ${shortHash(w.head)}` : w.bare ? 'bare' : 'unknown');

export function worktreeItem(w: GitWorktree): PickItem<GitWorktree> {
  const flags = [w.current ? 'this vault' : null, w.locked ? 'locked' : null, w.prunable ? 'missing on disk' : null].filter(Boolean).join(', ');
  return { value: w, title: label(w), note: flags ? `${w.path}  (${flags})` : w.path, icon: 'folder-tree' };
}

/** The vault registered for a worktree's folder, when there is one: the only case where "open as vault" is a single call. */
async function vaultFor(ctx: Ctx, w: GitWorktree): Promise<string | null> {
  if (ctx.app.fs.kind === 'remote') return null;
  const vaults = window.tesseraNative?.vaults;
  if (!vaults) return null;
  try {
    return (await vaults.list()).find((v) => v.path === w.path)?.id ?? null;
  } catch {
    return null;
  }
}

export async function worktreeList(ctx: Ctx): Promise<void> {
  const list = (await read(ctx, (g, id) => g.worktrees(id))) ?? [];
  const remote = ctx.app.fs.kind === 'remote';
  const items: PickItem<GitWorktree | typeof ADD>[] = list.map(worktreeItem);
  if (!remote) items.push({ value: ADD, title: 'Add worktree...', icon: 'plus', pinned: true });
  const choice = await pick(ctx.app, { placeholder: 'Worktrees', items });
  if (choice === ADD) return addWorktree(ctx);
  const w = choice as GitWorktree;
  const vaultId = w.current ? null : await vaultFor(ctx, w);
  const action = await pickAction(ctx.app, `${label(w)}  ${w.path}`, [
    ...(vaultId ? [{ value: 'open' as const, title: 'Open as vault in new window', icon: 'external-link' }] : []),
    { value: 'copy' as const, title: 'Copy path', icon: 'copy' },
    ...(w.current || w.bare || remote ? [] : [{ value: 'remove' as const, title: 'Remove worktree...', icon: 'trash-2' }]),
  ]);
  if (action === 'open' && vaultId) await window.tesseraNative!.vaults.openInNewWindow(vaultId);
  else if (action === 'copy') await copyText(ctx.app, w.path, 'Copied the path');
  else if (action === 'remove') await removeWorktree(ctx, w);
}

const NEW_BRANCH = Symbol('new-branch');

/** Adds a worktree for an existing branch, or for a new branch. The main process shows the folder dialog. */
export async function addWorktree(ctx: Ctx): Promise<void> {
  const [branches, existing] = await Promise.all([read(ctx, (g, id) => g.branches(id)), read(ctx, (g, id) => g.worktrees(id))]);
  const used = (existing ?? []).map((w) => w.branch).filter((b): b is string => !!b);
  const items: PickItem<string | symbol>[] = [
    { value: NEW_BRANCH, title: 'New branch...', icon: 'plus', pinned: true },
    ...branchItems(branches ?? [], { exclude: used }),
  ];
  const choice = await pick(ctx.app, { placeholder: 'Select a branch for the new worktree', items });
  let opts: { ref?: string; newBranch?: string };
  if (choice === NEW_BRANCH) {
    const name = await promptValid(ctx.app, { title: 'New branch for the worktree', placeholder: 'Branch name', confirmLabel: 'Choose folder', validate: validateRefName });
    if (!name) return;
    const from = await pickRef(ctx, 'Select a ref to start the branch from');
    opts = { newBranch: name, ref: from };
  } else opts = { ref: choice as string };
  const made = await ctx.store.run('Adding worktree...', (g, id) => g.worktreeAdd(id, opts));
  if (made) ctx.app.ui.notice(`Added a worktree at ${made.path}`);
}

export async function removeWorktree(ctx: Ctx, worktree?: GitWorktree): Promise<void> {
  let w = worktree;
  if (!w) {
    const list = ((await read(ctx, (g, id) => g.worktrees(id))) ?? []).filter((x) => !x.current && !x.bare);
    w = await pick(ctx.app, { placeholder: 'Select a worktree to remove', items: list.map(worktreeItem), emptyText: 'There are no other worktrees' });
  }
  const target = w;
  const sure = await ctx.app.ui.confirm({ title: `Remove worktree ${label(target)}?`, message: `The folder ${target.path} is deleted. The branch stays.`, confirmLabel: 'Remove worktree', danger: true });
  if (!sure) return;
  await runWithForce(
    ctx,
    'Removing worktree...',
    (g, id, force) => g.worktreeRemove(id, target.path, force ? { force: true } : undefined),
    needsForceRemove,
    () => ctx.app.ui.confirm({ title: 'The worktree has changes or is locked', message: `Removing ${target.path} anyway discards uncommitted work in it.`, confirmLabel: 'Force remove', danger: true }),
  );
}

export async function pruneWorktrees(ctx: Ctx): Promise<void> {
  await ctx.store.run('Pruning worktrees...', (g, id) => g.worktreePrune(id));
}

export async function repairWorktrees(ctx: Ctx): Promise<void> {
  await ctx.store.run('Repairing worktrees...', (g, id) => g.worktreeRepair(id));
}
