import type {
  GitBranch, GitCommit, GitLogRequest, GitRemote, GitStash, GitStatus, GitTag, GitWorktree, NativeGit,
} from '@/platform/gitNative';
import type { GitStore } from '@/features/git/api';
import { createSignal } from 'solid-js';

export const hashOf = (i: number) => i.toString(16).padStart(40, '0');

export function makeCommits(n: number, opts: { refsAt?: Record<number, string[]> } = {}): GitCommit[] {
  return Array.from({ length: n }, (_, i) => ({
    hash: hashOf(n - i),
    parents: i === n - 1 ? [] : [hashOf(n - i - 1)],
    authorName: 'Ada Example',
    authorEmail: 'ada@example.test',
    authorDate: 1_700_000_000 + (n - i) * 3600,
    committerName: 'Ada Example',
    committerEmail: 'ada@example.test',
    committerDate: 1_700_000_000 + (n - i) * 3600,
    subject: `Commit number ${n - i}`,
    body: '',
    refs: opts.refsAt?.[i] ?? [],
  }));
}

export interface FakeGit {
  git: NativeGit;
  calls: { method: string; args: unknown[] }[];
  logRequests: GitLogRequest[];
  branches: GitBranch[];
  tags: GitTag[];
  stashes: GitStash[];
  commits: GitCommit[];
}

/** An in-memory NativeGit. Methods the tests do not care about resolve to empty values. */
export function fakeGit(opts: { commits?: GitCommit[]; branches?: GitBranch[]; tags?: GitTag[]; stashes?: GitStash[] } = {}): FakeGit {
  const calls: FakeGit['calls'] = [];
  const logRequests: GitLogRequest[] = [];
  const commits = opts.commits ?? makeCommits(5);
  const f: FakeGit = { git: undefined as unknown as NativeGit, calls, logRequests, branches: opts.branches ?? [], tags: opts.tags ?? [], stashes: opts.stashes ?? [], commits };
  const record = (method: string) => (...args: unknown[]) => {
    calls.push({ method, args: args.slice(1) });
    return Promise.resolve(undefined);
  };
  const base: Partial<NativeGit> = {
    log: async (_id: string, req: GitLogRequest) => {
      logRequests.push(req);
      const skip = req.skip ?? 0;
      return commits.slice(skip, skip + (req.limit ?? 200));
    },
    commitDetails: async (_id: string, ref: string) => ({ commit: commits.find((c) => c.hash === ref) ?? commits[0], files: [{ path: 'notes/a.md', status: 'M' as const }] }),
    branches: async () => f.branches,
    tags: async () => f.tags,
    stashes: async () => f.stashes,
    remotes: async () => [{ name: 'origin', fetchUrl: '/tmp/bare.git', pushUrl: '/tmp/bare.git' } as GitRemote],
    worktrees: async () => [] as GitWorktree[],
    showFile: async () => null,
    blame: async () => [],
    onChange: () => () => {},
  };
  f.git = new Proxy(base, {
    get(target, prop: string) {
      if (prop in target) return (target as never)[prop];
      return record(prop);
    },
  }) as unknown as NativeGit;
  return f;
}

export function fakeStatus(over: Partial<GitStatus> = {}): GitStatus {
  return { branch: 'main', head: hashOf(5), upstream: 'origin/main', ahead: 0, behind: 0, describe: 'v1.0-3-gabc1234', operation: null, stashCount: 0, files: [], ...over };
}

export function fakeStore(fake: FakeGit, statusOver: Partial<GitStatus> = {}): GitStore {
  const [status] = createSignal<GitStatus | null>(fakeStatus(statusOver));
  const [repo] = createSignal({ gitAvailable: true, gitVersion: '2.45.0', root: '/tmp/repo', prefix: '' });
  const [busy] = createSignal<string | null>(null);
  return {
    native: fake.git,
    vaultId: 'v1',
    repo,
    status,
    busy,
    refresh: async () => {},
    run: async (_label, fn) => fn(fake.git, 'v1'),
    toVaultPath: (p) => p,
    toRepoPath: (p) => p,
  };
}

export interface FakePick {
  opts: { items: (q: string) => unknown; onChoose: (item: never, ev: { mod: boolean; alt: boolean; shift: boolean }) => void; placeholder?: string };
}

/** An `app` that records pickers, prompts and notices. `answers` feeds prompt and confirm in order. */
export function fakeApp(answers: { prompt?: (string | null)[]; confirm?: boolean[] } = {}) {
  const pickers: FakePick['opts'][] = [];
  const notices: string[] = [];
  const prompts = [...(answers.prompt ?? [])];
  const confirms = [...(answers.confirm ?? [])];
  const asked: { kind: string; title: string }[] = [];
  const app = {
    ui: {
      suggest: (opts: FakePick['opts']) => {
        pickers.push(opts);
        return { close() {} };
      },
      notice: (m: string) => void notices.push(m),
      prompt: async (o: { title: string }) => (asked.push({ kind: 'prompt', title: o.title }), prompts.length ? prompts.shift()! : null),
      confirm: async (o: { title: string }) => (asked.push({ kind: 'confirm', title: o.title }), confirms.length ? confirms.shift()! : false),
      menu: () => {},
    },
    workspace: { activeFile: () => null },
  };
  return { app: app as never, pickers, notices, asked };
}

/** Waits for the next picker to open, then returns its rows. */
export async function nextPicker(h: ReturnType<typeof fakeApp>, count = 0) {
  for (let i = 0; i < 50 && h.pickers.length <= count; i++) await new Promise((r) => setTimeout(r, 0));
  const p = h.pickers[count];
  if (!p) throw new Error('no picker opened');
  const rows = (await p.items('')) as { title: string; value: unknown }[];
  return { picker: p, rows, choose: (title: string) => p.onChoose(rows.find((r) => r.title === title) as never, { mod: false, alt: false, shift: false }) };
}
