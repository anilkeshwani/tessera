import { withoutAppImage } from '../appImageEnv';
import { execFile, spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { classify, GitError } from './errors';

export const READ_TIMEOUT_MS = 15_000;
export const WRITE_TIMEOUT_MS = 60_000;
export const NETWORK_TIMEOUT_MS = 120_000;

/**
 * 'read' runs automatically on any vault, so it must not execute anything the repository's own config
 * names; 'write' and 'network' are user actions and keep hooks and credential helpers working.
 */
export type RunKind = 'read' | 'write' | 'network';

export interface RunOptions {
  cwd: string;
  args: string[];
  kind: RunKind;
  stdin?: string | Buffer;
  timeoutMs?: number;
  /** Exit codes that count as success; default [0]. */
  okCodes?: number[];
  /** Output cap in bytes. Past it the child is killed and stdout is cut at the last `diff --git` boundary. */
  maxBytes?: number;
  /** `-c` settings added before the subcommand. */
  config?: string[];
}

export interface RunResult {
  stdout: Buffer;
  stderr: string;
  code: number;
  truncated: boolean;
}

/** Inherited variables that would point git at another repository, index or config. */
const KEEP_GIT_ENV = new Set(['GIT_SSH', 'GIT_SSH_COMMAND', 'GIT_ASKPASS', 'GIT_CONFIG_GLOBAL', 'GIT_CONFIG_NOSYSTEM']);

/**
 * Settings that stop a repository's config from running programs during reads: fsmonitor hooks,
 * external diff drivers, signature checks and hooks. Writes keep the user's hooks because people
 * rely on pre-commit and commit-msg hooks, the same trust a terminal `git commit` gets. Clean and
 * smudge filters stay on everywhere, since turning them off would show every Git LFS file as modified.
 */
const READ_CONFIG = ['core.fsmonitor=false', 'diff.external=', 'core.hooksPath=/dev/null', 'log.showSignature=false', 'gpg.program=false', 'core.pager=cat'];
const COMMON_CONFIG = ['core.quotepath=false', 'protocol.ext.allow=never', 'color.ui=false', 'advice.detachedHead=false'];

function binOk(bin: string): Promise<string | null> {
  return new Promise((resolve) => {
    execFile(bin, ['--version'], { timeout: 5000, env: { PATH: '/usr/bin:/bin', LC_ALL: 'C' } }, (err, out) => resolve(err ? null : String(out).trim()));
  });
}

/** The Xcode developer dir, read without running the /usr/bin/git shim, which shows an install dialog when the tools are missing. */
function xcodeGit(): Promise<string | null> {
  return new Promise((resolve) => {
    execFile('/usr/bin/xcode-select', ['-p'], { timeout: 5000 }, (err, out) => {
      if (err) return resolve(null);
      const p = path.join(String(out).trim(), 'usr/bin/git');
      resolve(fs.existsSync(p) ? p : null);
    });
  });
}

export interface FoundGit {
  bin: string;
  version: string;
}

let found: Promise<FoundGit | null> | null = null;

/**
 * Finds a working git. A Finder-launched app has a minimal PATH, so known locations come first.
 * The /usr/bin/git shim costs about 5 ms per spawn, so the real binary behind it is used instead.
 */
export function findGit(): Promise<FoundGit | null> {
  return (found ??= (async () => {
    const candidates: string[] = [];
    if (process.platform === 'darwin') {
      const real = await xcodeGit();
      if (real) candidates.push(real);
    } else candidates.push('/usr/bin/git');
    candidates.push('/opt/homebrew/bin/git', '/usr/local/bin/git');
    for (const dir of (process.env.PATH ?? '').split(path.delimiter)) if (dir && path.isAbsolute(dir)) candidates.push(path.join(dir, 'git'));
    for (const bin of [...new Set(candidates)]) {
      if (bin === '/usr/bin/git' && process.platform === 'darwin') continue;
      if (!fs.existsSync(bin)) continue;
      const out = await binOk(bin);
      const m = out && /git version (\S+)/.exec(out);
      if (m) return { bin, version: m[1] };
    }
    return null;
  })());
}

export class GitRunner {
  constructor(
    readonly bin: string,
    /** Extra variables for every run (tests isolate config with them). */
    private extraEnv: Record<string, string> = {},
    /** Sees every git child as it starts, so a host process can stop them on cancel or exit. */
    private onSpawn?: (child: ChildProcess, kind: RunKind) => void,
  ) {}

  env(kind: RunKind): NodeJS.ProcessEnv {
    const env: NodeJS.ProcessEnv = {};
    for (const [k, v] of Object.entries(withoutAppImage(process.env))) if (!k.startsWith('GIT_') || KEEP_GIT_ENV.has(k)) env[k] = v;
    // Hooks often call tools from Homebrew; a Finder launch would not find them.
    const extra = [path.dirname(this.bin), '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin'];
    env.PATH = [...new Set([...(env.PATH ?? '').split(path.delimiter).filter(Boolean), ...extra])].join(path.delimiter);
    env.GIT_TERMINAL_PROMPT = '0';
    env.GIT_EDITOR = 'true';
    env.GIT_SEQUENCE_EDITOR = 'true';
    env.GIT_MERGE_AUTOEDIT = 'no';
    env.GCM_INTERACTIVE = 'never';
    if (kind === 'read') {
      env.GIT_OPTIONAL_LOCKS = '0';
      env.LC_ALL = 'C';
    } else {
      // Hook scripts may need a UTF-8 locale, so only messages are forced to English for classification.
      delete env.LC_ALL;
      env.LC_MESSAGES = 'C';
      env.LANGUAGE = 'C';
    }
    return { ...env, ...this.extraEnv };
  }

  run(o: RunOptions): Promise<RunResult> {
    if (!o.cwd || !path.isAbsolute(o.cwd)) throw new Error('git run needs an absolute cwd');
    const config = [...COMMON_CONFIG, ...(o.kind === 'read' ? READ_CONFIG : []), ...(o.config ?? [])];
    const argv = [...config.flatMap((c) => ['-c', c]), ...o.args];
    const timeoutMs = o.timeoutMs ?? (o.kind === 'network' ? NETWORK_TIMEOUT_MS : o.kind === 'write' ? WRITE_TIMEOUT_MS : READ_TIMEOUT_MS);
    const okCodes = o.okCodes ?? [0];
    return new Promise<RunResult>((resolve, reject) => {
      let settled = false;
      const chunks: Buffer[] = [];
      const errChunks: Buffer[] = [];
      let size = 0;
      let errSize = 0;
      let truncated = false;
      const child = spawn(this.bin, argv, { cwd: o.cwd, env: this.env(o.kind), stdio: ['pipe', 'pipe', 'pipe'] });
      this.onSpawn?.(child, o.kind);
      const finish = (fn: () => void) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        fn();
      };
      const kill = () => {
        try {
          child.kill('SIGKILL');
        } catch {
          // Already gone.
        }
        child.stdout?.destroy();
        child.stderr?.destroy();
        child.stdin?.destroy();
      };
      // Settles from the timer itself: a credential helper or ssh can hold the pipes open after git dies.
      const timer = setTimeout(() => {
        kill();
        finish(() => reject(new GitError('TIMEOUT', `Git did not finish within ${Math.round(timeoutMs / 1000)} s.`, `git ${o.args.join(' ')}`)));
      }, timeoutMs);
      child.on('error', (err) => finish(() => reject(new GitError('NO_GIT', 'Could not run git.', String(err)))));
      child.stdin.on('error', () => {
        // EPIPE when git exits before reading all input; the exit code reports the failure.
      });
      child.stdout.on('data', (b: Buffer) => {
        if (truncated) return;
        chunks.push(b);
        size += b.length;
        if (o.maxBytes && size > o.maxBytes) {
          truncated = true;
          kill();
          const all = Buffer.concat(chunks);
          finish(() => resolve({ stdout: cutAtFileBoundary(all, o.maxBytes!), stderr: '', code: 0, truncated: true }));
        }
      });
      child.stderr.on('data', (b: Buffer) => {
        if (errSize < 64 * 1024) errChunks.push(b);
        errSize += b.length;
      });
      child.on('close', (code) => {
        const stdout = Buffer.concat(chunks);
        const stderr = Buffer.concat(errChunks).toString('utf8');
        const c = code ?? -1;
        finish(() => {
          if (okCodes.includes(c)) resolve({ stdout, stderr, code: c, truncated: false });
          else reject(classify(stderr, stdout.toString('utf8')));
        });
      });
      if (o.stdin !== undefined) child.stdin.end(o.stdin);
      else child.stdin.end();
    });
  }

  async text(o: RunOptions): Promise<string> {
    return (await this.run(o)).stdout.toString('utf8');
  }
}

const DIFF_MARK = Buffer.from('\ndiff --git ');

/** The output up to the start of the last file that fits in `limit` bytes. */
export function cutAtFileBoundary(buf: Buffer, limit: number): Buffer {
  const head = buf.subarray(0, limit);
  const at = head.lastIndexOf(DIFF_MARK);
  return at < 0 ? Buffer.alloc(0) : buf.subarray(0, at + 1);
}
