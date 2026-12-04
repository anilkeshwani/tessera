import { diffTitle } from '../diff/labels';
import type { GitStash } from '@/platform/gitNative';
import { absoluteDate, relativeDate, stashRef } from '../history/format';
import { read, type Ctx } from './ctx';
import { pick, promptValid, type PickItem } from './pick';
import { pickAction } from './actions';

export const stashItem = (s: GitStash): PickItem<GitStash> => ({
  value: s,
  title: s.message || `stash@{${s.index}}`,
  note: [s.branch ? `on ${s.branch}` : null, relativeDate(s.date)].filter(Boolean).join(', '),
  aside: stashRef(s.index),
  icon: 'archive',
});

async function pickStash(ctx: Ctx, placeholder: string): Promise<GitStash> {
  const stashes = (await read(ctx, (g, id) => g.stashes(id))) ?? [];
  return pick(ctx.app, { placeholder, items: stashes.map(stashItem), emptyText: 'There are no stashes' });
}

export async function stashChanges(ctx: Ctx, includeUntracked: boolean): Promise<void> {
  const files = ctx.store.status()?.files ?? [];
  if (!files.length) {
    ctx.app.ui.notice('There are no changes to stash');
    return;
  }
  const message = await promptValid(ctx.app, {
    title: includeUntracked ? 'Stash changes, untracked files included' : 'Stash changes',
    placeholder: 'Message (optional)',
    confirmLabel: 'Stash',
    allowEmpty: true,
    validate: () => null,
  });
  if (message === null) return;
  await ctx.store.run('Stashing...', (g, id) => g.stashPush(id, { message: message || undefined, includeUntracked }));
}

export async function applyStash(ctx: Ctx, stash?: GitStash): Promise<void> {
  const s = stash ?? (await pickStash(ctx, 'Select a stash to apply'));
  await ctx.store.run('Applying stash...', (g, id) => g.stashApply(id, s.index));
}

export async function popStash(ctx: Ctx, stash?: GitStash): Promise<void> {
  const s = stash ?? (await pickStash(ctx, 'Select a stash to pop'));
  await ctx.store.run('Popping stash...', (g, id) => g.stashPop(id, s.index));
}

export async function popLatestStash(ctx: Ctx): Promise<void> {
  if (!(ctx.store.status()?.stashCount ?? 0)) {
    ctx.app.ui.notice('There are no stashes');
    return;
  }
  await ctx.store.run('Popping stash...', (g, id) => g.stashPop(id, 0));
}

export async function dropStash(ctx: Ctx, stash?: GitStash): Promise<void> {
  const s = stash ?? (await pickStash(ctx, 'Select a stash to drop'));
  const sure = await ctx.app.ui.confirm({
    title: `Drop ${stashRef(s.index)}?`,
    message: `${s.message || 'This stash'} (${absoluteDate(s.date)}) is deleted and its changes cannot be restored from the stash list.`,
    confirmLabel: 'Drop stash',
    danger: true,
  });
  if (!sure) return;
  await ctx.store.run('Dropping stash...', (g, id) => g.stashDrop(id, s.index));
}

export function viewStash(ctx: Ctx, s: GitStash): void {
  ctx.deps.openDiff(ctx.app, { request: { kind: 'stash', ref: stashRef(s.index) }, title: diffTitle.stash(stashRef(s.index), s.message) });
}

export async function stashList(ctx: Ctx): Promise<void> {
  const s = await pickStash(ctx, 'Stashes');
  const action = await pickAction(ctx.app, s.message || stashRef(s.index), [
    { value: 'view', title: 'View changes', icon: 'file-search' },
    { value: 'apply', title: 'Apply', icon: 'download' },
    { value: 'pop', title: 'Pop (apply and drop)', icon: 'upload' },
    { value: 'drop', title: 'Drop...', icon: 'trash-2' },
  ]);
  if (action === 'view') viewStash(ctx, s);
  else if (action === 'apply') await applyStash(ctx, s);
  else if (action === 'pop') await popStash(ctx, s);
  else await dropStash(ctx, s);
}
