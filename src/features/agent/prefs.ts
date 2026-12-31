import { isAgentEffort, isAgentModel } from '@/platform/agentNative';
import { PROVIDER_IDS } from './providers';
import { DEFAULT_PREFS, type AgentPrefs, type AgentProvider } from './types';

const asObject = (value: unknown) => (value && typeof value === 'object' ? value : {}) as Record<string, unknown>;

/** The vault can come from someone else, so nothing read from its settings is trusted. */
export function parsePrefs(value: unknown): AgentPrefs {
  const { models, effort, saveTranscripts, transcriptFolder } = asObject(value);
  const names = asObject(models);
  const folder = typeof transcriptFolder === 'string' ? transcriptFolder.trim().replace(/\/+$/, '') : '';
  const safeFolder = !!folder && folder.length <= 500 && !folder.startsWith('/') && !folder.includes('\\') && !folder.split('/').some((p) => p === '..' || p === '.' || p.startsWith('.'));
  return {
    models: Object.fromEntries(PROVIDER_IDS.flatMap((id) => (isAgentModel(names[id]) ? [[id, names[id]]] : []))),
    effort: isAgentEffort(effort) ? effort : DEFAULT_PREFS.effort,
    saveTranscripts: typeof saveTranscripts === 'boolean' ? saveTranscripts : DEFAULT_PREFS.saveTranscripts,
    transcriptFolder: safeFolder ? folder : DEFAULT_PREFS.transcriptFolder,
  };
}

/** What to tell the user about stored values that `parsePrefs` replaces, since the agent runs without them. */
export function prefNotices(value: unknown, provider: AgentProvider): string[] {
  const { models, effort } = asObject(value);
  const model = asObject(models)[provider];
  const ignored = (v: unknown, valid: boolean) => v !== undefined && v !== null && v !== '' && !valid;
  return [
    ...(ignored(model, isAgentModel(model)) ? ["The model name in settings is not valid, so the provider's default is used."] : []),
    ...(ignored(effort, isAgentEffort(effort)) ? ["The effort in settings is not valid, so the provider's default is used."] : []),
  ];
}
