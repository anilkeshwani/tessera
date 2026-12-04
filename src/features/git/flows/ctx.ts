import type { App } from '@/core/app';
import { gitError, type GitStore, type OpenDiff, type OpenHistory } from '../api';
import type { GitErrorInfo, NativeGit } from '@/platform/gitNative';

export interface FlowDeps {
  openDiff: OpenDiff;
  openHistory: OpenHistory;
}

export interface Ctx {
  app: App;
  store: GitStore;
  deps: FlowDeps;
}

/** A read-only native call with its error shown as a notice. Mutations go through `store.run`. */
export async function read<T>(ctx: Ctx, fn: (git: NativeGit, id: string) => Promise<T>): Promise<T | undefined> {
  const git = ctx.store.native;
  if (!git) return undefined;
  try {
    return await fn(git, ctx.store.vaultId);
  } catch (e) {
    ctx.app.ui.notice(gitError(e).message, { kind: 'error' });
    return undefined;
  }
}

export async function copyText(app: App, text: string, what: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    app.ui.notice(what);
  } catch {
    app.ui.notice('Clipboard access was blocked', { kind: 'error' });
  }
}

/**
 * Runs a call that may need `force`. When the plain call fails in a way `needsForce` recognizes, asks
 * the user and runs it again with force. Other failures become the store's notice.
 */
export async function runWithForce(
  ctx: Ctx,
  label: string,
  fn: (git: NativeGit, id: string, force: boolean) => Promise<void>,
  needsForce: (info: GitErrorInfo) => boolean,
  askForce: (info: GitErrorInfo) => Promise<boolean>,
): Promise<boolean> {
  let wanted: GitErrorInfo | null = null;
  let ok = true;
  const first = await ctx.store.run(label, async (git, id) => {
    try {
      await fn(git, id, false);
    } catch (e) {
      const info = gitError(e);
      if (!needsForce(info)) throw e;
      wanted = info;
    }
    return true;
  });
  if (first === undefined) return false;
  if (!wanted) return true;
  if (!(await askForce(wanted))) return false;
  ok = (await ctx.store.run(label, (git, id) => fn(git, id, true).then(() => true))) === true;
  return ok;
}

export const isUnmerged = (i: GitErrorInfo) => /not fully merged/i.test(`${i.message} ${i.detail}`);
export const needsForceRemove = (i: GitErrorInfo) => /modified or untracked|contains modified|use --force|locked/i.test(`${i.message} ${i.detail}`);
