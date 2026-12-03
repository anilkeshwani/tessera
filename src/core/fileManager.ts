import type { App } from './app';
import type { FileManager } from './files';

export function createFileManager(_app: Pick<App, 'vault' | 'metadata' | 'settings' | 'ui'>): FileManager {
  throw new Error('not implemented');
}
