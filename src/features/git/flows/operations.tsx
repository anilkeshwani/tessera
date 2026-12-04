import type { Ctx } from './ctx';
import { pickCommit } from './refs';

export async function cherryPick(ctx: Ctx, hash?: string): Promise<void> {
  const target = hash ?? (await pickCommit(ctx, 'Select a commit to cherry-pick'));
  await ctx.store.run(`Cherry-picking ${target.slice(0, 7)}...`, (g, id) => g.cherryPick(id, [target]));
}

export async function revertCommit(ctx: Ctx, hash?: string): Promise<void> {
  const target = hash ?? (await pickCommit(ctx, 'Select a commit to revert'));
  await ctx.store.run(`Reverting ${target.slice(0, 7)}...`, (g, id) => g.revert(id, target));
}

export function activeOperation(ctx: Ctx) {
  return ctx.store.status()?.operation ?? null;
}

export async function continueOperation(ctx: Ctx): Promise<void> {
  const op = activeOperation(ctx);
  if (!op) {
    ctx.app.ui.notice('No merge, rebase, cherry-pick or revert is in progress');
    return;
  }
  await ctx.store.run(`Continuing the ${op}...`, (g, id) => g.continueOperation(id));
}

export async function abortOperation(ctx: Ctx): Promise<void> {
  const op = activeOperation(ctx);
  if (!op) {
    ctx.app.ui.notice('No merge, rebase, cherry-pick or revert is in progress');
    return;
  }
  const sure = await ctx.app.ui.confirm({ title: `Abort the ${op}?`, message: 'Changes made while resolving it are discarded and the branch returns to where it was.', confirmLabel: `Abort ${op}`, danger: true });
  if (!sure) return;
  await ctx.store.run(`Aborting the ${op}...`, (g, id) => g.abortOperation(id));
}
