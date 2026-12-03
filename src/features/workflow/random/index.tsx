import type { App, Feature } from '@/core/app';

function openRandomNote(app: App): void {
  const active = app.workspace.activeFile();
  const excluded = app.settings.store.files.excluded.filter(Boolean).map((x) => x.replace(/\/$/, ''));
  const notes = app.vault.markdownFiles().filter((f) => !excluded.some((x) => f.path === x || f.path.startsWith(x + '/')));
  const pool = notes.filter((f) => f.path !== active);
  if (!pool.length) {
    app.ui.notice(notes.length ? 'The active note is the only note in the vault.' : 'There are no notes to open.');
    return;
  }
  const pick = pool[Math.floor(Math.random() * pool.length)];
  void app.workspace.openFile(pick.path);
}

export const randomNoteFeature: Feature = {
  id: 'random-note',
  name: 'Random note',
  description: 'Opens a random note from the vault.',
  defaultOn: true,
  setup(app) {
    const offs = [
      app.commands.register({ id: 'random-note:open', name: 'Random note: Open random note', icon: 'dices', run: () => openRandomNote(app) }),
      app.workspace.registerRibbonAction({ id: 'random-note:open', title: 'Open random note', icon: 'dices', order: 60, onClick: () => openRandomNote(app) }),
    ];
    return () => offs.forEach((o) => o());
  },
};
