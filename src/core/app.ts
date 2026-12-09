import type { CommandRegistry } from './commands';
import type { FileManager } from './files';
import type { VaultFS } from './fs/VaultFS';
import type { MetadataCache } from './metadata/types';
import type { SearchEngine } from './search/types';
import type { SettingsStore } from './settings';
import type { Vault } from './vault';
import type { Platform } from '@/platform/platform';
import type { UiApi, Workspace } from '@/ui/api';
import type { DisplayTitles } from './displayTitles';

/** The single object features receive. One per open vault. */
export interface App {
  fs: VaultFS;
  vault: Vault;
  metadata: MetadataCache;
  search: SearchEngine;
  files: FileManager;
  commands: CommandRegistry;
  settings: SettingsStore;
  workspace: Workspace;
  ui: UiApi;
  platform: Platform;
  titles?: { get(): DisplayTitles | undefined; set(titles: DisplayTitles | undefined): void };
}

/**
 * A self-contained unit of functionality (file explorer, graph, daily notes). `setup` registers
 * views, panes, commands and settings tabs, and returns a teardown function.
 * Features listed with `defaultOn: false` start disabled until the user enables them.
 */
export interface Feature {
  id: string;
  name: string;
  /** Features that can be turned off get their Features settings text from `src/features/featureDescriptions.ts`. */
  description?: string;
  /** Core features cannot be turned off. */
  core?: boolean;
  defaultOn?: boolean;
  setup(app: App): void | (() => void);
}
