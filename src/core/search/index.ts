import type { MetadataCache } from '../metadata/types';
import type { SettingsStore } from '../settings';
import type { Vault } from '../vault';
import type { SearchEngine } from './types';

export function createSearchEngine(_vault: Vault, _metadata: MetadataCache, _settings: SettingsStore): SearchEngine {
  throw new Error('not implemented');
}
