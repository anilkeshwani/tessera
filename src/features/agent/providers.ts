import { AGENT_PROVIDER_NAMES, type AgentProvider } from '@/platform/agentNative';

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
  shell: ProviderShell;
  /** Whether the app is asked before each use. Without it a switch turned off reaches only a process started later. */
  asksFirst: { shell: boolean; web: boolean };
}

const text = (id: AgentProvider, more: Omit<ProviderText, 'name'>): ProviderText => ({ name: AGENT_PROVIDER_NAMES[id], ...more });

export const PROVIDERS: Record<AgentProvider, ProviderText> = {
  claude: text('claude', { command: 'claude', install: 'Install Claude Code and run claude to sign in.', url: 'https://claude.com/claude-code', models: ['fable', 'opus', 'sonnet', 'haiku'], shell: 'sandboxed', asksFirst: { shell: true, web: true } }),
  codex: text('codex', { command: 'codex', install: 'Install the Codex CLI and run codex login.', url: 'https://github.com/openai/codex', models: [], shell: 'unsandboxed', asksFirst: { shell: true, web: false } }),
  'codex-api': text('codex-api', { command: 'codex', install: 'Install the Codex CLI and run codex login with CODEX_HOME set to ~/.codex-api.', url: 'https://github.com/openai/codex', models: [], shell: 'unsandboxed', asksFirst: { shell: true, web: false } }),
  grok: text('grok', { command: 'grok', install: 'Install the Grok CLI and run grok login.', url: 'https://docs.x.ai/build/overview', models: [], shell: 'workspace', asksFirst: { shell: true, web: false } }),
};

export const PROVIDER_IDS = Object.keys(PROVIDERS) as AgentProvider[];
