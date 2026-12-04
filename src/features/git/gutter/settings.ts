import type { App } from '@/core/app';

/** The `git` entry of the app's free-form feature data (`app.settings.data('git')`, saved in `.tessera/settings.json`). */
export interface GitSettings {
  /** Change markers in the editor gutter. */
  gutter: boolean;
  /** The blame annotation for the cursor line. */
  blame: boolean;
}

export const GIT_SETTINGS_KEY = 'git';

export function gitSettings(app: App): GitSettings {
  const stored = app.settings.data<Partial<GitSettings>>(GIT_SETTINGS_KEY, {});
  return { gutter: stored.gutter ?? true, blame: stored.blame ?? false };
}

export function setGitSetting<K extends keyof GitSettings>(app: App, key: K, value: GitSettings[K]): void {
  const stored = app.settings.data<Partial<GitSettings>>(GIT_SETTINGS_KEY, {});
  app.settings.setData(GIT_SETTINGS_KEY, { ...stored, [key]: value });
}
