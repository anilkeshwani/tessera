import type { GitApi, GitFsClient, TreeEntry } from './types';

export interface BlobRef {
  oid: string;
  mode: string;
}

/** One path that differs between two trees. */
export interface TreeChange {
  path: string;
  before: BlobRef | null;
  after: BlobRef | null;
}

export type GitCtx = { git: GitApi; fs: GitFsClient; dir: string; cache: object };

const TREE_MODE = '040000';

async function entries(ctx: GitCtx, oid: string | null): Promise<TreeEntry[]> {
  if (!oid) return [];
  const { tree } = await ctx.git.readTree({ fs: ctx.fs, dir: ctx.dir, cache: ctx.cache, oid });
  return tree;
}

const join = (prefix: string, name: string) => (prefix ? `${prefix}/${name}` : name);
const isTree = (e: TreeEntry | undefined) => e?.type === 'tree';

/** Every non-tree entry under a tree, keyed by path. */
async function flatten(ctx: GitCtx, oid: string, prefix: string, out: Map<string, BlobRef>): Promise<void> {
  for (const e of await entries(ctx, oid)) {
    const p = join(prefix, e.path);
    if (isTree(e)) await flatten(ctx, e.oid, p, out);
    else out.set(p, { oid: e.oid, mode: e.mode });
  }
}

/**
 * Paths that differ between two trees (by tree oid; null is the empty tree). Subtrees with equal
 * oids are skipped without being read, so the cost follows the size of the change.
 */
export async function diffTrees(ctx: GitCtx, a: string | null, b: string | null, limit = Infinity): Promise<TreeChange[]> {
  const out: TreeChange[] = [];
  const walk = async (ta: string | null, tb: string | null, prefix: string): Promise<void> => {
    if (ta === tb) return;
    const ea = new Map((await entries(ctx, ta)).map((e) => [e.path, e]));
    const eb = new Map((await entries(ctx, tb)).map((e) => [e.path, e]));
    const names = new Set([...ea.keys(), ...eb.keys()]);
    for (const name of [...names].sort()) {
      const x = ea.get(name);
      const y = eb.get(name);
      const p = join(prefix, name);
      if (x && y && x.oid === y.oid && x.mode === y.mode) continue;
      if (isTree(x) && isTree(y)) {
        await walk(x!.oid, y!.oid, p);
        continue;
      }
      if (isTree(x)) await walk(x!.oid, null, p);
      if (isTree(y)) await walk(null, y!.oid, p);
      const bx = x && !isTree(x) ? { oid: x.oid, mode: x.mode } : null;
      const by = y && !isTree(y) ? { oid: y.oid, mode: y.mode } : null;
      if (bx || by) out.push({ path: p, before: bx, after: by });
      if (out.length > limit) throw new RangeError(`more than ${limit} changed files`);
    }
  };
  await walk(a, b, '');
  return out;
}

/** All file paths in a tree. Used for conflict-name checks and validation of a fresh clone. */
export async function listTree(ctx: GitCtx, oid: string | null): Promise<Map<string, BlobRef>> {
  const out = new Map<string, BlobRef>();
  if (oid) await flatten(ctx, oid, '', out);
  return out;
}

/** Git orders tree entries by name, comparing a subtree as if its name ended with "/". */
function gitOrder(a: TreeEntry, b: TreeEntry): number {
  const ka = a.type === 'tree' ? a.path + '/' : a.path;
  const kb = b.type === 'tree' ? b.path + '/' : b.path;
  return ka < kb ? -1 : ka > kb ? 1 : 0;
}

/**
 * Writes a new tree: `root` with `changes` applied (null deletes). Only trees on changed paths are
 * read and rewritten. Returns the new root oid; an empty result is the empty tree.
 */
export async function updateTree(ctx: GitCtx, root: string | null, changes: Map<string, BlobRef | null>): Promise<string> {
  const rec = async (oid: string | null, ch: Map<string, BlobRef | null>): Promise<string | null> => {
    const map = new Map((await entries(ctx, oid)).map((e) => [e.path, e]));
    const nested = new Map<string, Map<string, BlobRef | null>>();
    for (const [p, v] of ch) {
      const i = p.indexOf('/');
      if (i < 0) {
        if (v) map.set(p, { path: p, oid: v.oid, mode: v.mode, type: v.mode === '160000' ? 'commit' : 'blob' });
        else map.delete(p);
      } else {
        const head = p.slice(0, i);
        let sub = nested.get(head);
        if (!sub) nested.set(head, (sub = new Map()));
        sub.set(p.slice(i + 1), v);
      }
    }
    for (const [name, sub] of nested) {
      const existing = map.get(name);
      const next = await rec(existing?.type === 'tree' ? existing.oid : null, sub);
      if (next) map.set(name, { path: name, oid: next, mode: TREE_MODE, type: 'tree' });
      else if (existing?.type === 'tree') map.delete(name);
    }
    if (map.size === 0) return null;
    const tree = [...map.values()].sort(gitOrder);
    return ctx.git.writeTree({ fs: ctx.fs, dir: ctx.dir, tree });
  };
  const result = await rec(root, changes);
  return result ?? ctx.git.writeTree({ fs: ctx.fs, dir: ctx.dir, tree: [] });
}
