import type { App, Feature } from '@/core/app';
import { CalendarPane } from '@/features/panes/calendar/CalendarPane';
import { dayjs, type Dayjs } from '../shared/dates';
import { dayFromDate } from '../periodic/periodDates';
import { registerPeriodCommands } from '../periodic/periodCommands';
import { adjacentNote, ensureEnabled, openPeriodNote } from '../periodic/periodNotes';
import { acquireIndex } from '../periodic/periodicIndex';
import { periodConfig } from '../periodic/config';
import { PeriodicSettings } from '../periodic/PeriodicSettings';

/** Opens the daily note for a date, creating it from the template when missing. */
export async function openDailyNote(app: App, date: Date | Dayjs = new Date()): Promise<void> {
  await openPeriodNote(app, 'day', dayFromDate(dayjs(date).toDate()));
}

/** Opens the existing daily note nearest to the active one (or today) in a direction. */
function openRelative(app: App, dir: -1 | 1): void {
  const path = adjacentNote(app, 'day', dir);
  if (!path) {
    app.ui.notice(dir < 0 ? 'There is no earlier daily note' : 'There is no later daily note');
    return;
  }
  void app.workspace.openFile(path);
}

export const dailyNotesFeature: Feature = {
  id: 'daily-notes',
  name: 'Periodic notes',
  description: 'Daily, weekly, monthly, quarterly and yearly notes, with a calendar.',
  defaultOn: true,
  setup(app) {
    const offs: (() => void)[] = [];
    // The commands share the calendar's index once one of them runs, so later lookups cost nothing.
    let held: (() => void) | null = null;
    const hold = () => {
      if (!held) held = acquireIndex(app).release;
    };
    const cmd = (id: string, name: string, run: () => void, icon = 'calendar') =>
      offs.push(app.commands.register({ id: `daily-notes:${id}`, name: `Daily notes: ${name}`, icon, run: () => {
        hold();
        if (ensureEnabled(app, 'day')) run();
      } }));
    cmd('open-today', "Open today's daily note", () => void openDailyNote(app));
    cmd('open-yesterday', "Open yesterday's daily note", () => void openDailyNote(app, dayjs().subtract(1, 'day')), 'arrow-left');
    cmd('open-tomorrow', "Open tomorrow's daily note", () => void openDailyNote(app, dayjs().add(1, 'day')), 'arrow-right');
    cmd('open-previous', 'Open previous daily note', () => openRelative(app, -1), 'chevron-left');
    cmd('open-next', 'Open next daily note', () => openRelative(app, 1), 'chevron-right');
    offs.push(
      ...registerPeriodCommands(app),
      app.workspace.registerRibbonAction({ id: 'daily-notes:open', title: "Open today's daily note", icon: 'calendar', order: 20, onClick: () => void openDailyNote(app) }),
      app.workspace.registerPane({ id: 'calendar', title: 'Calendar', icon: 'calendar-days', side: 'right', order: 30, component: () => <CalendarPane app={app} /> }),
      app.workspace.registerSettingsTab({ id: 'daily-notes', title: 'Periodic notes', icon: 'calendar', section: 'features', order: 10, component: () => <PeriodicSettings app={app} /> }),
    );
    // Silent when daily notes are off: a notice at every launch would only nag.
    if (app.settings.store.dailyNotes.openOnStartup && periodConfig(app, 'day').enabled) {
      let cancelled = false;
      void app.metadata.ready.then(() => {
        setTimeout(() => {
          if (!cancelled) void openDailyNote(app);
        }, 600);
      });
      offs.push(() => void (cancelled = true));
    }
    offs.push(() => held?.());
    return () => offs.reverse().forEach((o) => o());
  },
};
