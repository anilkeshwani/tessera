import { app, type IpcMainInvokeEvent, type WebContents } from 'electron';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AgentProcessEvent } from '../../src/platform/agentNative';
import { findGit } from '../git/runner';
import { Checkpoints } from './checkpoints';
import { buildCliArgs, isFile, probeCli, resolveCli, sandboxAvailable, spillSettings } from './cli';
import { agentEnv, userEnv } from './env';
import { realPaths, symlinks } from './links';
import { validateCheckpointId, validateExclude, validatePathList, validateRelPath, validateStartOptions } from './options';
import { AgentProcesses } from './processes';

type Handle = <A extends unknown[], R>(channel: string, fn: (e: IpcMainInvokeEvent, ...args: A) => R | Promise<R>) => void;

export interface AgentIpcDeps {
  handle: Handle;
  /** Registers a one-way channel that drops messages from untrusted senders. */
  on(channel: string, fn: (e: { sender: WebContents }, ...args: unknown[]) => void): void;
  /** Folder of a local vault, or null for a remote one. Throws for an unknown id. */
  vaultRoot(id: unknown): string | null;
  /** Folders of all local vaults, none of which may supply the CLI. */
  vaultRoots(): string[];
  /** The main process's watcher table: keys starting with `${webContentsId}:` stop when that window closes and at quit. */
  watchers: Map<string, () => void>;
}

const REMOTE = 'The agent is not available for remote vaults yet.';

const gitBin = async () => (await findGit())?.bin ?? null;

export function registerAgentIpc(d: AgentIpcDeps): void {
  const processes = new AgentProcesses();
  const hooked = new Set<number>();
  const data = () => app.getPath('userData');
  const checkpointDir = () => path.join(data(), 'agent-checkpoints');
  let checkpoints: Checkpoints | null = null;
  const store = () => (checkpoints ??= new Checkpoints(checkpointDir(), gitBin));
  // A test stands a fake CLI in for the real one. A packaged app never honors the variable.
  const testCli = () => (app.isPackaged ? undefined : process.env.TESSERA_AGENT_CLI || undefined);
  const environment = async () => (testCli() ? agentEnv(process.env) : userEnv());

  const root = async (vaultId: unknown): Promise<string> => {
    const dir = d.vaultRoot(vaultId);
    if (dir === null) throw new Error(REMOTE);
    const st = await fs.promises.stat(dir).catch(() => null);
    if (!st?.isDirectory()) throw new Error(`The vault folder is missing: ${dir}`);
    return dir;
  };

  d.handle('agent:probe', (_e, cliPath: unknown) => probeCli({ env: environment, git: gitBin, home: os.homedir(), platform: process.platform, vaultRoots: d.vaultRoots, override: testCli() }, cliPath));

  d.handle('agent:start', async (e, id: unknown, raw: unknown) => {
    if (!Number.isInteger(id)) throw new TypeError('id must be an integer');
    const opts = validateStartOptions(raw);
    const sender = e.sender;
    const wcId = sender.id;
    // A reloaded or crashed page has lost its conversation, so its processes must not linger.
    if (!hooked.has(wcId)) {
      hooked.add(wcId);
      sender.on('did-navigate', () => processes.stopOwner(wcId));
      sender.on('render-process-gone', () => processes.stopOwner(wcId));
      sender.once('destroyed', () => {
        hooked.delete(wcId);
        processes.stopOwner(wcId);
      });
    }
    d.watchers.set(`${wcId}:agent`, () => processes.stopOwner(wcId));
    const send = (ev: AgentProcessEvent) => {
      if (!sender.isDestroyed()) sender.send('tessera:agent-event', ev);
    };
    await processes.start(wcId, id as number, send, async () => {
      const vault = await root(opts.vaultId);
      const env = await environment();
      const cli = await resolveCli({ cliPath: testCli() ?? opts.cliPath, pathEnv: env.PATH, home: os.homedir(), vaultRoots: d.vaultRoots });
      if (!cli.found) throw new Error(cli.error);
      const real = await fs.promises.realpath(vault);
      const { args } = buildCliArgs(opts, vault, {
        sandbox: sandboxAvailable(process.platform, env.PATH, isFile),
        aliases: [real],
        protect: [checkpointDir()],
      });
      return { cli: cli.path, args: await spillSettings(args, path.join(data(), 'agent-settings')), cwd: vault, env };
    });
  });
  d.on('agent:write', (e, id, line) => processes.write(e.sender.id, id, line));
  d.on('agent:stop', (e, id) => processes.stop(e.sender.id, id));

  d.handle('agent:real-paths', async (_e, vaultId: unknown, paths: unknown) => {
    await root(vaultId);
    return realPaths(validatePathList(paths));
  });
  d.handle('agent:symlinks', async (_e, vaultId: unknown) => symlinks(await root(vaultId)));

  d.handle('agent:checkpoint-snapshot', async (_e, vaultId: unknown, exclude: unknown, policy: unknown) =>
    store().snapshot(await root(vaultId), validateExclude(exclude ?? []), policy === undefined ? undefined : validateExclude(policy)));
  d.handle('agent:checkpoint-changes', async (_e, vaultId: unknown, from: unknown, to: unknown) =>
    store().changes(await root(vaultId), validateCheckpointId(from), validateCheckpointId(to)));
  d.handle('agent:checkpoint-read', async (_e, vaultId: unknown, id: unknown, p: unknown) =>
    store().read(await root(vaultId), validateCheckpointId(id), validateRelPath(p)));
  d.handle('agent:checkpoint-restore', async (_e, vaultId: unknown, id: unknown, paths: unknown) =>
    store().restore(await root(vaultId), validateCheckpointId(id), paths as string[]));

  // Quitting waits for the processes, or one that ignores SIGTERM would outlive the app.
  let draining: Promise<void> | undefined;
  app.on('will-quit', (e) => {
    processes.stopAll();
    if (!processes.busy) return;
    e.preventDefault();
    draining ??= processes.drain().finally(() => {
      draining = undefined;
      app.quit();
    });
  });
}
