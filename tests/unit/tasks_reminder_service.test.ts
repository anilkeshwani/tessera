import { afterEach, describe, expect, it, vi } from 'vitest';
import { MemoryFS } from '@/core/fs/memory';
import { createMetadataCache, metadataIdle } from '@/core/metadata';
import type { MetadataCache } from '@/core/metadata/types';
import { SettingsStore } from '@/core/settings';
import { Vault } from '@/core/vault';
import type { App } from '@/core/app';
import { TaskIndex } from '@/features/panes/tasks/taskIndex';
import { reminderKey } from '@/features/panes/tasks/reminders/schedule';

const open: { dispose(): void }[] = [];
afterEach(() => {
  for (const m of open.splice(0)) m.dispose();
  vi.unstubAllGlobals();
});

function stubBrowser(): Map<string, string> {
  const store = new Map<string, string>();
  vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) });
  vi.stubGlobal('window', { addEventListener: () => {}, removeEventListener: () => {} });
  vi.stubGlobal('document', { addEventListener: () => {}, removeEventListener: () => {} });
  vi.stubGlobal('navigator', {});
  return store;
}

async function setup(files: Record<string, string>) {
  const store = stubBrowser();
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
  const { ReminderService } = await import('@/features/panes/tasks/reminders/service');
  const service = new ReminderService(app, index);
  open.push(service);
  return { app, vault, metadata, index, notice, service, store };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

describe('ReminderService', () => {
  it('shows a due reminder in the app when the system cannot, and files an old one as missed', async () => {
    const at = new Date(2026, 0, 10, 9, 0).getTime();
    const { service, notice } = await setup({ 'a.md': '- [ ] Call mom ⏰ 2026-01-10 09:00\n- [ ] Pay rent ⏰ 2026-01-10 07:00\n' });
    service.now = () => at - 60 * 60_000;
    service.tick();
    await flush();
    service.now = () => at + 60_000;
    service.tick();
    await flush();
    expect(notice).toHaveBeenCalledWith(expect.stringContaining('Call mom'), expect.anything());
    expect(service.missed().map((e) => e.text)).toEqual([]);
    service.now = () => at + 3 * 60 * 60_000;
    service.tick();
    await flush();
    expect(notice).toHaveBeenCalledTimes(1);
  });

  it('files reminders that came due while the app was away and keeps them across a restart', async () => {
    const at = new Date(2026, 0, 10, 9, 0).getTime();
    const { service, store, app, index } = await setup({ 'a.md': '- [ ] Call mom ⏰ 2026-01-10 09:00\n' });
    service.now = () => at - 60 * 60_000;
    service.tick();
    await flush();
    service.now = () => at + 5 * 60 * 60_000;
    service.tick();
    await flush();
    expect(service.missed().map((e) => e.text)).toEqual(['Call mom']);
    service.dispose();
    const { ReminderService } = await import('@/features/panes/tasks/reminders/service');
    const again = new ReminderService(app, index);
    open.push(again);
    expect(again.missed().map((e) => e.text)).toEqual(['Call mom']);
    expect([...store.keys()].every((k) => k.startsWith('tessera:tasks-reminders:'))).toBe(true);
  });

  it('Done completes the open task the reminder was for', async () => {
    const at = new Date(2026, 0, 10, 9, 0).getTime();
    const { service, vault, metadata } = await setup({ 'a.md': '- [ ] Call mom ⏰ 2026-01-10 09:00\n' });
    await service.done({ key: reminderKey('a.md', 'Call mom', at), at, path: 'a.md', line: 0, text: 'Call mom' });
    await metadataIdle(metadata);
    expect(await vault.read('a.md')).toMatch(/^- \[x\] Call mom ⏰ 2026-01-10 09:00/);
  });

  it('folds a flood of due reminders into a few notifications and one summary', async () => {
    const at = new Date(2026, 0, 10, 9, 0).getTime();
    const lines = Array.from({ length: 40 }, (_, i) => `- [ ] Task ${i} ⏰ 2026-01-10 09:00`).join('\n');
    const { service, notice } = await setup({ 'a.md': lines + '\n' });
    service.now = () => at - 60_000;
    service.tick();
    await flush();
    service.now = () => at + 1000;
    service.tick();
    await flush();
    const texts = notice.mock.calls.map((c) => String(c[0]));
    expect(texts.filter((t) => t.startsWith('Reminder:'))).toHaveLength(5);
    expect(texts.some((t) => t.startsWith('35 more reminders'))).toBe(true);
    expect(service.missed()).toHaveLength(35);
  });
});
