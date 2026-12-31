import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isFile } from '../cli';
import { describeGrokTool } from './acp_tools';
import { acpTranslator, MCP_SERVER } from './acp_translator';
import type { ProviderContext, ProviderDefinition } from './types';

export { acpTranslator } from './acp_translator';
export type { AcpOptions } from './acp_translator';

/**
 * Grok's settings for the app, in a `GROK_HOME` of its own so that the user's hooks, plugins, MCP servers,
 * memory, saved approvals and trusted folders stay out. The ask rules make Grok ask about reads and
 * read-only commands too, which it otherwise runs on its own. `imported` turns off the allow rules of
 * `~/.claude/settings.json`; its deny and ask rules still apply.
 */
function grokConfig(home: string): string {
  const ignored = [path.join(os.homedir(), '.agents'), path.join(os.homedir(), '.claude'), path.join(os.homedir(), '.cursor'), path.join(home, 'bundled')];
  return `[cli]
auto_update = false

[ui]
permission_mode = "ask"

[permission]
ask = ["Bash", "Edit", "Read", "Grep", "WebFetch", "MCPTool"]

[claude_compat]
imported = true

[skills]
ignore = ${JSON.stringify(ignored)}

[managed_mcps]
enabled = false
gateway_tools_enabled = false
`;
}

/** Variables outrank the config file, so these also hold against ones in the user's shell. */
const GROK_ENV: Record<string, string> = {
  GROK_MEMORY: '0',
  GROK_SUBAGENTS: '0',
  GROK_WORKFLOWS: '0',
  // An untrusted folder's hooks, MCP servers, plugins, instructions and allow rules do not load.
  GROK_FOLDER_TRUST: '1',
  GROK_AUTO_PERMISSION_MODE: '0',
  // Empty counts as unset.
  GROK_CONFIG: '',
  GROK_CONFIG_PATH: '',
  GROK_CURSOR_HOOK_ENTRIES: '0',
  ...Object.fromEntries(['CLAUDE', 'CURSOR'].flatMap((app) => ['AGENTS', 'HOOKS', 'MCPS', 'RULES', 'SKILLS'].map((part) => [`GROK_${app}_${part}_ENABLED`, '0']))),
};

const usesShell = ({ allowShell, readOnly }: ProviderContext['opts']) => allowShell && !readOnly;

/** Why Grok cannot confine shell commands here, or null. It needs bubblewrap on Linux and enforces nothing on Windows. */
export function missingSandbox(platform: NodeJS.Platform, pathEnv: string | undefined, exists: (p: string) => boolean): string | null {
  if (platform === 'darwin') return null;
  const dirs = (pathEnv ?? '').split(path.delimiter).filter((d) => path.isAbsolute(d));
  if (platform === 'linux' && dirs.some((d) => exists(path.join(d, 'bwrap')))) return null;
  const remedy = platform === 'linux' ? ' (Linux needs bubblewrap). Install it, or turn' : '. Turn';
  return `Shell commands are set to run in a sandbox, but Grok has none on this computer${remedy} off "Sandbox shell commands" in Settings, Agent.`;
}

/** Characters with a meaning of their own in the path of a rule. */
const UNSAFE_IN_RULE = /[()*?[\]{}\\$]/;

/**
 * Keeps Grok's reads and searches out of the trash. The app judges a search by the folder it starts in, so it
 * cannot stop one of the whole vault from reading deleted notes.
 */
function trashRules(realRoot: string): string[] {
  const absolute = UNSAFE_IN_RULE.test(realRoot) ? [] : [`${realRoot.replace(/\/+$/, '')}/.trash`];
  return ['.trash', ...absolute].flatMap((p) => ['Read', 'Grep'].flatMap((tool) => [`${tool}(${p})`, `${tool}(${p}/**)`]));
}

/** The deny rules hold inside Grok, whatever the app answers. */
export function grokArgs({ opts, realRoot }: Pick<ProviderContext, 'opts' | 'realRoot'>): string[] {
  const shell = usesShell(opts);
  const deny = [...(shell ? [] : ['Bash']), ...(opts.readOnly ? ['Edit'] : []), ...(opts.allowWeb ? [] : ['WebFetch', 'WebSearch']), ...trashRules(realRoot)];
  return [
    ...deny.flatMap((rule) => ['--deny', rule]),
    // Writes only to the vault, Grok's own folder and the temp folders.
    ...(shell ? ['--sandbox', 'workspace'] : []),
    'agent',
    // A shared leader process would ignore the deny rules.
    '--no-leader',
    ...(opts.model ? ['--model', opts.model] : []),
    ...(opts.effort ? ['--reasoning-effort', opts.effort] : []),
    'stdio',
  ];
}

/** An entry of Grok's home that stays. With `folder` it has to be a real folder, and `inside` limits what stays in it. */
interface Kept {
  name: RegExp;
  folder?: true;
  inside?: Kept[];
}

const SESSION: Kept = { name: /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i, folder: true };
const LOCKS: Kept[] = [{ name: /^[0-9a-f-]{36}\.lock$/i }];

/**
 * What Grok needs to resume conversations, and the locks of other running ones. Its background service keeps them
 * under `agent-host`. Without that service they are in `sessions`, by working folder and beside the
 * `permission.toml` with saved approvals, which has to go.
 */
const KEPT: Kept[] = [
  { name: /^config\.toml$/ },
  { name: /^sessions$/, folder: true, inside: [{ name: /./, folder: true, inside: [SESSION, { name: /^\.cwd$/ }, { name: /^commands$/, folder: true }] }] },
  {
    name: /^agent-host$/,
    folder: true,
    inside: [
      { name: /^sessions$/, folder: true, inside: [SESSION] },
      { name: /^(data|\.global-store-recovery-lock)\.sqlite(-wal|-shm|-journal)?$/ },
      { name: /^session-(leases|writers)$/, folder: true, inside: LOCKS },
      { name: /^(daemon-\d+\.sock(\.lock)?|remote-control\.lock)$/ },
    ],
  },
];

/** Deletes everything in `dir` that `kept` does not name. Links are removed and never followed. */
async function sweep(dir: string, kept: Kept[]): Promise<void> {
  for (const name of await fs.promises.readdir(dir)) {
    const file = path.join(dir, name);
    const stat = await fs.promises.lstat(file).catch(() => null);
    const rule = kept.find((k) => k.name.test(name));
    if (stat?.isSymbolicLink()) await fs.promises.unlink(file);
    else if (!stat || !rule || !(rule.folder ? stat.isDirectory() : stat.isFile() || stat.isSocket())) await fs.promises.rm(file, { recursive: true, force: true, maxRetries: 3 });
    else if (rule.inside) await sweep(file, rule.inside);
  }
}

/**
 * Sandboxed commands can write to Grok's home, so what one planted there (hooks, plugins, MCP servers, approvals)
 * must not load at the next start. A failure stops the launch.
 */
async function prepareHome(home: string): Promise<void> {
  const file = path.join(home, 'config.toml');
  const found = await fs.promises.lstat(home).catch(() => null);
  if (found && !found.isDirectory()) await fs.promises.unlink(home);
  await fs.promises.mkdir(home, { recursive: true, mode: 0o700 });
  await sweep(home, KEPT);
  // Renamed into place, because another conversation's Grok can be reading it.
  const fresh = `${file}.${randomBytes(8).toString('hex')}`;
  await fs.promises.writeFile(fresh, grokConfig(home), { mode: 0o600, flag: 'wx' });
  await fs.promises.rename(fresh, file);
}

/** One at a time, because the sweep of one launch would delete the unfinished config of another. */
let preparing: Promise<void> = Promise.resolve();
function prepareHomeInTurn(home: string): Promise<void> {
  const mine = preparing.then(() => prepareHome(home));
  preparing = mine.catch(() => {});
  return mine;
}

export function grokProvider(): ProviderDefinition {
  return {
    commands: ['grok'],
    fallbacks: ['~/.local/bin', '~/.grok/bin', '/opt/homebrew/bin', '/usr/local/bin'],
    versionArgs: ['--version'],
    protectsExclusions: false,
    async launch(ctx) {
      const { opts } = ctx;
      const env = ctx.env ?? process.env;
      const missing = usesShell(opts) ? missingSandbox(process.platform, env.PATH, isFile) : null;
      if (missing) throw new Error(missing);
      // Grok drops the app's server when a config file in the vault names one the same.
      const serverName = `${MCP_SERVER}_${randomBytes(4).toString('hex')}`;
      const rules = opts.systemPrompt.replaceAll(`mcp__${MCP_SERVER}__`, `${serverName}__`);
      const home = path.join(ctx.dataDir ?? path.join(os.homedir(), '.tessera'), 'grok');
      await prepareHomeInTurn(home);
      return {
        args: grokArgs(ctx),
        env: {
          ...GROK_ENV,
          GROK_HOME: home,
          // The user's own sign-in, which Grok also renews in place.
          GROK_AUTH_PATH: env.GROK_AUTH_PATH || path.join(env.GROK_HOME || path.join(os.homedir(), '.grok'), 'auth.json'),
        },
        translator: (io) =>
          acpTranslator(io, ctx, {
            label: 'Grok',
            serverName,
            sessionParams: rules ? { _meta: { rules } } : {},
            resume: 'session/resume',
            mode: opts.readOnly ? 'ask' : 'default',
            resumedConfig: [
              ...(opts.model ? [{ configId: 'model', value: opts.model }] : []),
              ...(opts.effort ? [{ configId: 'reasoning_effort', value: opts.effort }] : []),
            ],
            serversSettled: '_x.ai/mcp_initialized',
            describe: describeGrokTool(serverName),
            isLostSession: (err) => (err.data as { code?: unknown } | null | undefined)?.code === 'FS_NOT_FOUND',
          }),
      };
    },
  };
}
