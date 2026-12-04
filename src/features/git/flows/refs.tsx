import type { GitBranch, GitCommit, GitTag } from '@/platform/gitNative';
import { relativeDate, shortHash } from '../history/format';
import { pick, promptValid, type PickItem } from './pick';
import { read, type Ctx } from './ctx';
import { validateCommitish } from './validate';

export interface RefChoices {
  local?: boolean;
  remote?: boolean;
  tags?: boolean;
  /** Names to leave out. */
  exclude?: string[];
}

export function branchItems(branches: GitBranch[], opts: { local?: boolean; remote?: boolean; exclude?: string[] } = {}): PickItem<string>[] {
  const out: PickItem<string>[] = [];
  for (const b of branches) {
    if (b.remote ? opts.remote === false : opts.local === false) continue;
    if (b.name.endsWith('/HEAD') || opts.exclude?.includes(b.name)) continue;
    out.push({ value: b.name, title: b.name, note: b.subject, aside: b.current ? 'current' : shortHash(b.hash), icon: b.remote ? 'git-fork' : 'git-branch' });
  }
  return out;
}

export function tagItems(tags: GitTag[]): PickItem<string>[] {
  return tags.map((t) => ({ value: t.name, title: t.name, note: t.subject, aside: shortHash(t.hash), icon: 'tag' }));
}

/** Local branches, remote branches and tags in one list, locals first. */
export async function pickRef(ctx: Ctx, placeholder: string, choices: RefChoices = { local: true, remote: true, tags: true }): Promise<string> {
  const [branches, tags] = await Promise.all([
    choices.local || choices.remote ? read(ctx, (g, id) => g.branches(id)) : Promise.resolve([] as GitBranch[]),
    choices.tags ? read(ctx, (g, id) => g.tags(id)) : Promise.resolve([] as GitTag[]),
  ]);
  const items = [
    ...branchItems(branches ?? [], { local: choices.local, remote: choices.remote, exclude: choices.exclude }),
    ...tagItems(tags ?? []),
  ];
  return pick(ctx.app, { placeholder, items, emptyText: 'No refs in this repository' });
}

const ENTER_HASH = Symbol('enter-hash');
const never = <T,>() => new Promise<T>(() => {});

/** Pick a commit: choose a branch or tag (or "Enter a commit hash..."), then one of its recent commits. */
export async function pickCommit(ctx: Ctx, placeholder: string): Promise<string> {
  const [branches, tags] = await Promise.all([read(ctx, (g, id) => g.branches(id)), read(ctx, (g, id) => g.tags(id))]);
  const items: PickItem<string | typeof ENTER_HASH>[] = [
    { value: ENTER_HASH, title: 'Enter a commit hash...', icon: 'pencil', pinned: true },
    ...branchItems(branches ?? []),
    ...tagItems(tags ?? []),
  ];
  const source = await pick(ctx.app, { placeholder: 'Pick a branch or tag to choose a commit from', items });
  if (source === ENTER_HASH) {
    const hash = await promptValid(ctx.app, { title: 'Commit hash', placeholder: 'Hash or ref', validate: validateCommitish });
    return hash ? hash : never();
  }
  return pick(ctx.app, {
    placeholder,
    noFilter: true,
    emptyText: 'No commits match',
    items: async (q) => {
      const log = (await read(ctx, (g, id) => g.log(id, { ref: source as string, limit: 100, search: q.trim() || undefined }))) ?? [];
      return log.map(commitItem);
    },
  });
}

export function commitItem(c: GitCommit): PickItem<string> {
  return { value: c.hash, title: c.subject || '(no message)', note: `${c.authorName}, ${relativeDate(c.authorDate)}`, aside: shortHash(c.hash), icon: 'git-branch' };
}
