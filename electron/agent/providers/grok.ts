import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { MCP_SERVER } from '../../../src/platform/agentNative';
import { excludedSpellings, isFile, LOCKED_EXTENSIONS } from '../cli';
import { acpTranslator } from './acp_translator';
import { describeGrokTool, grokRawResult } from './grok_tools';
import { type ProviderContext, type ProviderDefinition, usesShell } from './types';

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

/** Why Grok cannot confine shell commands here, or null. It needs bubblewrap on Linux and enforces nothing on Windows. */
export function missingSandbox(platform: NodeJS.Platform, pathEnv: string | undefined, exists: (p: string) => boolean): string | null {
  if (platform === 'darwin') return null;
  const dirs = (pathEnv ?? '').split(path.delimiter).filter((d) => path.isAbsolute(d));
  if (platform === 'linux' && dirs.some((d) => exists(path.join(d, 'bwrap')))) return null;
  const remedy = platform === 'linux' ? ' (Linux needs bubblewrap). Install it, or turn' : '. Turn';
  return `Grok runs shell commands only in a sandbox, but it has none on this computer${remedy} off "Allow shell commands" in Settings, Agent.`;
}

/** Characters with a meaning of their own in the path of a rule. */
const UNSAFE_IN_RULE = /[()*?[\]{}\\$]/;

/** A disk that ignores letter case finds the trash under each of these names. */
const TRASH = ['.trash', '.Trash', '.TRASH'];

/** The arguments of a program and its environment share about a megabyte on macOS. */
const MAX_RULES_LENGTH = 600_000;

const FILE_TOOLS = ['Read', 'Grep', 'Glob', 'Edit'];

/** Paths of the vault as rules name them: also in full, where a rule can hold that. */
function fromBoth(realRoot: string, paths: readonly string[]): string[] {
  const root = realRoot.replace(/\/+$/, '');
  return [...paths, ...(UNSAFE_IN_RULE.test(root) ? [] : paths.map((p) => `${root}/${p}`))];
}

/**
 * Keeps Grok's file tools out of these paths of the vault. The app judges a search by the folder it starts in, so
 * it cannot stop one of a folder above from reading them.
 */
const pathRules = (realRoot: string, paths: readonly string[], tools: readonly string[]) =>
  fromBoth(realRoot, paths).flatMap((p) => tools.flatMap((tool) => [`${tool}(${p})`, `${tool}(${p}/**)`]));

const lockedRules = (realRoot: string) => fromBoth(realRoot, LOCKED_EXTENSIONS.map((ext) => `**/*.${ext}`)).flatMap((p) => FILE_TOOLS.map((tool) => `${tool}(${p})`));

function exclusionRules({ opts, realRoot }: Pick<ProviderContext, 'opts' | 'realRoot'>): string[] {
  const excluded = excludedSpellings(opts.exclude);
  const dollar = excluded.find((p) => UNSAFE_IN_RULE.test(p));
  if (dollar !== undefined) throw new Error(`Grok cannot be kept out of the excluded path "${dollar}" because it contains a $. Rename it or remove the exclusion.`);
  const rules = pathRules(realRoot, excluded, FILE_TOOLS);
  if (rules.join('').length > MAX_RULES_LENGTH) throw new Error('This vault has more excluded paths and links than Grok can be told about. Exclude the folders above them, or use another provider.');
  return rules;
}

/** The deny rules hold inside Grok, whatever the app answers. */
export function grokArgs({ opts, realRoot }: Pick<ProviderContext, 'opts' | 'realRoot'>): string[] {
  const shell = usesShell(opts);
  const deny = [...(shell ? [] : ['Bash']), ...(opts.readOnly ? ['Edit'] : []), ...(opts.allowWeb ? [] : ['WebFetch', 'WebSearch']), ...pathRules(realRoot, TRASH, ['Read', 'Grep', 'Glob']), ...lockedRules(realRoot), ...exclusionRules({ opts, realRoot })];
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

/** An entry of Grok's home that stays: a regular file, or with `inside` a real folder that keeps only what those rules name. */
interface Kept {
  name: RegExp;
  inside?: Kept[];
}

/** A larger file is deleted, whatever its name. */
const MAX_KEPT_BYTES = 64 * 1024 * 1024;

const SESSION_ID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const database = (name: string): Kept => ({ name: new RegExp(`^${name}\\.sqlite(-wal|-shm|-journal)?$`) });

/** The record of a conversation without the background service. Its folders of commands, workflows and subagents are left out. */
const RECORD: Kept[] = [
  { name: /^(announcement_state|plan|plan_mode|prompt_context|signals|summary|tool_definitions|tool_state|usage)\.json$/ },
  { name: /^(btw_history|chat_history|events|feedback|rewind_points|updates)\.jsonl$/ },
  { name: /^(system_prompt\.txt|plan\.md)$/ },
  { name: /^compaction_checkpoints$/, inside: [{ name: /^[\w-]+\.jsonl?$/ }] },
];

/**
 * What Grok needs to resume conversations. Its background service keeps them under `agent-host`. Without that
 * service they are in `sessions`, by working folder and beside the `permission.toml` with saved approvals,
 * which has to go. Locks and sockets go too, because a planted one could stop Grok or pose as its service.
 */
const KEPT: Kept[] = [
  { name: /^config\.toml$/ },
  { name: /^sessions$/, inside: [{ name: /^[^.]/, inside: [{ name: SESSION_ID, inside: RECORD }, { name: /^\.cwd$/ }] }] },
  {
    name: /^agent-host$/,
    inside: [{ name: /^sessions$/, inside: [{ name: SESSION_ID, inside: [{ name: /^meta\.json$/ }, database('session')] }] }, database('data')],
  },
];

/** Clears the execute bits. False when that fails, or when the name now leads to something else. */
async function makePlain(file: string): Promise<boolean> {
  try {
    const handle = await fs.promises.open(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0));
    try {
      await handle.chmod((await handle.stat()).mode & 0o666);
      return true;
    } finally {
      await handle.close();
    }
  } catch {
    return false;
  }
}

/** Deletes everything in `dir` that `kept` does not name. Links are removed and never followed. */
async function sweep(dir: string, kept: Kept[]): Promise<void> {
  for (const name of await fs.promises.readdir(dir)) {
    const file = path.join(dir, name);
    const stat = await fs.promises.lstat(file).catch(() => null);
    const rule = kept.find((k) => k.name.test(name));
    if (stat?.isDirectory() && rule?.inside) {
      await sweep(file, rule.inside);
      continue;
    }
    // A second hard link would let a change here reach a file elsewhere.
    const named = rule && !rule.inside;
    if (named && stat?.isFile() && stat.nlink === 1 && stat.size <= MAX_KEPT_BYTES && (!(stat.mode & 0o7111) || (await makePlain(file)))) continue;
    await fs.promises.rm(file, { recursive: true, force: true, maxRetries: 3 });
  }
}

/** Removes a link or file where a folder belongs. Launches for two vaults can do so at once in the folder they share. */
async function clearForFolder(dir: string): Promise<void> {
  const blocked = async () => (await fs.promises.lstat(dir).catch(() => null))?.isDirectory() === false;
  if (!(await blocked())) return;
  try {
    await fs.promises.unlink(dir);
  } catch (err) {
    if (await blocked()) throw err;
  }
}

/**
 * Sandboxed commands can write to Grok's home, so what one planted there (hooks, plugins, MCP servers, approvals)
 * must not load at the next start. A failure stops the launch.
 */
async function prepareHome(home: string): Promise<void> {
  const file = path.join(home, 'config.toml');
  for (const dir of [path.dirname(home), home]) await clearForFolder(dir);
  await fs.promises.mkdir(home, { recursive: true, mode: 0o700 });
  await sweep(home, KEPT);
  // Renamed into place, because a Grok of another copy of the app can be reading it.
  const fresh = `${file}.${randomBytes(8).toString('hex')}`;
  await fs.promises.writeFile(fresh, grokConfig(home), { mode: 0o600, flag: 'wx' });
  await fs.promises.rename(fresh, file);
}

/** One home for each vault, so that conversations in different vaults leave each other's files and locks alone. */
const homeOf = ({ dataDir, realRoot }: ProviderContext) =>
  path.join(dataDir ?? path.join(os.homedir(), '.tessera'), 'grok', createHash('sha256').update(realRoot).digest('hex').slice(0, 16));

/** A Grok process that runs, or is about to, in a home. */
interface HomeUser {
  /** It may run shell commands, which can write to the home. */
  shell: boolean;
  gone: Promise<void>;
}

/** Why a launch may not join the processes in a home that cannot be swept while they run, or null. */
async function joinProblem(home: string, shell: boolean, users: ReadonlySet<HomeUser>): Promise<string | null> {
  if (shell || [...users].some((u) => u.shell)) {
    return 'A Grok conversation that may run shell commands cannot start safely beside another one in this vault. Close the other one, or turn off "Allow shell commands" in Settings, Agent.';
  }
  const file = path.join(home, 'config.toml');
  const plain = (await fs.promises.lstat(file).catch(() => null))?.isFile();
  if (plain && (await fs.promises.readFile(file, 'utf8')) === grokConfig(home)) return null;
  return "Another Grok conversation in this vault runs with a changed copy of Grok's settings, so a second one cannot start beside it. Close it and try again.";
}

/** A Grok that was just stopped ends within the two seconds after which the app kills it. */
const LEAVE_WAIT_MS = 3000;

/**
 * Lets launches into a home one at a time and resolves to the function that leaves it. The sweep would delete the
 * files of a running Grok, so it happens only in a home that no process uses.
 */
function homeEntrance(leaveWaitMs: number): (home: string, shell: boolean) => Promise<() => void> {
  const entering = new Map<string, Promise<void>>();
  const inside = new Map<string, Set<HomeUser>>();

  async function makeReady(home: string, shell: boolean): Promise<void> {
    const users = inside.get(home);
    if (!users) return prepareHome(home);
    const problem = await joinProblem(home, shell, users);
    if (!problem) return;
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([Promise.all([...users].map((u) => u.gone)), new Promise((resolve) => (timer = setTimeout(resolve, leaveWaitMs)))]);
    clearTimeout(timer);
    if (inside.has(home)) throw new Error(problem);
    await prepareHome(home);
  }

  function enter(home: string, shell: boolean): () => void {
    let markGone = () => {};
    const user: HomeUser = { shell, gone: new Promise((resolve) => (markGone = resolve)) };
    const users = inside.get(home) ?? new Set();
    inside.set(home, users.add(user));
    return () => {
      users.delete(user);
      if (!users.size) inside.delete(home);
      markGone();
    };
  }

  return (home, shell) => {
    const mine = (entering.get(home) ?? Promise.resolve()).then(() => makeReady(home, shell)).then(() => enter(home, shell));
    const settled = mine
      .then(() => {}, () => {})
      .then(() => {
        if (entering.get(home) === settled) entering.delete(home);
      });
    entering.set(home, settled);
    return mine;
  };
}

export function grokProvider(leaveWaitMs = LEAVE_WAIT_MS): ProviderDefinition {
  const enterHome = homeEntrance(leaveWaitMs);
  return {
    commands: ['grok'],
    fallbacks: ['~/.local/bin', '~/.grok/bin', '/opt/homebrew/bin', '/usr/local/bin'],
    versionArgs: ['--version'],
    async launch(ctx) {
      const { opts } = ctx;
      const env = ctx.env ?? process.env;
      const missing = usesShell(opts) ? missingSandbox(process.platform, env.PATH, isFile) : null;
      if (missing) throw new Error(missing);
      // Grok drops the app's server when a config file in the vault names one the same.
      const serverName = `${MCP_SERVER}_${randomBytes(4).toString('hex')}`;
      const rules = opts.systemPrompt.replaceAll(`mcp__${MCP_SERVER}__`, `${serverName}__`);
      const home = homeOf(ctx);
      const launch = {
        args: grokArgs(ctx),
        env: {
          ...GROK_ENV,
          GROK_HOME: home,
          // The user's own sign-in, which Grok also renews in place.
          GROK_AUTH_PATH: env.GROK_AUTH_PATH || path.join(env.GROK_HOME || path.join(os.homedir(), '.grok'), 'auth.json'),
        },
      };
      // Last, because a launch that fails after it would never leave the home.
      const cleanup = await enterHome(home, usesShell(opts));
      return {
        ...launch,
        cleanup,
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
            rawResult: grokRawResult,
            isLostSession: (err) => (err.data as { code?: unknown } | null | undefined)?.code === 'FS_NOT_FOUND',
          }),
      };
    },
  };
}
