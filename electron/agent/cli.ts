import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { AGENT_PROVIDER_NAMES, type AgentCliInfo, type AgentProvider, type AgentStartOptions, MCP_SERVER } from '../../src/platform/agentNative';
import { capture, expandHome } from './env';
import { validateCliPath } from './options';
import { type ProviderDefinition, usesShell } from './providers/types';

const MCP_CONFIG = JSON.stringify({ mcpServers: { [MCP_SERVER]: { type: 'sdk', name: MCP_SERVER } } });
/** Characters that change the meaning of a permission rule, so a path holding one cannot be protected. */
const UNSAFE_IN_RULE = /[()*?[\]{}\\]/;

/** The excluded paths as rules have to name them. Throws for one that no rule can hold. */
export function excludedSpellings(exclude: readonly string[]): string[] {
  for (const rel of exclude) {
    if (UNSAFE_IN_RULE.test(rel)) {
      throw new Error(`The agent cannot protect the excluded path "${rel}" because it contains one of ( ) * ? [ ] { } \\. Rename it or remove the exclusion.`);
    }
  }
  // A file name stored decomposed on disk would not match a rule written composed, and the reverse.
  return [...new Set(exclude.flatMap((rel) => [rel, rel.normalize('NFC'), rel.normalize('NFD')]))];
}

/** Extensions of encrypted notes and of the key and lock files beside them, which no tool may read or change. */
export const LOCKED_EXTENSIONS = ['age', 'tessera-lock'];

/** Linux limits one argument to 128 KiB. */
const MAX_SETTINGS_ARG = 100_000;

export interface CliCaps {
  /** The platform can sandbox shell commands. */
  sandbox: boolean;
  /** Other spellings of the vault root (its real path), which the rules must cover too. */
  aliases?: string[];
  /** Absolute folders of the app's own that hold copies of vault files. */
  protect?: string[];
}

export interface CliSettings {
  permissions: { deny: string[]; ask?: string[] };
  sandbox?: {
    enabled: true;
    failIfUnavailable: true;
    autoAllowBashIfSandboxed: false;
    allowUnsandboxedCommands: false;
    filesystem: { denyRead: string[] };
  };
}

const denyRules = (p: string) => [`Read(${p})`, `Read(${p}/**)`, `Edit(${p})`, `Edit(${p}/**)`];

const NO_SANDBOX = 'Shell commands are set to run in a sandbox, but this computer has none (Linux needs bubblewrap and socat). Install them, or turn off "Sandbox shell commands" in Settings, Agent.';

export function buildCliArgs(opts: AgentStartOptions, vaultRoot: string, caps: CliCaps): { args: string[]; settings: CliSettings } {
  const shell = usesShell(opts);
  if (shell && opts.sandboxShell && !caps.sandbox) throw new Error(NO_SANDBOX);
  const roots = [...new Set([vaultRoot, ...(caps.aliases ?? [])].map((root) => root.replace(/\/+$/, '')))];
  // An absolute rule needs a rule-safe folder; the `./` form, relative to the vault, works under any name.
  const ruleRoots = roots.filter((root) => !UNSAFE_IN_RULE.test(root));
  const excluded = excludedSpellings(opts.exclude);
  const protect = caps.protect ?? [];
  // Deleted notes keep their text in the trash, where no exclusion of their old folder reaches.
  const hidden = ['./.trash', ...ruleRoots.map((root) => `/${root}/.trash`)];
  const deny = [
    ...excluded.flatMap((rel) => [`./${rel}`, ...ruleRoots.map((root) => `/${root}/${rel}`)]),
    ...hidden,
    ...protect.filter((p) => !UNSAFE_IN_RULE.test(p)).map((p) => `/${p}`),
  ].flatMap(denyRules);
  // Encrypted notes and their lock files are ciphertext: an edit would destroy them, so no mode allows one.
  for (const base of ['.', ...ruleRoots.map((root) => `/${root}`)]) {
    for (const ext of LOCKED_EXTENSIONS) deny.push(`Read(${base}/**/*.${ext})`, `Edit(${base}/**/*.${ext})`);
  }
  // Without ask rules the CLI runs commands it deems read-only, and fetches from hosts it preapproves,
  // without asking the app.
  const ask = [...(shell ? ['Bash'] : []), ...(opts.allowWeb ? ['WebFetch'] : [])];
  const settings: CliSettings = { permissions: { deny, ...(ask.length ? { ask } : {}) } };
  if (shell && opts.sandboxShell) {
    // The sandbox reads these characters in a path as a pattern, so the exclusions would not hold.
    const globbed = roots.find((root) => /[*?[\]{}]/.test(root));
    if (globbed) {
      throw new Error(`Sandboxed shell commands cannot be kept out of the trash and excluded folders because the vault's path "${globbed}" contains one of * ? [ ] { }. Rename the folder or turn off "Allow shell commands" in Settings, Agent.`);
    }
    const denyRead = [
      ...excluded.flatMap((rel) => roots.map((root) => `${root}/${rel}`)),
      ...roots.map((root) => `${root}/.trash`),
      ...protect,
    ];
    settings.sandbox = { enabled: true, failIfUnavailable: true, autoAllowBashIfSandboxed: false, allowUnsandboxedCommands: false, filesystem: { denyRead } };
  }
  const tools = ['Read', ...(opts.readOnly ? [] : ['Edit', 'Write']), ...(shell ? ['Bash'] : []), ...(opts.allowWeb ? ['WebSearch', 'WebFetch'] : [])];
  const args = [
    '-p',
    '--input-format', 'stream-json',
    '--output-format', 'stream-json',
    '--verbose',
    '--include-partial-messages',
    '--permission-prompt-tool', 'stdio',
    '--strict-mcp-config',
    '--mcp-config', MCP_CONFIG,
    // Empty: no user, project or local settings load, so nothing in the vault can grant permissions.
    '--setting-sources', '',
    '--settings', JSON.stringify(settings),
    '--tools', tools.join(','),
    '--disable-slash-commands',
    ...(opts.systemPrompt ? ['--append-system-prompt', opts.systemPrompt] : []),
    ...(opts.model ? ['--model', opts.model] : []),
    ...(opts.effort ? ['--effort', opts.effort] : []),
    ...(opts.resume ? ['--resume', opts.resume] : []),
  ];
  return { args, settings };
}

/** Moves a settings argument too long for the command line into a file, which `--settings` also accepts. */
export async function spillSettings(args: string[], dir: string): Promise<string[]> {
  const at = args.indexOf('--settings') + 1;
  if (!at || Buffer.byteLength(args[at]) <= MAX_SETTINGS_ARG) return args;
  // A name of its own, so that one process ending cannot take the file from another.
  const file = path.join(dir, `${crypto.randomUUID()}.json`);
  await fs.promises.mkdir(dir, { recursive: true });
  await fs.promises.writeFile(file, args[at], { mode: 0o600 });
  return args.with(at, file);
}

export function isFile(p: string): boolean {
  try {
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
}

export type FoundCli = { found: true; path: string } | { found: false; error: string };

/** What the search for a provider's program needs. */
export interface CliProgram extends Pick<ProviderDefinition, 'commands' | 'fallbacks' | 'unavailable'> {
  /** As shown to the user. */
  name: string;
}

export function findCli(program: CliProgram, o: { cliPath?: string; pathEnv?: string; home: string; exists: (p: string) => boolean }): FoundCli {
  const { name, commands, fallbacks } = program;
  if (o.cliPath) {
    return path.isAbsolute(o.cliPath) && o.exists(o.cliPath)
      ? { found: true, path: o.cliPath }
      : { found: false, error: `No ${name} CLI at ${o.cliPath}. Set an absolute path to the ${commands[0]} program or clear the setting.` };
  }
  const folders = [
    // Relative entries would resolve inside the vault, where any file could pose as the CLI.
    ...(o.pathEnv ?? '').split(path.delimiter).filter((d) => path.isAbsolute(d)),
    ...fallbacks.map((d) => expandHome(d, o.home)),
  ];
  const hit = commands.flatMap((command) => folders.map((d) => path.join(d, command))).find(o.exists);
  return hit ? { found: true, path: hit } : { found: false, error: `${name} was not found. Install it or set the path of the ${commands[0]} program.` };
}

/** Whether a real path lies under one of the folders, compared by file identity so no spelling slips past. */
async function insideAny(real: string, folders: string[]): Promise<boolean> {
  const identity = async (p: string) => {
    const st = await fs.promises.stat(p, { bigint: true }).catch(() => null);
    return st && `${st.dev}:${st.ino}`;
  };
  const wanted = new Set(await Promise.all(folders.map(identity)));
  wanted.delete(null);
  for (let dir = path.dirname(real); ; dir = path.dirname(dir)) {
    if (wanted.has(await identity(dir))) return true;
    if (dir === path.dirname(dir)) return false;
  }
}

export interface ResolveCliOptions {
  cliPath?: unknown;
  pathEnv?: string;
  home: string;
  /** Folders of all local vaults. */
  vaultRoots: () => string[];
}

/** The CLI to run, for both the probe and a start. */
export async function resolveCli(program: CliProgram, o: ResolveCliOptions): Promise<FoundCli> {
  try {
    const missing = program.unavailable?.();
    if (missing) return { found: false, error: missing };
    const cli = findCli(program, { cliPath: validateCliPath(o.cliPath), pathEnv: o.pathEnv, home: o.home, exists: isFile });
    // A vault can arrive from someone else, so a program inside one is never run.
    if (cli.found && (await insideAny(await fs.promises.realpath(cli.path), o.vaultRoots()))) {
      return { found: false, error: `The ${program.name} CLI at ${cli.path} is inside a vault, so it is not run. Use one installed outside your vaults.` };
    }
    return cli;
  } catch (err) {
    return { found: false, error: err instanceof Error ? err.message : String(err) };
  }
}

export function sandboxAvailable(platform: NodeJS.Platform, pathEnv: string | undefined, exists: (p: string) => boolean): boolean {
  if (platform === 'darwin') return true;
  if (platform !== 'linux') return false;
  const dirs = (pathEnv ?? '').split(path.delimiter).filter((d) => path.isAbsolute(d));
  return ['bwrap', 'socat'].every((name) => dirs.some((d) => exists(path.join(d, name))));
}

export interface ProbeDeps {
  env(): Promise<NodeJS.ProcessEnv>;
  git(): Promise<unknown>;
  home: string;
  platform: NodeJS.Platform;
  vaultRoots: () => string[];
  /** Stands in for the user's setting and the search (tests). */
  override?: string;
}

export async function probeCli(d: ProbeDeps, provider: AgentProvider, definition: ProviderDefinition, cliPath?: unknown): Promise<AgentCliInfo> {
  const name = AGENT_PROVIDER_NAMES[provider];
  const info: AgentCliInfo = { provider, found: false, git: false, sandbox: false };
  try {
    info.git = !!(await d.git().catch(() => null));
    const env = await d.env();
    info.sandbox = sandboxAvailable(d.platform, env.PATH, isFile);
    const cli = await resolveCli({ ...definition, name }, { cliPath: d.override ?? cliPath, pathEnv: env.PATH, home: d.home, vaultRoots: d.vaultRoots });
    if (!cli.found) return { ...info, error: cli.error };
    info.path = cli.path;
    const { stdout, code } = await capture(cli.path, definition.versionArgs, { env, timeoutMs: 5000 });
    if (code !== 0) return { ...info, error: `${[cli.path, ...definition.versionArgs].join(' ')} failed with exit code ${code}.` };
    return { ...info, found: true, version: stdout.toString('utf8').split('\n')[0].trim().slice(0, 100) };
  } catch (err) {
    return { ...info, error: `Could not run the ${name} CLI: ${err instanceof Error ? err.message : String(err)}` };
  }
}
