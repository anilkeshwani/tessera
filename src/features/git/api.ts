import type { Accessor } from 'solid-js';
import type { App } from '@/core/app';
import type { GitDiffRequest, GitErrorInfo, GitRepoInfo, GitStatus, NativeGit } from '@/platform/gitNative';

/**
 * The renderer-side surface the Git feature's modules share. `store.ts` implements `gitStore`,
 * `diff/open.ts` implements `openDiff` and `history/open.ts` implements `openHistory`.
 */
export interface GitStore {
  /** The native API bound to this vault's id is `native`; null in the browser build. */
  readonly native: NativeGit | null;
  readonly vaultId: string;
  repo: Accessor<GitRepoInfo | null>;
  /** Null until the first read and when the vault is not in a repository. */
  status: Accessor<GitStatus | null>;
  /** The label of the operation in flight ("Pushing..."), or null. */
  busy: Accessor<string | null>;
  /** Re-reads status. Calls made while one is in flight collapse into one more read. */
  refresh(): Promise<void>;
  /**
   * Runs one operation: flushes pending note saves, sets `busy`, awaits `fn`, refreshes status, and on
   * failure shows a notice built from the error and resolves to undefined.
   */
  run<T>(label: string, fn: (git: NativeGit, vaultId: string) => Promise<T>): Promise<T | undefined>;
  /** Vault-relative path for a repository-relative one, or null when the file is outside the vault. */
  toVaultPath(repoPath: string): string | null;
  toRepoPath(vaultPath: string): string;
}

export interface OpenDiffSpec {
  request: GitDiffRequest;
  /** Repository path on the old side of a single renamed or copied file. */
  oldPath?: string;
  /** Tab title, such as "Changes: Note" or "a1b2c3d: Fix typo". `diffTitle` in `diff/labels.ts` builds them. */
  title: string;
  /** Lets the view offer stage, unstage and discard per hunk and per line. Only for 'worktree' and 'staged'. */
  actions?: boolean;
  /** Shows the text diff even for a file that has a visual diff (diagrams). */
  text?: boolean;
}

export type GitStoreFactory = (app: App) => GitStore;
export type OpenDiff = (app: App, spec: OpenDiffSpec) => void;
export type OpenHistory = (app: App, opts?: { path?: string }) => void;

/** Parses the JSON that a rejected native call carries in `Error.message`. */
export function gitError(e: unknown): GitErrorInfo {
  const raw = e instanceof Error ? e.message : String(e);
  const at = raw.indexOf('{');
  if (at >= 0) {
    try {
      const v = JSON.parse(raw.slice(at)) as GitErrorInfo;
      if (v && typeof v.code === 'string') return v;
    } catch {
      // Fall through to the generic shape.
    }
  }
  return { code: 'FAILED', message: raw, detail: '' };
}
