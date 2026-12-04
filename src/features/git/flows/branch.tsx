import type { GitBranch } from '@/platform/gitNative';
import { isUnmerged, read, runWithForce, type Ctx } from './ctx';
import { pick, promptValid, type PickItem } from './pick';
import { branchItems, pickCommit, pickRef, tagItems } from './refs';
import { validateCommitish, validateRefName } from './validate';

const CREATE = Symbol('create');
const CREATE_FROM = Symbol('create-from');
const DETACHED = Symbol('detached');

const current = (b: GitBranch[] | undefined) => b?.find((x) => x.current && !x.remote)?.name ?? null;

/** "Git: checkout to...", as in VS Code: create entries first, then local branches, remote branches and tags. */
export async function checkoutPicker(ctx: Ctx): Promise<void> {
  const [branches, tags] = await Promise.all([read(ctx, (g, id) => g.branches(id)), read(ctx, (g, id) => g.tags(id))]);
  const items: PickItem<string | symbol>[] = [
    { value: CREATE, title: 'Create new branch...', icon: 'plus', pinned: true },
    { value: CREATE_FROM, title: 'Create new branch from...', icon: 'plus', pinned: true },
    { value: DETACHED, title: 'Checkout detached...', icon: 'git-fork', pinned: true },
    ...branchItems(branches ?? [], { remote: false }),
    ...branchItems(branches ?? [], { local: false }),
    ...tagItems(tags ?? []),
  ];
  const choice = await pick(ctx.app, { placeholder: 'Select a branch or tag to check out', items });
  if (choice === CREATE) return createBranch(ctx);
  if (choice === CREATE_FROM) return createBranchFrom(ctx);
  if (choice === DETACHED) return checkoutDetached(ctx);
  await checkoutRef(ctx, choice as string);
}

export async function checkoutRef(ctx: Ctx, ref: string): Promise<void> {
  const status = ctx.store.status();
  if (status?.branch === ref) {
    ctx.app.ui.notice(`Already on ${ref}`);
    return;
  }
  await ctx.store.run(`Checking out ${ref}...`, (g, id) => g.checkout(id, ref));
}

export async function checkoutDetached(ctx: Ctx): Promise<void> {
  const ref = await pickRef(ctx, 'Select a ref to check out in detached mode');
  await checkoutRef(ctx, ref);
}

/** Creates a branch at `from` (default HEAD) and checks it out. */
export async function createBranch(ctx: Ctx, from?: string): Promise<void> {
  const name = await promptValid(ctx.app, {
    title: from ? `New branch from ${from.length === 40 ? from.slice(0, 7) : from}` : 'New branch',
    placeholder: 'Branch name',
    confirmLabel: 'Create branch',
    validate: validateRefName,
  });
  if (!name) return;
  await ctx.store.run(`Creating ${name}...`, (g, id) => g.createBranch(id, name, { from, checkout: true }));
}

export async function createBranchFrom(ctx: Ctx): Promise<void> {
  const ref = await pickRef(ctx, 'Select a ref to create the branch from');
  await createBranch(ctx, ref);
}

export async function renameBranch(ctx: Ctx): Promise<void> {
  const branches = await read(ctx, (g, id) => g.branches(id));
  const from = await pick(ctx.app, { placeholder: 'Select a branch to rename', items: branchItems(branches ?? [], { remote: false }) });
  const to = await promptValid(ctx.app, { title: `Rename ${from}`, value: from, confirmLabel: 'Rename', validate: (v) => (v === from ? 'Enter a new name' : validateRefName(v)) });
  if (!to) return;
  await ctx.store.run(`Renaming ${from}...`, (g, id) => g.renameBranch(id, from, to));
}

export async function deleteBranch(ctx: Ctx): Promise<void> {
  const branches = await read(ctx, (g, id) => g.branches(id));
  const now = current(branches);
  const name = await pick(ctx.app, { placeholder: 'Select a branch to delete', items: branchItems(branches ?? [], { remote: false, exclude: now ? [now] : [] }), emptyText: 'No other local branches' });
  const sure = await ctx.app.ui.confirm({ title: `Delete branch ${name}?`, message: 'The branch is removed. Its commits stay reachable through other refs and the reflog.', confirmLabel: 'Delete branch', danger: true });
  if (!sure) return;
  await runWithForce(
    ctx,
    `Deleting ${name}...`,
    (g, id, force) => g.deleteBranch(id, name, force ? { force: true } : undefined),
    isUnmerged,
    () => ctx.app.ui.confirm({ title: `${name} is not fully merged`, message: 'Deleting it discards commits that no other branch has.', confirmLabel: 'Force delete', danger: true }),
  );
}

export async function mergeBranch(ctx: Ctx): Promise<void> {
  const branches = await read(ctx, (g, id) => g.branches(id));
  const now = current(branches);
  const ref = await pick(ctx.app, { placeholder: now ? `Select a branch to merge into ${now}` : 'Select a branch to merge', items: branchItems(branches ?? [], { exclude: now ? [now] : [] }) });
  await ctx.store.run(`Merging ${ref}...`, (g, id) => g.merge(id, ref));
}

export async function rebaseBranch(ctx: Ctx): Promise<void> {
  const branches = await read(ctx, (g, id) => g.branches(id));
  const now = current(branches);
  const onto = await pick(ctx.app, { placeholder: now ? `Rebase ${now} onto...` : 'Rebase onto...', items: branchItems(branches ?? [], { exclude: now ? [now] : [] }) });
  await ctx.store.run(`Rebasing onto ${onto}...`, (g, id) => g.rebase(id, onto));
}

/** Pushes the current branch and sets its upstream, asking for the remote when there are several. */
export async function publishBranch(ctx: Ctx): Promise<void> {
  const status = ctx.store.status();
  if (!status?.branch) {
    ctx.app.ui.notice('Check out a branch before publishing it', { kind: 'error' });
    return;
  }
  const remotes = await read(ctx, (g, id) => g.remotes(id));
  if (!remotes?.length) {
    ctx.app.ui.notice('Add a remote first with "Git: Add remote"', { kind: 'error' });
    return;
  }
  const remote =
    remotes.length === 1
      ? remotes[0].name
      : await pick(ctx.app, { placeholder: `Publish ${status.branch} to...`, items: remotes.map((r) => ({ value: r.name, title: r.name, note: r.pushUrl || r.fetchUrl, icon: 'git-fork' })) });
  const branch = status.branch;
  await ctx.store.run(`Publishing ${branch}...`, (g, id) => g.push(id, { remote, branch, setUpstream: true }));
}

export async function checkoutCommit(ctx: Ctx, hash: string): Promise<void> {
  const problem = validateCommitish(hash);
  if (problem) {
    ctx.app.ui.notice(problem, { kind: 'error' });
    return;
  }
  await ctx.store.run(`Checking out ${hash.slice(0, 7)}...`, (g, id) => g.checkout(id, hash));
}

export { pickCommit };
