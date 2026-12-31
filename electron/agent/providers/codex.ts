import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createCodexTranslator, shellOff } from './codex_translator';
import type { ProviderContext, ProviderDefinition } from './types';

/**
 * Codex features that add tools or run programs outside the app's permission requests. They are set as
 * `features.<name>` because an unknown name is only a warning there, while `--disable` refuses to start.
 */
const FEATURES_OFF = [
  'hooks',
  'plugins',
  'remote_plugin',
  'apps',
  'multi_agent',
  'multi_agent_v2',
  'multi_agent_v2_dynamic_tools',
  'runtime_agent_instances',
  'agent_message_board',
  'agent_message_board_mcp',
  'wake_on_agent_messages',
  'browser_use',
  'browser_use_external',
  'computer_use',
  'image_generation',
  'view_image',
  'goals',
  'memories',
  'tool_suggest',
  'skill_search',
  'skill_mcp_dependency_install',
];

/** Without these the model has no tool that runs a command, so nothing depends on Codex asking first. */
const SHELL_FEATURES = ['shell_tool', 'unified_exec'];

/** Paths are written as TOML strings, for which JSON's escapes are valid. */
function untrusted(folders: string[]): string {
  const entries = [...new Set(folders)].map((f) => `${JSON.stringify(f)}={trust_level="untrusted"}`);
  return `projects={${entries.join(',')}}`;
}

export function codexArgs({ opts, vaultRoot, realRoot }: ProviderContext): string[] {
  const overrides = [
    // An untrusted folder's `.codex` loses its config, MCP servers, hooks and command rules.
    untrusted([realRoot, vaultRoot]),
    // Otherwise Codex also reads `.codex` folders between the vault and an enclosing git repository.
    'project_root_markers=[]',
    // The user's config can route approvals to Codex's own reviewer model.
    'approvals_reviewer="user"',
    'notify=[]',
    // The model catalog gives most models agent tools whatever the feature flags say.
    'agents.enabled=false',
    'skills.include_instructions=false',
    ...[...FEATURES_OFF, ...(shellOff(opts) ? SHELL_FEATURES : [])].map((name) => `features.${name}=false`),
  ];
  if (!opts.allowWeb) overrides.push('web_search="disabled"');
  return ['app-server', ...overrides.flatMap((o) => ['-c', o])];
}

const MAX_RULE_FILES = 200;
const MAX_RULE_BYTES = 1024 * 1024;

/**
 * Whether a rules file can let a command run unasked. A rule without a decision allows, so every rule
 * call needs a literal `prompt` or `forbidden` of its own; a decision worked out in code counts as one that allows.
 */
export function allowsCommands(source: string): boolean {
  const code = source.replace(/#[^\n]*|"""[^]*?"""|'''[^]*?'''|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'/g, (token) =>
    token.startsWith('#') ? '' : /^(["'])(?:prompt|forbidden)\1$/.test(token) ? '"asks"' : '""');
  const rules = code.match(/\b(?:prefix_rule|network_rule)\b/g)?.length ?? 0;
  return rules > (code.match(/\bdecision\s*=\s*"asks"/g)?.length ?? 0);
}

/** Codex runs a command that such a rule matches without an approval request, so the app's policy never sees it. */
function rulesAllow(folder: string): boolean {
  let names: string[];
  try {
    names = fs.readdirSync(folder);
  } catch (err) {
    return !['ENOENT', 'ENOTDIR'].includes((err as NodeJS.ErrnoException).code ?? '');
  }
  if (names.length > MAX_RULE_FILES) return true;
  return names.some((name) => {
    const file = path.join(folder, name);
    try {
      const st = fs.statSync(file);
      if (st.isDirectory()) return false;
      // Reading a pipe or device could block the app.
      return !st.isFile() || st.size > MAX_RULE_BYTES || allowsCommands(fs.readFileSync(file, 'utf8'));
    } catch {
      return true;
    }
  });
}

const expandHome = (folder: string) => folder.replace(/^~(?=\/|$)/, () => os.homedir());

/** Why Codex cannot be used with the command rules of its home folder. */
function ruleProblem(home: string | undefined, env: NodeJS.ProcessEnv, cwd?: string): string | undefined {
  const codexHome = home ? expandHome(home) : env.CODEX_HOME || path.join(env.HOME || os.homedir(), '.codex');
  const folder = path.join(cwd ? path.resolve(cwd, codexHome) : codexHome, 'rules');
  return rulesAllow(folder) ? `Codex has command rules in ${folder} that let commands run without asking. Remove the allow rules to use Codex here.` : undefined;
}

/** `home` is the folder of a separate Codex setup, with its own login and config. */
export function codexProvider(home?: string): ProviderDefinition {
  return {
    commands: ['codex'],
    fallbacks: ['~/.local/bin', '/opt/homebrew/bin', '/usr/local/bin'],
    versionArgs: ['--version'],
    protectsExclusions: false,
    unavailable: () => ruleProblem(home, process.env),
    launch: (ctx) => {
      // Only here is the login shell's environment known, whose CODEX_HOME can differ from the app's.
      const problem = ruleProblem(home, ctx.env ?? process.env, ctx.vaultRoot);
      if (problem) throw new Error(problem);
      return {
        args: codexArgs(ctx),
        ...(home ? { env: { CODEX_HOME: expandHome(home) } } : {}),
        translator: (io) => createCodexTranslator(io, ctx),
      };
    },
  };
}
