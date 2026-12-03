import type { App } from '@/core/app';
import { OBSIDIAN_DIR } from '../shared';

export const STATE_KEY = 'obsidianImport';

export interface ImportState {
  answered?: 'imported' | 'declined';
  at?: string;
}

export async function hasObsidianFolder(app: App): Promise<boolean> {
  try {
    return !!(await app.fs.stat(OBSIDIAN_DIR));
  } catch {
    return false;
  }
}

export function remember(app: App, answered: ImportState['answered']): void {
  app.settings.setData(STATE_KEY, { answered, at: new Date().toISOString() } satisfies ImportState);
}
