import type { GitErrorInfo } from '../../src/platform/gitNative';

export type GitErrorCode = GitErrorInfo['code'];

/** A failure the IPC layer serializes as JSON in `Error.message` (see `gitError` in the renderer). */
export class GitError extends Error {
  constructor(
    readonly code: GitErrorCode,
    readonly summary: string,
    readonly detail = '',
  ) {
    super(JSON.stringify({ code, message: summary, detail } satisfies GitErrorInfo));
  }

  get info(): GitErrorInfo {
    return { code: this.code, message: this.summary, detail: this.detail };
  }
}

export const invalid = (message: string): GitError => new GitError('INVALID', message);

/** Checked in order: the first pattern that matches git's output names the code. */
const RULES: [GitErrorCode, RegExp, string][] = [
  ['NO_REPO', /not a git repository/i, 'The vault is not in a Git repository.'],
  ['NO_IDENTITY', /Please tell me who you are|unable to auto-detect email|empty ident name|Author identity unknown/i, 'Set your Git name and email first (user.name and user.email).'],
  ['LOCKED', /index\.lock|Unable to create '.*\.lock'|cannot lock ref|another git process seems to be running/i, 'Another Git process is using the repository. Try again in a moment.'],
  ['AUTH', /Authentication failed|could not read (Username|Password)|terminal prompts disabled|Permission denied \(publickey|Host key verification failed|HTTP Basic: Access denied|returned error: 40[13]|Invalid username or password/i, 'Authentication with the remote failed.'],
  ['NO_UPSTREAM', /has no upstream branch|no tracking information|no upstream configured/i, 'The branch has no upstream branch.'],
  ['NON_FAST_FORWARD', /non-fast-forward|\(fetch first\)|stale info|Updates were rejected|\[rejected\]|Not possible to fast-forward/i, 'The remote has changes you do not have. Pull first.'],
  ['DIRTY_TREE', /would be overwritten by|Please commit your changes or stash them|cannot (pull|rebase) with rebase: You have unstaged changes|You have unstaged changes|Your local changes|untracked working tree files would be/i, 'Local changes are in the way. Commit or stash them first.'],
  ['CONFLICT', /^CONFLICT|Automatic merge failed|could not apply|fix conflicts|after resolving the conflicts|You have unmerged paths|needs merge|is unmerged|unmerged files|Committing is not possible because you have unmerged files/im, 'The operation stopped on conflicts. Resolve them, then continue or abort.'],
  ['NOTHING_TO_COMMIT', /nothing to commit|nothing added to commit|no changes added to commit|No local changes to save/i, 'There is nothing to commit.'],
];

/** Maps a failed git run to an error code from its output. */
export function classify(stderr: string, stdout: string, fallback = 'Git failed.'): GitError {
  const text = `${stderr}\n${stdout}`;
  const detail = (stderr.trim() || stdout.trim()).slice(0, 4000);
  for (const [code, re, message] of RULES) if (re.test(text)) return new GitError(code, message, detail);
  const first = detail.split('\n').find((l) => /^(fatal|error):/.test(l));
  return new GitError('FAILED', first ? first.replace(/^(fatal|error):\s*/, '') : fallback, detail);
}
