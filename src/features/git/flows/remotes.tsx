import type { GitRemote } from '@/platform/gitNative';
import { copyText, read, type Ctx } from './ctx';
import { pick, promptValid, type PickItem } from './pick';
import { pickAction } from './actions';
import { validateRemoteName, validateRemoteUrl } from './validate';

const ADD = Symbol('add');

const remoteItem = (r: GitRemote): PickItem<GitRemote> => ({ value: r, title: r.name, note: r.fetchUrl, icon: 'git-fork' });

async function pickRemote(ctx: Ctx, placeholder: string): Promise<GitRemote> {
  const remotes = (await read(ctx, (g, id) => g.remotes(id))) ?? [];
  return pick(ctx.app, { placeholder, items: remotes.map(remoteItem), emptyText: 'This repository has no remotes' });
}

export async function addRemote(ctx: Ctx): Promise<void> {
  const name = await promptValid(ctx.app, { title: 'Remote name', placeholder: 'origin', confirmLabel: 'Next', validate: validateRemoteName });
  if (!name) return;
  const url = await promptValid(ctx.app, { title: `URL of ${name}`, placeholder: 'https://example.com/me/repo.git', confirmLabel: 'Add remote', validate: validateRemoteUrl });
  if (!url) return;
  await ctx.store.run(`Adding ${name}...`, (g, id) => g.addRemote(id, name, url));
}

export async function removeRemote(ctx: Ctx, remote?: GitRemote): Promise<void> {
  const r = remote ?? (await pickRemote(ctx, 'Select a remote to remove'));
  const sure = await ctx.app.ui.confirm({ title: `Remove remote ${r.name}?`, message: `Its remote-tracking branches are removed too. ${r.fetchUrl}`, confirmLabel: 'Remove remote', danger: true });
  if (!sure) return;
  await ctx.store.run(`Removing ${r.name}...`, (g, id) => g.removeRemote(id, r.name));
}

export async function setRemoteUrl(ctx: Ctx, remote: GitRemote): Promise<void> {
  const url = await promptValid(ctx.app, { title: `URL of ${remote.name}`, value: remote.fetchUrl, confirmLabel: 'Set URL', validate: validateRemoteUrl });
  if (!url || url === remote.fetchUrl) return;
  await ctx.store.run(`Updating ${remote.name}...`, (g, id) => g.setRemoteUrl(id, remote.name, url));
}

/** The remote list, with "Add remote..." and a follow-up menu for the chosen remote. */
export async function remoteList(ctx: Ctx): Promise<void> {
  const remotes = (await read(ctx, (g, id) => g.remotes(id))) ?? [];
  const items: PickItem<GitRemote | typeof ADD>[] = [...remotes.map(remoteItem), { value: ADD, title: 'Add remote...', icon: 'plus', pinned: true }];
  const choice = await pick(ctx.app, { placeholder: 'Remotes', items });
  if (choice === ADD) return addRemote(ctx);
  const remote = choice as GitRemote;
  const action = await pickAction(ctx.app, `${remote.name}  ${remote.fetchUrl}`, [
    { value: 'url', title: 'Change URL...', icon: 'pencil' },
    { value: 'copy', title: 'Copy URL', icon: 'copy' },
    { value: 'remove', title: 'Remove remote...', icon: 'trash-2' },
  ]);
  if (action === 'url') await setRemoteUrl(ctx, remote);
  else if (action === 'copy') await copyText(ctx.app, remote.fetchUrl, 'Copied the URL');
  else await removeRemote(ctx, remote);
}
