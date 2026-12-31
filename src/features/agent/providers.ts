import { AGENT_PROVIDER_NAMES, type AgentProvider } from '@/platform/agentNative';
import type { AgentConsent } from './types';

/**
 * How a provider confines the shell commands the user approves: `sandboxed` as the user's own switch says,
 * `workspace` with writes limited to the vault, the provider's own folder and the temporary folders, `unsandboxed` not at all.
 */
export type ProviderShell = 'sandboxed' | 'workspace' | 'unsandboxed';

export interface ProviderText {
  name: string;
  /** The program the user can set a path to. */
  command: string;
  install: string;
  url: string;
  /** Names suggested for the model field. */
  models: string[];
  /** A few letters for a place too narrow for the name. No two providers share them. */
  mark: string;
  /**
   * What keeps the file tools out of excluded and locked folders. Each read and write asks the app, whose policy
   * refuses an excluded path. With `rules` the program also gets deny rules when it starts, which cover searches of
   * a folder above one.
   */
  exclusions: 'policy' | 'rules';
  shell: ProviderShell;
  /** Reads files with shell commands, and without them only through the vault tools. */
  readsWithShell: boolean;
  /** A web search can open pages, which otherwise asks first. */
  searchOpensPages: boolean;
  /** Whether the app is asked before each use. Without it a switch turned off reaches only a process started later. */
  asksFirst: { shell: boolean; web: boolean };
}

const text = (id: AgentProvider, more: Omit<ProviderText, 'name'>): ProviderText => ({ name: AGENT_PROVIDER_NAMES[id], ...more });

export const PROVIDERS: Record<AgentProvider, ProviderText> = {
  claude: text('claude', { command: 'claude', install: 'Install Claude Code and run claude to sign in.', url: 'https://claude.com/claude-code', models: ['fable', 'opus', 'sonnet', 'haiku'], mark: 'C', exclusions: 'rules', shell: 'sandboxed', readsWithShell: false, searchOpensPages: false, asksFirst: { shell: true, web: true } }),
  codex: text('codex', { command: 'codex', install: 'Install the Codex CLI and run codex login.', url: 'https://github.com/openai/codex', models: [], mark: 'Cx', exclusions: 'policy', shell: 'unsandboxed', readsWithShell: true, searchOpensPages: true, asksFirst: { shell: true, web: false } }),
  'codex-api': text('codex-api', { command: 'codex', install: 'Install the Codex CLI and run codex login with CODEX_HOME set to ~/.codex-api.', url: 'https://github.com/openai/codex', models: [], mark: 'CxA', exclusions: 'policy', shell: 'unsandboxed', readsWithShell: true, searchOpensPages: true, asksFirst: { shell: true, web: false } }),
  grok: text('grok', { command: 'grok', install: 'Install the Grok CLI and run grok login.', url: 'https://docs.x.ai/build/overview', models: [], mark: 'G', exclusions: 'rules', shell: 'workspace', readsWithShell: false, searchOpensPages: false, asksFirst: { shell: true, web: false } }),
};

export const PROVIDER_IDS = Object.keys(PROVIDERS) as AgentProvider[];

/** Whether the shell commands of a provider cannot read excluded folders. `sandboxShell` is the user's switch. */
export const keepsShellOut = (provider: AgentProvider, sandboxShell: boolean): boolean => PROVIDERS[provider].shell === 'sandboxed' && sandboxShell;

/** One thing to know about a provider before choosing it. */
export interface ProviderFact {
  icon: string;
  text: string;
  /** It weakens the protection of something this vault has. */
  warn?: boolean;
}

export type FactContext = Pick<AgentConsent, 'allowShell' | 'sandboxShell'> & {
  /** Something in the vault is excluded or locked. */
  excluding: boolean;
};

const SHELL_VALUE: Record<ProviderShell, string> = {
  sandboxed: 'sandboxed',
  workspace: "run in the vault's sandbox",
  unsandboxed: 'run without a sandbox',
};

/** The two facts that matter most come first. */
export function providerFacts(provider: AgentProvider, { excluding, allowShell, sandboxShell }: FactContext): ProviderFact[] {
  const { shell, readsWithShell, searchOpensPages } = PROVIDERS[provider];
  const keptOut = keepsShellOut(provider, sandboxShell);
  const warn = !keptOut && excluding && allowShell;
  return [
    { icon: warn ? 'triangle-alert' : 'lock', text: `Excluded and locked folders: ${keptOut ? 'enforced' : 'enforced for file tools; shell commands ask every time'}`, warn },
    { icon: 'terminal', text: `Shell commands: ${SHELL_VALUE[shell === 'sandboxed' && !sandboxShell ? 'unsandboxed' : shell]}` },
    { icon: 'globe', text: `Web searches: ${searchOpensPages ? 'run and open pages without asking' : 'run without asking, and opening a page asks first'}` },
    ...(readsWithShell ? [{ icon: 'file-text', text: 'Reading files: through shell commands, or the vault tools while those are off' }] : []),
  ];
}
