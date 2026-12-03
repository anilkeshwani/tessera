import { createMemo, createSignal, For, onCleanup, Show } from 'solid-js';
import type { App, Feature } from '@/core/app';
import { normalizePath, stem } from '@/core/path';
import { IconButton, SettingHeading, SettingRow, TextInput, Toggle } from '@/ui/primitives/controls';
import { dayjs, type Dayjs } from '../shared/dates';
import { createNoteAt, reportError } from '../shared/vaultUtils';
import { applyTemplate } from '../templates/applyTemplate';
import { adjacentDay, dailyNotePath, indexDailyNotes, monthGrid, parseDailyPath } from './dailyLogic';

const cfg = (app: App) => app.settings.store.dailyNotes;

interface CalendarPrefs {
  weekNumbers: boolean;
  weekStart: 'monday' | 'sunday';
}

const calendarPrefs = (app: App): CalendarPrefs => ({ weekNumbers: false, weekStart: 'monday', ...app.settings.data<Partial<CalendarPrefs>>('calendar', {}) });

async function readTemplate(app: App, template: string): Promise<string> {
  const t = normalizePath(template.trim());
  if (!t) return '';
  const path = app.vault.exists(t) ? t : app.vault.exists(`${t}.md`) ? `${t}.md` : null;
  if (!path) {
    app.ui.notice(`Daily note template "${t}" was not found. The note is empty.`, { kind: 'error' });
    return '';
  }
  return app.vault.read(path);
}

/** Opens the daily note for a date, creating it from the template when missing. */
export async function openDailyNote(app: App, date: Date | Dayjs = new Date()): Promise<void> {
  try {
    const c = cfg(app);
    const path = dailyNotePath(date, c);
    if (!app.vault.exists(path)) {
      const now = new Date();
      const tpl = await readTemplate(app, c.template);
      const t = app.settings.store.templates;
      const content = applyTemplate(tpl, { title: stem(path), now, date: dayjs(date).toDate(), dateFormat: t.dateFormat, timeFormat: t.timeFormat });
      await createNoteAt(app, path, content);
    }
    await app.workspace.openFile(path);
  } catch (err) {
    reportError(app, 'Could not open the daily note', err);
  }
}

function dailyIndex(app: App): Map<string, string> {
  return indexDailyNotes(app.vault.markdownFiles().map((f) => f.path), cfg(app));
}

/** Opens the existing daily note nearest to the active one (or today) in a direction. */
function openRelative(app: App, dir: -1 | 1): void {
  const active = app.workspace.activeFile();
  const from = (active && parseDailyPath(active, cfg(app))) || dayjs();
  const idx = dailyIndex(app);
  const key = adjacentDay(idx.keys(), from.format('YYYY-MM-DD'), dir);
  const path = key && idx.get(key);
  if (!path) {
    app.ui.notice(dir < 0 ? 'There is no earlier daily note' : 'There is no later daily note');
    return;
  }
  void app.workspace.openFile(path);
}

function Calendar(props: { app: App }) {
  const app = props.app;
  const [month, setMonth] = createSignal(dayjs().startOf('month'));
  const [version, setVersion] = createSignal(0);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const bump = () => {
    clearTimeout(timer);
    timer = setTimeout(() => setVersion((v) => v + 1), 250);
  };
  const offs = [app.vault.on('create', bump), app.vault.on('delete', bump), app.vault.on('rename', bump), app.settings.onChange(bump)];
  onCleanup(() => {
    clearTimeout(timer);
    offs.forEach((o) => o());
  });

  const prefs = createMemo(() => (version(), calendarPrefs(app)));
  const notes = createMemo(() => (version(), app.vault && dailyIndex(app)));
  const grid = createMemo(() => monthGrid(month(), prefs().weekStart === 'sunday' ? 0 : 1));
  const today = () => dayjs().format('YYYY-MM-DD');
  const activeKey = createMemo(() => {
    const f = app.workspace.activeFile();
    return f ? parseDailyPath(f, cfg(app))?.format('YYYY-MM-DD') ?? null : null;
  });
  const dow = () => (prefs().weekStart === 'sunday' ? ['S', 'M', 'T', 'W', 'T', 'F', 'S'] : ['M', 'T', 'W', 'T', 'F', 'S', 'S']);

  return (
    <div class="wf-cal">
      <div class="wf-cal-head">
        <button type="button" class="wf-cal-title" onClick={() => setMonth(dayjs().startOf('month'))} title="Go to this month">
          {month().format('MMMM YYYY')}
        </button>
        <IconButton icon="chevron-left" label="Previous month" onClick={() => setMonth((m) => m.subtract(1, 'month'))} />
        <IconButton icon="circle" label="Today" size={10} onClick={() => void openDailyNote(app)} />
        <IconButton icon="chevron-right" label="Next month" onClick={() => setMonth((m) => m.add(1, 'month'))} />
      </div>
      <div class="wf-cal-grid" classList={{ 'has-weeks': prefs().weekNumbers }} role="grid" aria-label={month().format('MMMM YYYY')}>
        <Show when={prefs().weekNumbers}>
          <span class="wf-cal-dow">W</span>
        </Show>
        <For each={dow()}>{(d) => <span class="wf-cal-dow">{d}</span>}</For>
        <For each={grid()}>
          {(week) => (
            <>
              <Show when={prefs().weekNumbers}>
                <span class="wf-cal-week">{week.weekNumber}</span>
              </Show>
              <For each={week.days}>
                {(cell) => (
                  <button
                    type="button"
                    class="wf-cal-day"
                    classList={{ 'is-outside': !cell.inMonth, 'is-today': cell.key === today(), 'is-active': cell.key === activeKey(), 'has-note': notes().has(cell.key) }}
                    aria-label={cell.date.format('dddd, MMMM D, YYYY') + (notes().has(cell.key) ? ', has a note' : '')}
                    onClick={() => void openDailyNote(app, cell.date)}
                  >
                    <span>{cell.date.date()}</span>
                    <i class="wf-cal-dot" />
                  </button>
                )}
              </For>
            </>
          )}
        </For>
      </div>
    </div>
  );
}

function DailySettings(props: { app: App }) {
  const app = props.app;
  const s = app.settings;
  const prefs = () => calendarPrefs(app);
  const setPrefs = (patch: Partial<CalendarPrefs>) => s.setData('calendar', { ...prefs(), ...patch });
  const preview = () => {
    try {
      return dailyNotePath(new Date(), cfg(app));
    } catch {
      return 'Invalid format';
    }
  };
  return (
    <div class="settings-tab">
      <SettingRow
        name="Date format"
        description={
          <>
            Moment-style tokens. Use "/" to nest folders, for example YYYY/MM/YYYY-MM-DD. Today's note: <code class="wf-preview">{preview()}</code>
          </>
        }
      >
        <TextInput value={cfg(app).format} placeholder="YYYY-MM-DD" onChange={(v) => s.set('dailyNotes', 'format', v.trim())} live />
      </SettingRow>
      <SettingRow name="New file location" description="Folder for new daily notes.">
        <TextInput value={cfg(app).folder} placeholder="Example: Daily" onChange={(v) => s.set('dailyNotes', 'folder', v.replace(/^\/+|\/+$/g, ''))} />
      </SettingRow>
      <SettingRow name="Template file" description="Note whose text fills a new daily note. Supports {{title}}, {{date}} and {{time}}.">
        <TextInput value={cfg(app).template} placeholder="Example: Templates/Daily" onChange={(v) => s.set('dailyNotes', 'template', v.trim())} />
      </SettingRow>
      <SettingRow name="Open daily note on startup">
        <Toggle value={cfg(app).openOnStartup} onChange={(v) => s.set('dailyNotes', 'openOnStartup', v)} label="Open daily note on startup" />
      </SettingRow>
      <SettingHeading>Calendar</SettingHeading>
      <SettingRow name="Show week numbers">
        <Toggle value={prefs().weekNumbers} onChange={(v) => setPrefs({ weekNumbers: v })} label="Show week numbers" />
      </SettingRow>
      <SettingRow name="Week starts on">
        <select class="select" value={prefs().weekStart} onChange={(e) => setPrefs({ weekStart: e.currentTarget.value as CalendarPrefs['weekStart'] })} aria-label="Week starts on">
          <option value="monday">Monday</option>
          <option value="sunday">Sunday</option>
        </select>
      </SettingRow>
    </div>
  );
}

export const dailyNotesFeature: Feature = {
  id: 'daily-notes',
  name: 'Daily notes',
  description: 'Opens or creates a note for today, with a calendar to jump between days.',
  defaultOn: true,
  setup(app) {
    const offs: (() => void)[] = [];
    const cmd = (id: string, name: string, run: () => void, icon = 'calendar') => offs.push(app.commands.register({ id: `daily-notes:${id}`, name: `Daily notes: ${name}`, icon, run }));
    cmd('open-today', "Open today's daily note", () => void openDailyNote(app));
    cmd('open-yesterday', "Open yesterday's daily note", () => void openDailyNote(app, dayjs().subtract(1, 'day')), 'arrow-left');
    cmd('open-tomorrow', "Open tomorrow's daily note", () => void openDailyNote(app, dayjs().add(1, 'day')), 'arrow-right');
    cmd('open-previous', 'Open previous daily note', () => openRelative(app, -1), 'chevron-left');
    cmd('open-next', 'Open next daily note', () => openRelative(app, 1), 'chevron-right');
    offs.push(
      app.workspace.registerRibbonAction({ id: 'daily-notes:open', title: "Open today's daily note", icon: 'calendar', order: 20, onClick: () => void openDailyNote(app) }),
      app.workspace.registerPane({ id: 'calendar', title: 'Calendar', icon: 'calendar-days', side: 'right', order: 30, component: () => <Calendar app={app} /> }),
      app.workspace.registerSettingsTab({ id: 'daily-notes', title: 'Daily notes', icon: 'calendar', section: 'features', order: 10, component: () => <DailySettings app={app} /> }),
    );
    if (cfg(app).openOnStartup) {
      let cancelled = false;
      void app.metadata.ready.then(() => {
        setTimeout(() => {
          if (!cancelled) void openDailyNote(app);
        }, 600);
      });
      offs.push(() => void (cancelled = true));
    }
    return () => offs.reverse().forEach((o) => o());
  },
};
