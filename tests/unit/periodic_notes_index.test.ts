import { budgetMs } from '../timingBudget';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { App } from '@/core/app';
import type { Settings } from '@/core/settings';
import type { VaultEntry } from '@/core/vault';
import { dailyNotePath, parseDailyPath } from '@/features/workflow/daily/dailyLogic';
import { checkFormat } from '@/features/workflow/periodic/periodFormat';
import { readPeriodConfig, naming, parsePeriodPath, periodNotePath } from '@/features/workflow/periodic/config';
import { dayFromDate, dayKey, ISO_WEEKS, parseDayKey } from '@/features/workflow/periodic/periodDates';
import { PeriodicIndex, REMATCH_DELAY } from '@/features/workflow/periodic/periodicIndex';
import { expandPeriodTemplate } from '@/features/workflow/periodic/periodTemplate';

const D = (k: string) => parseDayKey(k)!;
const at = (k: string, h = 12) => new Date(`${k}T${String(h).padStart(2, '0')}:00:00`).getTime();

type Events = 'create' | 'delete' | 'rename' | 'modify' | 'loaded';

/** Just enough of the app for the index: an in-memory file list with events and a settings store. */
function fakeApp(paths: Record<string, string> = {}, settings: Partial<Settings> = {}) {
  const entries = new Map<string, VaultEntry>();
  const listeners = new Map<Events, Set<(...a: any[]) => void>>();
  const settingsListeners = new Set<() => void>();
  const entry = (path: string, ctime: number, mtime = ctime): VaultEntry => {
    const name = path.split('/').pop()!;
    const ext = name.includes('.') ? name.split('.').pop()!.toLowerCase() : '';
    return { path, name, stem: name.replace(/\.[^.]+$/, ''), ext, isFolder: false, stat: { type: 'file', size: 1, ctime, mtime } };
  };
  for (const [p, day] of Object.entries(paths)) entries.set(p, entry(p, at(day)));
  const emit = (n: Events, ...a: unknown[]) => listeners.get(n)?.forEach((fn) => fn(...a));
  const store = { dailyNotes: { format: 'YYYY-MM-DD', folder: '', template: '', openOnStartup: false }, data: {} as Record<string, unknown>, ...settings } as Settings;
  const app = {
    vault: {
      all: () => entries.values(),
      get: (p: string) => entries.get(p),
      on: (n: Events, fn: (...a: any[]) => void) => {
        if (!listeners.has(n)) listeners.set(n, new Set());
        listeners.get(n)!.add(fn);
        return () => listeners.get(n)!.delete(fn);
      },
    },
    settings: {
      store,
      data: <T,>(k: string, f: T) => (store.data[k] as T | undefined) ?? f,
      onChange: (fn: () => void) => (settingsListeners.add(fn), () => settingsListeners.delete(fn)),
    },
  } as unknown as App;
  return {
    app,
    create(path: string, day: string) {
      const e = entry(path, at(day));
      entries.set(path, e);
      emit('create', e);
    },
    remove(path: string) {
      const e = entries.get(path)!;
      entries.delete(path);
      emit('delete', e);
    },
    rename(from: string, to: string) {
      const e = { ...entries.get(from)!, path: to, name: to.split('/').pop()! };
      entries.delete(from);
      entries.set(to, e);
      emit('rename', e, from);
    },
    modify(path: string, day: string, hour = 12) {
      const e = entries.get(path)!;
      e.stat = { ...e.stat, mtime: at(day, hour) };
      emit('modify', e);
    },
    change(patch: Partial<Settings>) {
      Object.assign(store, patch);
      settingsListeners.forEach((fn) => fn());
    },
  };
}

const notes = (idx: PeriodicIndex, kind: Parameters<PeriodicIndex['starts']>[0]) => [...idx.starts(kind)].sort((a, b) => a - b).map((s) => `${dayKey(s)} ${idx.noteFor(kind, s)}`);

describe('finding existing notes', () => {
  it('finds daily notes written by the old daily notes code, for every common format', () => {
    const date = new Date(2026, 11, 4);
    for (const format of ['YYYY-MM-DD', 'YYYY/MM/YYYY-MM-DD', 'YYYY-MM-DD dddd', 'DD.MM.YYYY', 'MMMM D, YYYY', 'YYYY/MM-MMMM/YYYY-MM-DD-dddd', '[Daily] YYYYMMDD', 'gggg-[W]ww-d']) {
      const cfg = { folder: 'Journal', format };
      const path = dailyNotePath(date, cfg);
      expect(parseDailyPath(path, cfg)?.format('YYYY-MM-DD'), format).toBe('2026-12-04');
      expect(parsePeriodPath(naming(readPeriodConfig({ dailyNotes: { ...cfg, template: '', openOnStartup: false } }, 'day'), ISO_WEEKS), path), format).toBe(D('2026-12-04'));
    }
  });

  it('keeps reading daily formats with time tokens through dayjs', () => {
    const cfg = { folder: '', format: 'YYYY-MM-DD HHmm' };
    expect(dailyNotePath(new Date(2026, 11, 4), cfg)).toBe('2026-12-04 0000.md');
    expect(parseDailyPath('2026-12-04 0000.md', cfg)?.format('YYYY-MM-DD')).toBe('2026-12-04');
    const { app } = fakeApp({ '2026-12-04 0000.md': '2026-12-04' }, { dailyNotes: { ...cfg, template: '', openOnStartup: false } });
    expect(notes(new PeriodicIndex(app), 'day')).toEqual(['2026-12-04 2026-12-04 0000.md']);
  });

  it('indexes every period in its folder and ignores everything else', () => {
    const { app } = fakeApp(
      {
        'Daily/2026-12-01.md': '2026-12-01',
        'Daily/2026-12-03.md': '2026-12-03',
        'Daily/readme.md': '2026-12-03',
        'Daily/2026-12-03.canvas': '2026-12-03',
        '2026-12-05.md': '2026-12-05',
        'Weekly/2026-W49.md': '2026-12-01',
        'Weekly/2026-W54.md': '2026-12-01',
        'Monthly/2026-12.md': '2026-12-01',
        '2026-Q4.md': '2026-10-01',
        '2026.md': '2026-01-01',
      },
      { dailyNotes: { format: '', folder: 'Daily', template: '', openOnStartup: false }, periodicNotes: { weekly: { folder: 'Weekly' }, monthly: { folder: 'Monthly' } } },
    );
    const idx = new PeriodicIndex(app);
    expect(notes(idx, 'day')).toEqual(['2026-12-01 Daily/2026-12-01.md', '2026-12-03 Daily/2026-12-03.md']);
    expect(notes(idx, 'week')).toEqual(['2026-11-30 Weekly/2026-W49.md']);
    expect(notes(idx, 'month')).toEqual(['2026-12-01 Monthly/2026-12.md']);
    expect(notes(idx, 'quarter')).toEqual(['2026-10-01 2026-Q4.md']);
    expect(notes(idx, 'year')).toEqual(['2026-01-01 2026.md']);
    expect(idx.refsOf('Weekly/2026-W49.md')).toEqual([{ kind: 'week', start: D('2026-11-30') }]);
  });

  it('follows creates, deletes, renames and edits', () => {
    const f = fakeApp({ '2026-12-01.md': '2026-12-01', 'Other.md': '2026-12-01' });
    const idx = new PeriodicIndex(f.app);
    f.create('2026-12-02.md', '2026-12-02');
    f.remove('2026-12-01.md');
    f.rename('Other.md', '2026-12-09.md');
    expect(notes(idx, 'day')).toEqual(['2026-12-02 2026-12-02.md', '2026-12-09 2026-12-09.md']);
    f.rename('2026-12-09.md', 'Archive.md');
    expect(notes(idx, 'day')).toEqual(['2026-12-02 2026-12-02.md']);
    expect(idx.touchedOn(dayFromDate(new Date(at('2026-12-01'))))).toEqual(['Archive.md']);
    f.modify('Archive.md', '2026-12-04');
    expect(idx.touchedOn(D('2026-12-04'))).toEqual(['Archive.md']);
    // Created on the 1st, last edited on the 4th: listed on both days.
    expect(idx.touchedOn(D('2026-12-01'))).toEqual(['Archive.md']);
  });

  it('looks in the new place when the folder, format or week start changes, without touching files', () => {
    const f = fakeApp({ 'Daily/2026-12-01.md': '2026-12-01', 'Logs/01.12.2026.md': '2026-12-01', '2026-W49.md': '2026-12-01' }, { dailyNotes: { format: '', folder: 'Daily', template: '', openOnStartup: false } });
    const idx = new PeriodicIndex(f.app);
    expect(notes(idx, 'day')).toEqual(['2026-12-01 Daily/2026-12-01.md']);
    f.change({ dailyNotes: { format: 'DD.MM.YYYY', folder: 'Logs', template: '', openOnStartup: false } });
    idx.settle();
    expect(notes(idx, 'day')).toEqual(['2026-12-01 Logs/01.12.2026.md']);
    expect(notes(idx, 'week')).toEqual(['2026-11-30 2026-W49.md']);
    f.change({ data: { calendar: { weekStart: 'sunday' } } });
    idx.settle();
    expect(notes(idx, 'week')).toEqual(['2026-11-29 2026-W49.md']);
    f.change({ periodicNotes: { weekly: { enabled: false } } });
    idx.settle();
    expect(notes(idx, 'week')).toEqual([]);
  });

  it('keeps every note of a period, so removing one leaves the other', () => {
    const settings = { dailyNotes: { format: 'YYYY-MM-DD HHmm', folder: '', template: '', openOnStartup: false } };
    const f = fakeApp({ '2026-12-04 0930.md': '2026-12-04', '2026-12-04 0000.md': '2026-12-04' }, settings);
    const idx = new PeriodicIndex(f.app);
    // The canonical name (midnight) wins while both exist.
    expect(idx.canonicalPath('day', D('2026-12-04'))).toBe('2026-12-04 0000.md');
    expect(idx.noteFor('day', D('2026-12-04'))).toBe('2026-12-04 0000.md');
    f.remove('2026-12-04 0000.md');
    expect(idx.noteFor('day', D('2026-12-04'))).toBe('2026-12-04 0930.md');
    f.rename('2026-12-04 0930.md', 'Archive.md');
    expect(idx.noteFor('day', D('2026-12-04'))).toBeUndefined();
    f.create('2026-12-04 0000.md', '2026-12-04');
    f.create('2026-12-04 1200.md', '2026-12-04');
    f.rename('2026-12-04 0000.md', 'Moved.md');
    expect(idx.noteFor('day', D('2026-12-04'))).toBe('2026-12-04 1200.md');
  });

  describe('settings changes', () => {
    afterEach(() => vi.useRealTimers());
    it('rematch once after a burst of format keystrokes, or at once on settle', () => {
      vi.useFakeTimers();
      const f = fakeApp({ 'W/2026-W49.md': '2026-12-01', 'W/2026 week 49.md': '2026-12-01' });
      const idx = new PeriodicIndex(f.app);
      const scans = idx.scans;
      for (const format of ['g', 'gg', 'ggg', 'gggg', 'gggg [week] ww']) f.change({ periodicNotes: { weekly: { folder: 'W', format } } });
      expect(idx.scans).toBe(scans);
      vi.advanceTimersByTime(REMATCH_DELAY + 1);
      expect(idx.scans).toBe(scans + 1);
      expect(notes(idx, 'week')).toEqual(['2026-11-30 W/2026 week 49.md']);
      f.change({ periodicNotes: { weekly: { folder: 'W', format: '' } } });
      idx.settle();
      expect(idx.scans).toBe(scans + 2);
      expect(notes(idx, 'week')).toEqual(['2026-11-30 W/2026-W49.md']);
      vi.advanceTimersByTime(REMATCH_DELAY + 1);
      expect(idx.scans).toBe(scans + 2);
      // A change that does not touch matching (a template) never scans.
      f.change({ periodicNotes: { weekly: { folder: 'W', format: '', template: 'T' } } });
      vi.advanceTimersByTime(REMATCH_DELAY + 1);
      expect(idx.scans).toBe(scans + 2);
    });
  });

  it('builds an index of 10,000 notes quickly', () => {
    const paths: Record<string, string> = {};
    for (let i = 0; i < 9600; i++) paths[`Folder ${i % 40}/Sub ${i % 7}/Note number ${i}.md`] = '2026-12-01';
    for (let i = 0; i < 400; i++) paths[`Daily/${dayKey(D('2025-11-01') + i)}.md`] = dayKey(D('2025-11-01') + i);
    const { app } = fakeApp(paths, { dailyNotes: { format: '', folder: 'Daily', template: '', openOnStartup: false } });
    const idx = new PeriodicIndex(app);
    expect([...idx.starts('day')]).toHaveLength(400);
    // Generous for slow CI; on a laptop it takes about 20 ms.
    expect(idx.buildMs).toBeLessThan(budgetMs(400));
  });
});

describe('period note paths', () => {
  it('formats and reads back each period with the defaults', () => {
    const settings = { dailyNotes: { format: '', folder: 'D', template: '', openOnStartup: false }, periodicNotes: { weekly: { folder: 'W' } } };
    const path = (kind: 'day' | 'week' | 'month' | 'quarter' | 'year', key: string) => periodNotePath(naming(readPeriodConfig(settings, kind), ISO_WEEKS), D(key));
    expect([path('day', '2026-12-04'), path('week', '2025-12-29'), path('month', '2026-12-01'), path('quarter', '2026-10-01'), path('year', '2027-01-01')]).toEqual([
      'D/2026-12-04.md',
      'W/2026-W01.md',
      '2026-12.md',
      '2026-Q4.md',
      '2027.md',
    ]);
    expect(checkFormat('week', 'gggg-[W]ww', ISO_WEEKS).level).toBe('ok');
  });
});

describe('periodic templates', () => {
  const ctx = { ws: ISO_WEEKS, title: 'T', previous: '2026-W48', next: '2026-W50', now: new Date(2026, 11, 4, 9, 30), dateFormat: 'YYYY-MM-DD', timeFormat: 'HH:mm' };
  it('fills the period variables', () => {
    const text = '{{title}} {{date}} {{start:D MMM}}-{{end:D MMM}} {{monday:ddd D}} {{sunday:ddd D}} {{previous}} {{next}} {{time}} {{date:gggg-[W]ww}} {{other}}';
    expect(expandPeriodTemplate(text, { ...ctx, kind: 'week', start: D('2026-11-30') })).toBe('T 2026-11-30 30 Nov-6 Dec Mon 30 Sun 6 2026-W48 2026-W50 09:30 2026-W49 {{other}}');
    expect(expandPeriodTemplate('{{end}} {{date:Q}}', { ...ctx, kind: 'quarter', start: D('2026-10-01') })).toBe('2026-12-31 4');
    // Weekday variables follow the week start.
    expect(expandPeriodTemplate('{{saturday:D}} {{friday:D}}', { ...ctx, ws: { firstDay: 6, minDays: 1 }, kind: 'week', start: D('2026-11-28') })).toBe('28 4');
  });
});
