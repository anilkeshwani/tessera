import { app, type IpcMainInvokeEvent, type WebContents } from 'electron';
import fs from 'node:fs';
import os from 'node:os';
import { AGENT_PROVIDER_NAMES, type AgentProcessEvent, type AgentProvider, exclusionRefusal } from '../../src/platform/agentNative';
import { findGit } from '../git/runner';
import { Checkpoints } from './checkpoints';
import { probeCli, resolveCli } from './cli';
import { agentEnv, userEnv } from './env';
import { realPaths, symlinks } from './links';
import { validateCheckpointId, validateExclude, validatePathList, validateProvider, validateRelPath, validateStartOptions } from './options';
import { AgentProcesses } from './processes';
import { providers } from './providers';
import { checkpointDir } from './providers/claude';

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

/** Variables that stand a fake CLI in for a provider's own in tests. */
const TEST_CLI: Record<AgentProvider, string> = {
  claude: 'TESSERA_AGENT_CLI',
  codex: 'TESSERA_AGENT_CLI_CODEX',
  'codex-api': 'TESSERA_AGENT_CLI_CODEX',
  grok: 'TESSERA_AGENT_CLI_GROK',
};

const gitBin = async () => (await findGit())?.bin ?? null;

export function registerAgentIpc(d: AgentIpcDeps): void {
  const processes = new AgentProcesses();
  const hooked = new Set<number>();
  const data = () => app.getPath('userData');
  let checkpoints: Checkpoints | null = null;
  const store = () => (checkpoints ??= new Checkpoints(checkpointDir(data()), gitBin));
  // A packaged app never honors these variables.
  const testCli = (provider: AgentProvider) => (app.isPackaged ? undefined : process.env[TEST_CLI[provider]] || undefined);
  const environment = async (provider: AgentProvider) => (testCli(provider) ? agentEnv(process.env) : userEnv());

  const root = async (vaultId: unknown): Promise<string> => {
    const dir = d.vaultRoot(vaultId);
    if (dir === null) throw new Error(REMOTE);
    const st = await fs.promises.stat(dir).catch(() => null);
    if (!st?.isDirectory()) throw new Error(`The vault folder is missing: ${dir}`);
    return dir;
  };

  d.handle('agent:probe', (_e, cliPath: unknown, raw: unknown) => {
    const provider = validateProvider(raw);
    const deps = { env: () => environment(provider), git: gitBin, home: os.homedir(), platform: process.platform, vaultRoots: d.vaultRoots, override: testCli(provider) };
    return probeCli(deps, provider, providers[provider], cliPath);
  });

  d.handle('agent:start', async (e, id: unknown, raw: unknown) => {
    if (!Number.isInteger(id)) throw new TypeError('id must be an integer');
    const opts = validateStartOptions(raw);
    const provider = opts.provider ?? 'claude';
    const definition = providers[provider];
    const name = AGENT_PROVIDER_NAMES[provider];
    if (!definition.protectsExclusions && opts.exclude.length) throw new Error(exclusionRefusal(provider));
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
      const env = await environment(provider);
      const cli = await resolveCli({ ...definition, name }, { cliPath: testCli(provider) ?? opts.cliPath, pathEnv: env.PATH, home: os.homedir(), vaultRoots: d.vaultRoots });
      if (!cli.found) throw new Error(cli.error);
      const real = await fs.promises.realpath(vault);
      const launch = await definition.launch({ opts, vaultRoot: vault, realRoot: real, env, dataDir: data() });
      return { name, cli: cli.path, args: launch.args, cwd: vault, env: { ...env, ...launch.env }, translator: launch.translator, cleanup: launch.cleanup };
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
