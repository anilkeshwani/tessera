import { spawn } from 'node:child_process';
import os from 'node:os';
import { withoutAppImage } from '../appImageEnv';

const MARKER = '\n__TESSERA_ENV__\n';
const STRIPPED = /^(ELECTRON_(RUN_AS_NODE|NO_ASAR|NO_ATTACH_CONSOLE)|TESSERA_|CLAUDECODE$|CLAUDE_CODE_ENTRYPOINT$|CLAUDE_CODE_SSE_PORT$)/;

/** `folder` with a leading `~` replaced by the home folder. */
export const expandHome = (folder: string, home = os.homedir()) => folder.replace(/^~(?=\/|$)/, () => home);

export interface Captured {
  stdout: Buffer;
  code: number | null;
}

/**
 * Runs a short command in its own process group and kills the group on timeout, so a shell or
 * wrapper script that leaves children holding the pipes cannot hang the caller.
 */
export function capture(file: string, args: string[], opts: { env: NodeJS.ProcessEnv; timeoutMs: number; maxBytes?: number }): Promise<Captured> {
  return new Promise((resolve, reject) => {
    const child = spawn(file, args, { env: opts.env, detached: true, stdio: ['ignore', 'pipe', 'ignore'] });
    const chunks: Buffer[] = [];
    let size = 0;
    let drain: NodeJS.Timeout | undefined;
    const killGroup = () => {
      if (!child.pid) return;
      try {
        process.kill(-child.pid, 'SIGKILL');
      } catch {
        // The group has already gone.
      }
    };
    const fail = (err: Error) => {
      clearTimeout(timer);
      clearTimeout(drain);
      killGroup();
      child.stdout.destroy();
      reject(err);
    };
    const timer = setTimeout(() => fail(new Error(`timed out after ${opts.timeoutMs} ms`)), opts.timeoutMs);
    child.stdout.on('data', (b: Buffer) => {
      size += b.length;
      if (size > (opts.maxBytes ?? 4 * 1024 * 1024)) fail(new Error('too much output'));
      else chunks.push(b);
    });
    child.on('error', fail);
    // A background process can keep stdout open long after the command itself has exited.
    child.on('exit', () => { drain = setTimeout(() => child.stdout.destroy(), 500); });
    child.on('close', (code) => {
      clearTimeout(timer);
      clearTimeout(drain);
      resolve({ stdout: Buffer.concat(chunks), code });
    });
  });
}

/** The variables printed by `env -0` after the marker; null when the marker or every pair is missing. */
export function parseEnvOutput(output: string): Record<string, string> | null {
  const at = output.lastIndexOf(MARKER);
  if (at < 0) return null;
  const env: Record<string, string> = {};
  for (const pair of output.slice(at + MARKER.length).split('\0')) {
    const eq = pair.indexOf('=');
    if (eq > 0) env[pair.slice(0, eq)] = pair.slice(eq + 1);
  }
  return Object.keys(env).length ? env : null;
}

/** The environment the CLI starts with: the user's, without what would tie it to this app or an outer session. */
export function agentEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(withoutAppImage(env))) if (v !== undefined && !STRIPPED.test(k)) out[k] = v;
  // A relative PATH entry would resolve inside the vault, where a synced file could pose as a program.
  if (out.PATH) out.PATH = out.PATH.split(':').filter((dir) => dir.startsWith('/')).join(':');
  // Makes the CLI load the app's MCP tools up front.
  out.ENABLE_TOOL_SEARCH = 'false';
  return out;
}

function userShell(env: NodeJS.ProcessEnv): string {
  let shell = env.SHELL;
  if (!shell) {
    try {
      shell = os.userInfo().shell ?? undefined;
    } catch {
      // No passwd entry for this user.
    }
  }
  return shell || (process.platform === 'darwin' ? '/bin/zsh' : '/bin/sh');
}

/** The login shell's environment, because an app started from the Finder has a bare PATH. */
export async function loginShellEnv(base: NodeJS.ProcessEnv = process.env, timeoutMs = 5000): Promise<NodeJS.ProcessEnv> {
  const env = withoutAppImage(base);
  try {
    const { stdout } = await capture(userShell(env), ['-l', '-i', '-c', 'printf "\\n__TESSERA_ENV__\\n"; env -0'], { env, timeoutMs });
    const parsed = parseEnvOutput(stdout.toString('utf8'));
    if (parsed) return agentEnv(parsed);
  } catch {
    // A shell that hangs or cannot run leaves the app's own environment.
  }
  return agentEnv(base);
}

let resolved: Promise<NodeJS.ProcessEnv> | null = null;

/** `loginShellEnv`, once per app run. */
export function userEnv(): Promise<NodeJS.ProcessEnv> {
  return (resolved ??= loginShellEnv());
}
