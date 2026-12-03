import type { App, Feature } from '@/core/app';
import { lazyTab } from '../lazyTab';
import { OBSIDIAN_DIR } from '../shared';

const STATE_KEY = 'obsidianImport';

// The mapping, summary dialog and bookmark merge load only when an import runs.
const run = () => import('./run');

async function hasObsidianFolder(app: App): Promise<boolean> {
  try {
    return !!(await app.fs.stat(OBSIDIAN_DIR));
  } catch {
    return false;
  }
}

export async function runImportCommand(app: App): Promise<void> {
  return (await run()).runImportCommand(app);
}

/** Asks once, shortly after the vault opens, when `.obsidian/` exists and the question was never answered. */
async function promptOnce(app: App, cancelled: () => boolean): Promise<void> {
  if (app.settings.data<{ answered?: string }>(STATE_KEY, {}).answered) return;
  if (!(await hasObsidianFolder(app)) || cancelled()) return;
  const ui = app.ui as App['ui'] & { hasModal?: () => boolean };
  // Wait for any open dialog instead of stacking on it.
  for (let i = 0; i < 20 && ui.hasModal?.(); i++) await new Promise((r) => setTimeout(r, 500));
  if (cancelled()) return;
  const yes = await ui.confirm({
    title: 'Import Obsidian settings?',
    message: 'This vault has an .obsidian folder. Tessera can copy matching settings (theme, snippets, daily notes, templates, link and attachment options, hotkeys and bookmarks). It does not change the .obsidian folder. You can also do this later from Settings, Import from Obsidian.',
    confirmLabel: 'Import',
  });
  if (cancelled()) return;
  if (!yes) return (await run()).remember(app, 'declined');
  await runImportCommand(app);
}

export const obsidianImportFeature: Feature = {
  id: 'obsidian-import',
  name: 'Obsidian settings import',
  description: 'Imports documented settings from the .obsidian folder, once.',
  core: true,
  setup(app) {
    let off = false;
    const offs = [
      app.workspace.registerSettingsTab({ id: 'obsidian-import', title: 'Import from Obsidian', icon: 'import', order: 34, section: 'options', component: lazyTab(app, () => import('./ImportTab')) }),
      app.commands.register({ id: 'obsidian-import:run', name: 'Import settings from Obsidian', icon: 'import', run: () => runImportCommand(app) }),
    ];
    const timer = setTimeout(() => void promptOnce(app, () => off).catch((err) => console.warn('Obsidian import prompt failed', err)), 2500);
    return () => {
      off = true;
      clearTimeout(timer);
      offs.forEach((o) => o());
    };
  },
};

