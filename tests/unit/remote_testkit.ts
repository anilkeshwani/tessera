/**
 * Shared setup for the remote vault tests: builds the server bundle once per test file, makes
 * temporary HOME and state folders, and spawns the real bootstrap with `sh -c` in place of `ssh`.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { RemoteConnection, type RemoteConnectionOptions, type SpawnFn } from '../../electron/remote/connection';

const repo = fileURLToPath(new URL('../..', import.meta.url));
export const tmpBase = fs.realpathSync(process.env.TMPDIR ?? os.tmpdir());

export function tempDir(prefix: string): string {
  return fs.realpathSync(fs.mkdtempSync(path.join(tmpBase, prefix)));
}

let bundle: Promise<string> | null = null;

/** Same options as the server entry in scripts/build_electron_main.mjs. */
export function buildServerBundle(): Promise<string> {
  return (bundle ??= (async () => {
    const out = path.join(tempDir('tessera-bundle-'), 'tessera-server.mjs');
    await build({
      absWorkingDir: repo,
      entryPoints: ['server/main.ts'],
      outfile: out,
      bundle: true,
      platform: 'node',
      format: 'esm',
      target: 'node20',
      alias: { '@': './src' },
      define: { __TESSERA_APP_VERSION__: JSON.stringify('test') },
      logLevel: 'silent',
    });
    return out;
  })());
}

export interface Home {
  home: string;
  state: string;
  env: NodeJS.ProcessEnv;
}

export function makeHome(extraEnv: NodeJS.ProcessEnv = {}): Home {
  const home = tempDir('tessera-home-');
  const state = path.join(home, 'state');
  return { home, state, env: { PATH: process.env.PATH, HOME: home, XDG_STATE_HOME: state, LC_ALL: 'C', ...extraEnv } };
}

/** process.execPath when it passes the bootstrap's node path check, else PATH lookup. */
export const nodePath = /^[A-Za-z0-9._/+-]+$/.test(process.execPath) ? process.execPath : undefined;

export interface LocalSpawnOptions {
  env: NodeJS.ProcessEnv;
  /** Shell that plays the remote login shell. */
  shell?: string;
  /** Printed before the bootstrap runs, as shell startup files do. */
  junk?: string;
  /** Every child spawned, for tests that kill them. */
  children?: ChildProcess[];
}

/** Runs the remote command the way sshd would (a shell given the command string), without ssh. */
export function localSpawn(o: LocalSpawnOptions): SpawnFn & { calls: string[][] } {
  const calls: string[][] = [];
  const fn = ((_cmd: string, args: string[]) => {
    calls.push(args);
    const command = args[args.length - 1];
    const script = o.junk ? `printf '%s' ${JSON.stringify(o.junk)}; ${command}` : command;
    const child = spawn(o.shell ?? 'sh', ['-c', script], { env: o.env, stdio: ['pipe', 'pipe', 'pipe'] });
    o.children?.push(child);
    return child;
  }) as unknown as SpawnFn & { calls: string[][] };
  fn.calls = calls;
  return fn;
}

export async function connect(root: string | null, home: Home, extra: Partial<RemoteConnectionOptions> = {}): Promise<RemoteConnection> {
  const c = new RemoteConnection({
    host: 'loopback',
    root,
    bundlePath: await buildServerBundle(),
    appVersion: 'test',
    nodePath,
    spawn: localSpawn({ env: home.env }),
    pingIntervalMs: 200,
    deadAfterMs: 5000,
    backoffMs: [20, 40, 80],
    connectTimeoutMs: 15_000,
    ...extra,
  });
  await c.open();
  return c;
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function until(cond: () => boolean | Promise<boolean>, ms = 5000, what = 'condition'): Promise<void> {
  const end = Date.now() + ms;
  while (!(await cond())) {
    if (Date.now() > end) throw new Error(`${what} not met within ${ms} ms`);
    await sleep(10);
  }
}
