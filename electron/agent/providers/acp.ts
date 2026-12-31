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

/** The deny rules hold inside Grok, whatever the app answers. */
export function grokArgs({ opts }: Pick<ProviderContext, 'opts'>): string[] {
  const shell = usesShell(opts);
  const deny = [...(shell ? [] : ['Bash']), ...(opts.readOnly ? ['Edit'] : []), ...(opts.allowWeb ? [] : ['WebFetch', 'WebSearch'])];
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

async function prepareHome(home: string): Promise<void> {
  const file = path.join(home, 'config.toml');
  const config = grokConfig(home);
  await fs.promises.mkdir(home, { recursive: true, mode: 0o700 });
  if ((await fs.promises.readFile(file, 'utf8').catch(() => null)) === config) return;
  // Renamed into place, because another conversation's Grok can be reading it.
  const fresh = `${file}.${process.pid}.${Date.now()}`;
  await fs.promises.writeFile(fresh, config, { mode: 0o600 });
  await fs.promises.rename(fresh, file);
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
      await prepareHome(home);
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
