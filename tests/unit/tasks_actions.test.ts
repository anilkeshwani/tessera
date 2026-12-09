import { afterEach, describe, expect, it, vi } from 'vitest';
import { MemoryFS } from '@/core/fs/memory';
import { createMetadataCache, metadataIdle } from '@/core/metadata';
import type { MetadataCache } from '@/core/metadata/types';
import { SettingsStore } from '@/core/settings';
import { Vault } from '@/core/vault';
import type { App } from '@/core/app';
import { locateTaskLine, reschedule, toggleTasks } from '@/features/panes/tasks/actions';
import { formatDay, parseDay, todayDay } from '@/features/panes/tasks/model/days';
import { setTaskSettings } from '@/features/panes/tasks/settings';
import { TaskIndex } from '@/features/panes/tasks/taskIndex';

const open: { dispose(): void }[] = [];
afterEach(() => {
  for (const m of open.splice(0)) m.dispose();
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
  const app = { vault, metadata, settings, ui: { notice } } as unknown as App;
  const index = new TaskIndex(app);
  open.push(index);
  await index.ready;
  const read = (p: string) => vault.read(p);
  return { app, vault, metadata, index, notice, read };
}

const D = (s: string) => parseDay(s)!;

describe('locateTaskLine', () => {
  const exp = { status: ' ', text: 'Buy milk' };

  it('returns the indexed line when it still matches', () => {
    expect(locateTaskLine(['a', '- [ ] Buy milk'], 1, exp)).toBe(1);
  });

  it('finds a task that moved a few lines', () => {
    const lines = ['x', 'y', 'z', 'w', '- [ ] Buy milk', 'tail'];
    expect(locateTaskLine(lines, 1, exp)).toBe(4);
    expect(locateTaskLine(lines, 9, exp)).toBe(4);
  });

  it('returns -1 when the text changed', () => {
    expect(locateTaskLine(['- [ ] Buy oat milk'], 0, exp)).toBe(-1);
  });

  it('returns -1 when the status changed', () => {
    expect(locateTaskLine(['- [x] Buy milk'], 0, exp)).toBe(-1);
  });

  it('returns -1 when several lines match', () => {
    expect(locateTaskLine(['- [ ] Buy milk', 'gap', '- [ ] Buy milk'], 1, exp)).toBe(-1);
  });

  it('does not look beyond 50 lines', () => {
    const lines = [...Array(80).fill('text'), '- [ ] Buy milk'];
    expect(locateTaskLine(lines, 0, exp)).toBe(-1);
    expect(locateTaskLine(lines, 40, exp)).toBe(80);
  });
});

describe('toggleTasks', () => {
  it('completes an open task and stamps today in local time', async () => {
    const { app, index, read } = await setup({ 'a.md': '- [ ] Write report 🔼\n' });
    const n = await toggleTasks(app, index, index.tasksIn('a.md'));
    expect(n).toBe(1);
    expect(await read('a.md')).toBe(`- [x] Write report 🔼 ✅ ${formatDay(todayDay())}\n`);
  });

  it('leaves a plain checklist item undated by default and dates it when asked', async () => {
    const { app, index, read } = await setup({ 'a.md': '- [ ] Buy milk\n' });
    await toggleTasks(app, index, index.tasksIn('a.md'));
    expect(await read('a.md')).toBe('- [x] Buy milk\n');
    setTaskSettings(app, { stampPlain: true });
    await toggleTasks(app, index, index.tasksIn('a.md'));
    await toggleTasks(app, index, index.tasksIn('a.md'));
    expect(await read('a.md')).toBe(`- [x] Buy milk ✅ ${formatDay(todayDay())}\n`);
  });

  it('reopens a done task and removes its done date', async () => {
    const { app, index, read } = await setup({ 'a.md': '- [x] Write report ✅ 2026-01-02\n' });
    await toggleTasks(app, index, index.tasksIn('a.md'));
    expect(await read('a.md')).toBe('- [ ] Write report\n');
  });

  it('puts the next occurrence above for two repeating tasks in one note', async () => {
    const src = ['# Chores', '- [ ] A 🔁 every day 📅 2026-01-10', 'plain line', '- [ ] B 🔁 every week 📅 2026-01-10', 'end', ''].join('\n');
    const { app, index, read } = await setup({ 'a.md': src });
    const today = formatDay(todayDay());
    const n = await toggleTasks(app, index, index.tasksIn('a.md'));
    expect(n).toBe(2);
    expect((await read('a.md')).split('\n')).toEqual([
      '# Chores',
      '- [ ] A 🔁 every day 📅 2026-01-11',
      `- [x] A 🔁 every day 📅 2026-01-10 ✅ ${today}`,
      'plain line',
      '- [ ] B 🔁 every week 📅 2026-01-17',
      `- [x] B 🔁 every week 📅 2026-01-10 ✅ ${today}`,
      'end',
      '',
    ]);
  });

  it("puts the next occurrence below when placement is 'below'", async () => {
    const src = ['- [ ] A 🔁 every day 📅 2026-01-10', 'plain line', '- [ ] B 🔁 every week 📅 2026-01-10', ''].join('\n');
    const { app, index, read } = await setup({ 'a.md': src });
    setTaskSettings(app, { placement: 'below' });
    const today = formatDay(todayDay());
    await toggleTasks(app, index, index.tasksIn('a.md'));
    expect((await read('a.md')).split('\n')).toEqual([
      `- [x] A 🔁 every day 📅 2026-01-10 ✅ ${today}`,
      '- [ ] A 🔁 every day 📅 2026-01-11',
      'plain line',
      `- [x] B 🔁 every week 📅 2026-01-10 ✅ ${today}`,
      '- [ ] B 🔁 every week 📅 2026-01-17',
      '',
    ]);
  });

  it('keeps the callout prefix', async () => {
    const { app, index, read } = await setup({ 'a.md': '> [!note]\n> - [ ] Book hall 📅 2026-01-10\n' });
    expect(index.tasksIn('a.md')).toHaveLength(1);
    await toggleTasks(app, index, index.tasksIn('a.md'));
    expect(await read('a.md')).toBe(`> [!note]\n> - [x] Book hall 📅 2026-01-10 ✅ ${formatDay(todayDay())}\n`);
  });

  it('completes a task with an unknown repeat rule and reports the bad rule', async () => {
    const { app, index, read, notice } = await setup({ 'a.md': '- [ ] Odd 🔁 every blue moon 📅 2026-01-10\n' });
    const n = await toggleTasks(app, index, index.tasksIn('a.md'));
    expect(n).toBe(1);
    expect(await read('a.md')).toBe(`- [x] Odd 🔁 every blue moon 📅 2026-01-10 ✅ ${formatDay(todayDay())}\n`);
    expect(notice).toHaveBeenCalledTimes(1);
    expect(notice.mock.calls[0][0]).toContain('every blue moon');
    expect(notice.mock.calls[0][1]).toEqual({ kind: 'error' });
  });

  it('shows the new status in the index before the write finishes', async () => {
    const { app, index } = await setup({ 'a.md': '- [ ] one\n- [ ] two\n' });
    const pending = toggleTasks(app, index, [index.tasksIn('a.md')[0]]);
    expect(index.tasksIn('a.md')[0].type).toBe('done');
    expect(index.tasksIn('a.md')[1].type).not.toBe('done');
    await pending;
  });

  it('skips a task that changed in the file and shows a notice', async () => {
    const { app, index, vault, read, notice } = await setup({ 'a.md': '- [ ] one\n' });
    const stale = index.tasksIn('a.md')[0];
    await vault.process('a.md', () => '- [ ] edited\n');
    const n = await toggleTasks(app, index, [stale]);
    expect(n).toBe(0);
    expect(await read('a.md')).toBe('- [ ] edited\n');
    expect(notice).toHaveBeenCalledTimes(1);
  });
});

describe('reschedule', () => {
  it('moves the due date', async () => {
    const { app, index, read, metadata } = await setup({ 'a.md': '- [ ] Pay rent 📅 2026-01-10\n' });
    await reschedule(app, index, index.tasksIn('a.md'), D('2026-02-01'));
    await metadataIdle(metadata);
    expect(await read('a.md')).toBe('- [ ] Pay rent 📅 2026-02-01\n');
  });

  it('moves the scheduled date of a task that has no due date', async () => {
    const { app, index, read } = await setup({ 'a.md': '- [ ] Plan trip ⏳ 2026-01-10\n' });
    await reschedule(app, index, index.tasksIn('a.md'), D('2026-02-01'));
    expect(await read('a.md')).toBe('- [ ] Plan trip ⏳ 2026-02-01\n');
  });

  it('moves only the due date when both are present', async () => {
    const { app, index, read } = await setup({ 'a.md': '- [ ] Both ⏳ 2026-01-05 📅 2026-01-10\n' });
    await reschedule(app, index, index.tasksIn('a.md'), D('2026-02-01'));
    expect(await read('a.md')).toBe('- [ ] Both ⏳ 2026-01-05 📅 2026-02-01\n');
  });
});

describe('reschedule with a dated reminder', () => {
  it('moves the reminder with the due date and keeps its offset', async () => {
    const { app, index, read } = await setup({ 'a.md': '- [ ] Pay rent ⏰ 2026-01-09 18:00 📅 2026-01-10\n' });
    await reschedule(app, index, index.tasksIn('a.md'), parseDay('2026-01-20')!);
    expect(await read('a.md')).toBe('- [ ] Pay rent ⏰ 2026-01-19 18:00 📅 2026-01-20\n');
  });
});
