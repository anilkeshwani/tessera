import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { AgentCliInfo, AgentStartOptions } from '../../src/platform/agentNative';
import { capture } from './env';

const MCP_CONFIG = JSON.stringify({ mcpServers: { tessera: { type: 'sdk', name: 'tessera' } } });
/** Characters that change the meaning of a permission rule, so a path holding one cannot be protected. */
const UNSAFE_IN_RULE = /[()*?[\]{}\\]/;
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
  permissions: { deny: string[] };
  sandbox?: {
    enabled: true;
    failIfUnavailable: true;
    allowUnsandboxedCommands: false;
    filesystem: { denyRead: string[] };
  };
}

const denyRules = (abs: string) => [`Read(/${abs})`, `Read(/${abs}/**)`, `Edit(/${abs})`, `Edit(/${abs}/**)`];

export function buildCliArgs(opts: AgentStartOptions, vaultRoot: string, caps: CliCaps): { args: string[]; settings: CliSettings } {
  const roots = [...new Set([vaultRoot, ...(caps.aliases ?? [])])];
  const denied = new Set<string>();
  for (const rel of opts.exclude) {
    // A file name stored decomposed on disk would not match a rule written composed, and the reverse.
    for (const spelling of new Set([rel, rel.normalize('NFC'), rel.normalize('NFD')])) {
      for (const root of roots) {
        const abs = `${root.replace(/\/+$/, '')}/${spelling}`;
        if (UNSAFE_IN_RULE.test(abs)) {
          throw new Error(`The agent cannot protect the excluded path "${abs}" because it contains one of ( ) * ? [ ] { } \\. Rename it or remove the exclusion.`);
        }
        denied.add(abs);
      }
    }
  }
  const protect = caps.protect ?? [];
  // Encrypted notes and their lock files are ciphertext: an edit would destroy them, so no mode allows one.
  const lockFiles = roots
    .map((root) => root.replace(/\/+$/, ''))
    .filter((root) => !UNSAFE_IN_RULE.test(root))
    .flatMap((root) => [`Edit(/${root}/**/*.age)`, `Edit(/${root}/**/*.tessera-lock)`]);
  const settings: CliSettings = {
    permissions: { deny: [...[...denied, ...protect.filter((p) => !UNSAFE_IN_RULE.test(p))].flatMap(denyRules), ...lockFiles] },
  };
  if (opts.allowShell && opts.sandboxShell && caps.sandbox) {
    settings.sandbox = { enabled: true, failIfUnavailable: true, allowUnsandboxedCommands: false, filesystem: { denyRead: [...denied, ...protect] } };
  }
  const tools = ['Read', 'Edit', 'Write', ...(opts.allowShell ? ['Bash'] : []), ...(opts.allowWeb ? ['WebSearch', 'WebFetch'] : [])];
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
  const file = path.join(dir, `${crypto.createHash('sha256').update(args[at]).digest('hex').slice(0, 32)}.json`);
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

export function findCli(o: { cliPath?: string; pathEnv?: string; home: string; exists: (p: string) => boolean }): FoundCli {
  if (o.cliPath) {
    return path.isAbsolute(o.cliPath) && o.exists(o.cliPath)
      ? { found: true, path: o.cliPath }
      : { found: false, error: `No Claude Code CLI at ${o.cliPath}. Set an absolute path to the claude program or clear the setting.` };
  }
  const candidates = [
    // Relative entries would resolve inside the vault, where any file could pose as the CLI.
    ...(o.pathEnv ?? '').split(path.delimiter).filter((d) => path.isAbsolute(d)).map((d) => path.join(d, 'claude')),
    path.join(o.home, '.local/bin/claude'),
    path.join(o.home, '.claude/local/claude'),
    '/opt/homebrew/bin/claude',
    '/usr/local/bin/claude',
  ];
  const hit = candidates.find(o.exists);
  return hit ? { found: true, path: hit } : { found: false, error: 'Claude Code was not found. Install it or set the path of the claude program.' };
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
  /** Stands in for the user's setting and the search (tests). */
  override?: string;
}

export async function probeCli(d: ProbeDeps, cliPath?: unknown): Promise<AgentCliInfo> {
  const info: AgentCliInfo = { found: false, git: false, sandbox: false };
  try {
    info.git = !!(await d.git().catch(() => null));
    const env = await d.env();
    info.sandbox = sandboxAvailable(d.platform, env.PATH, isFile);
    if (cliPath !== undefined && typeof cliPath !== 'string') return { ...info, error: 'cliPath must be a string' };
    const cli = findCli({ cliPath: d.override ?? (cliPath || undefined), pathEnv: env.PATH, home: d.home, exists: isFile });
    if (!cli.found) return { ...info, error: cli.error };
    info.path = cli.path;
    const { stdout, code } = await capture(cli.path, ['--version'], { env, timeoutMs: 5000 });
    if (code !== 0) return { ...info, error: `${cli.path} --version failed with exit code ${code}.` };
    return { ...info, found: true, version: stdout.toString('utf8').split('\n')[0].trim().slice(0, 100) };
  } catch (err) {
    return { ...info, error: `Could not run the Claude Code CLI: ${err instanceof Error ? err.message : String(err)}` };
  }
}
