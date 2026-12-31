import os from 'node:os';
import path from 'node:path';
import type { AgentProvider } from '../../../src/platform/agentNative';
import { isFile } from '../cli';
import { grokProvider } from './grok';
import { claudeProvider } from './claude';
import { codexProvider } from './codex';
import type { ProviderDefinition } from './types';

/** The Codex CLI with a login of its own, which must exist: Codex would otherwise start without one. */
export function codexApiProvider(home = path.join(os.homedir(), '.codex-api')): ProviderDefinition {
  const base = codexProvider(home);
  return {
    ...base,
    unavailable: () => (isFile(path.join(home, 'auth.json')) ? base.unavailable?.() : 'Set up codex-api first: ~/.codex-api/auth.json is missing.'),
  };
}

export const providers: Record<AgentProvider, ProviderDefinition> = {
  claude: claudeProvider(),
  codex: codexProvider(),
  'codex-api': codexApiProvider(),
  grok: grokProvider(),
};
