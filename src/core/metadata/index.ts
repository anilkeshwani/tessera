import type { SettingsStore } from '../settings';
import type { Vault } from '../vault';
import type { MetadataCache } from './types';

export function createMetadataCache(_vault: Vault, _settings: SettingsStore): MetadataCache {
  throw new Error('not implemented');
}
