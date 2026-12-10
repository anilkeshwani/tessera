// Vitest file (node env). Run: cp to tests/unit/review_x.test.ts, then npx vitest run tests/unit/review_x.test.ts
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MemoryFS } from '@/core/fs/memory';
import { createMetadataCache, metadataIdle } from '@/core/metadata';
import type { MetadataCache } from '@/core/metadata/types';
import { SettingsStore } from '@/core/settings';
import { Vault } from '@/core/vault';
import type { App } from '@/core/app';
import { reschedule, toggleTasks } from '@/features/panes/tasks/actions';
import { applyDateChoice } from '@/features/panes/tasks/editorCommands';
import { parseDay } from '@/features/panes/tasks/model/days';
import { readFields } from '@/features/panes/tasks/model/fields';
import { setTaskStatus } from '@/features/panes/tasks/model/task';
import { check, emptyRecord, reminderKey } from '@/features/panes/tasks/reminders/schedule';
import { TaskIndex } from '@/features/panes/tasks/taskIndex';

const open: { dispose(): void }[] = [];
afterEach(() => {
  for (const m of open.splice(0)) m.dispose();
  vi.unstubAllGlobals();
});

async function setup(files: Record<string, string>) {
  const fs = new MemoryFS('t', files);
  const vault = new Vault(fs);
  await vault.load();
  const settings = new SettingsStore(fs);
  const metadata: MetadataCache = createMetadataCache(vault, settings);
  open.push(metadata);
  await metadata.start();
  const notice = vi.fn();
  const app = { vault, metadata, settings, fs, ui: { notice }, workspace: { openFile: vi.fn() } } as unknown as App;
  const index = new TaskIndex(app);
  open.push(index);
  await index.ready;
  return { app, vault, metadata, index, notice, read: (p: string) => vault.read(p) };
}

const D = (s: string) => parseDay(s)!;
const opts = { today: D('2026-01-31'), format: 'emoji' as const, stamp: false, placement: 'above' as const, skipPast: false };

describe('date picker keeps an absolute reminder date', () => {
  it('editing the due date does not turn "⏰ 2026-01-08 09:30" into a time relative to the new due date', () => {
    // The popover pre-fills the time field from the reminder, so any pick sends time = 570.
    const line = '- [ ] Pay rent ⏰ 2026-01-08 09:30 📅 2026-01-10';
    // Only the repeat changes; the time field is pre-filled with 09:30, so it is sent unchanged.
    const out = applyDateChoice(line, { repeat: 'every week', time: 570 }, 'emoji');
    expect(readFields(out).find((t) => t.key === 'reminder')?.value).toBe('2026-01-08 09:30');
  });

  it('editing a reminder-plugin "(@date time)" reminder leaves a readable reminder', () => {
    const line = '- [ ] Call bank (@2026-01-08 09:30) 📅 2026-01-10';
    const out = applyDateChoice(line, { day: D('2026-01-12'), time: 600 }, 'emoji');
    expect(readFields(out).some((t) => t.key === 'reminder')).toBe(true);
    expect(out).not.toContain('(@10:00)');
  });
});

describe('field-like text inside links is not a field', () => {
  it('rescheduling does not rewrite a date inside a wikilink target', async () => {
    const { app, index, read } = await setup({ 'a.md': '- [ ] Prepare [[📅 2026-01-10 standup]]\n' });
    await reschedule(app, index, index.tasksIn('a.md'), D('2026-02-01'));
    expect(await read('a.md')).toContain('[[📅 2026-01-10 standup]]');
  });

  it('rescheduling moves the real due date and keeps the link when both exist', async () => {
    const { app, index, read } = await setup({ 'a.md': '- [ ] Prepare [[📅 2026-01-10 standup]] 📅 2026-01-12\n' });
    await reschedule(app, index, index.tasksIn('a.md'), D('2026-02-01'));
    expect(await read('a.md')).toBe('- [ ] Prepare [[📅 2026-01-10 standup]] 📅 2026-02-01\n');
  });
});

describe('writes keep the bytes of other lines', () => {
  it('a file with mixed line endings keeps the LF lines as LF', async () => {
    const src = 'intro\r\n- [ ] Task\nkept LF\n';
    const { app, index, read } = await setup({ 'a.md': src });
    await toggleTasks(app, index, index.tasksIn('a.md'));
    const out = await read('a.md');
    expect(out.endsWith('kept LF\n')).toBe(true);
    expect(out).not.toContain('kept LF\r\n');
  });
});

describe('reminder Done action', () => {
  function stubBrowser() {
    const store = new Map<string, string>();
    vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) });
    vi.stubGlobal('window', { addEventListener: () => {}, removeEventListener: () => {} });
    vi.stubGlobal('document', { addEventListener: () => {}, removeEventListener: () => {} });
    vi.stubGlobal('navigator', {});
  }

  it('Done on a notification for a task already completed in the note does not reopen it', async () => {
    stubBrowser();
    const { ReminderService } = await import('@/features/panes/tasks/reminders/service');
    const { app, index, metadata, read } = await setup({ 'a.md': '- [x] Call mom ⏰ 2026-01-10 09:00\n' });
    const s = new ReminderService(app, index);
    open.push(s);
    const at = new Date(2026, 0, 10, 9, 0).getTime();
    await s.done({ key: reminderKey('a.md', 'Call mom', at), at, path: 'a.md', line: 0, text: 'Call mom' });
    await metadataIdle(metadata);
    expect(await read('a.md')).toBe('- [x] Call mom ⏰ 2026-01-10 09:00\n');
  });

  it('Done on a stale notification of a repeating task does not complete the next occurrence', async () => {
    stubBrowser();
    const { ReminderService } = await import('@/features/panes/tasks/reminders/service');
    // The user already completed the 2026-01-10 occurrence in the note (placement above).
    const src = '- [ ] Water ⏰ 09:00 🔁 every day 📅 2026-01-11\n- [x] Water ⏰ 09:00 🔁 every day 📅 2026-01-10\n';
    const { app, index, metadata, read } = await setup({ 'a.md': src });
    const s = new ReminderService(app, index);
    open.push(s);
    const at = new Date(2026, 0, 10, 9, 0).getTime();
    await s.done({ key: reminderKey('a.md', 'Water', at), at, path: 'a.md', line: 0, text: 'Water' });
    await metadataIdle(metadata);
    expect(await read('a.md')).toBe(src);
  });
});

describe('pane writes and concurrent saves', () => {
  it('a save that lands between the read and the write of a toggle is kept', async () => {
    const { app, index, vault, read } = await setup({ 'a.md': '- [ ] one\n' });
    const orig = vault.read.bind(vault);
    // Stands in for an editor autosave that finishes while vault.process is between read and modify.
    vi.spyOn(vault, 'read').mockImplementationOnce(async (p: string) => {
      const t = await orig(p);
      await vault.modify(p, t + 'typed in editor\n');
      return t;
    });
    await toggleTasks(app, index, index.tasksIn('a.md'));
    expect(await read('a.md')).toContain('typed in editor');
  });
});

describe('notification flood', () => {
  it('one check does not show a thousand system notifications at once', () => {
    const now = Date.UTC(2026, 0, 10, 9);
    const entries = Array.from({ length: 1000 }, (_, i) => ({ key: reminderKey('a.md', 't' + i, now), at: now, path: 'a.md', line: i, text: 't' + i }));
    expect(check(entries, { ...emptyRecord(), lastCheck: now - 60_000 }, now).fire.length).toBeLessThanOrEqual(20);
  });
});

describe('snoozed reminders', () => {
  it('a snoozed reminder does not fire after its task was completed or deleted', () => {
    const now = Date.UTC(2026, 0, 10, 12);
    const snoozed = { key: 'a.md\u0000x\u00001\u0000snooze@' + (now - 1000), at: now - 1000, path: 'a.md', line: 0, text: 'x' };
    // The task no longer has a reminder entry (it is done), but the snooze still fires.
    const r = check([], { ...emptyRecord(), lastCheck: now - 30_000, snoozed: [snoozed] }, now);
    expect(r.fire).toEqual([]);
  });
});

describe('recurrence', () => {
  it('"every month" from Jan 31 returns to the 31st in March (no drift to the 28th)', () => {
    const r1 = setTaskStatus('- [ ] Rent 🔁 every month 📅 2026-01-31', 'x', opts);
    const feb = r1.lines[0];
    expect(feb).toContain('📅 2026-02-28');
    const r2 = setTaskStatus(feb, 'x', opts);
    expect(r2.lines[0]).toContain('📅 2026-03-31');
  });

  it('"every year" from Feb 29 lands on Feb 29 again in 2028', () => {
    let line = '- [ ] Leap 🔁 every year 📅 2024-02-29';
    for (let i = 0; i < 4; i++) line = setTaskStatus(line, 'x', opts).lines[0];
    expect(line).toContain('📅 2028-02-29');
  });

  it('a rule that can never occur ("6th friday") is reported, not silently dropped', () => {
    const r = setTaskStatus('- [ ] X 🔁 every month on the 6th friday 📅 2026-01-02', 'x', opts);
    expect(r.lines.length === 2 || r.badRule !== undefined).toBe(true);
  });

});
