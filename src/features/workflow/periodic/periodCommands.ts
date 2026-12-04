import type { App } from '@/core/app';
import { PERIOD_LABEL } from './config';
import { adjacentNote, currentStart, ensureEnabled, openPeriodNote } from './periodNotes';
import type { PeriodKind } from './periodDates';

/** Weekly, monthly, quarterly and yearly commands. Their stubs are generated in `features/lazyFeatures.ts`. */
export function registerPeriodCommands(app: App): (() => void)[] {
  const offs: (() => void)[] = [];
  for (const kind of ['week', 'month', 'quarter', 'year'] as PeriodKind[]) {
    const { adjective } = PERIOD_LABEL[kind];
    const lower = adjective.toLowerCase();
    const cmd = (id: string, name: string, icon: string, run: () => void) =>
      offs.push(app.commands.register({ id: `daily-notes:open-${id}-${kind}`, name: `${adjective} notes: Open ${name}`, icon, run: () => void (ensureEnabled(app, kind) && run()) }));
    cmd('this', `this ${kind}'s note`, 'calendar', () => void openPeriodNote(app, kind, currentStart(app, kind)));
    for (const [dir, word, icon] of [[-1, 'previous', 'chevron-left'], [1, 'next', 'chevron-right']] as const) {
      cmd(word, `${word} ${lower} note`, icon, () => {
        const path = adjacentNote(app, kind, dir);
        if (path) void app.workspace.openFile(path);
        else app.ui.notice(`There is no ${dir < 0 ? 'earlier' : 'later'} ${lower} note`);
      });
    }
  }
  return offs;
}
