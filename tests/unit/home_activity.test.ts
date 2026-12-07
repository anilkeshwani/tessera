import { afterEach, expect, it, vi } from 'vitest';
import type { App } from '@/core/app';
import { Emitter } from '@/core/events';
import { MemoryFS } from '@/core/fs/memory';
import type { FileCache, MetadataEvents } from '@/core/metadata/types';
import { Vault } from '@/core/vault';
import { homeActivity } from '@/features/home/activity';
import { EDITED_CANDIDATES } from '@/features/home/data';

class FakeIndex extends Emitter<MetadataEvents> {
  readonly paths = new Set<string>();
  readonly indexedNotes = vi.fn(() => this.paths.values());
  noteCounts = () => ({ notes: this.paths.size, tags: 0 });
  initialIndexFailed = false;
  markReady!: () => void;
  readonly ready = new Promise<void>((resolve) => { this.markReady = resolve; });

  change(path: string) {
    this.paths.add(path);
    this.emit('changed', path, {} as FileCache);
  }

  delete(path: string) {
    this.paths.delete(path);
    this.emit('deleted', path);
  }

  fail() {
    this.initialIndexFailed = true;
    this.emit('failed');
  }
}

const appFor = (vault: Vault, metadata: FakeIndex) => ({ vault, metadata }) as unknown as App;
const note = (n: number) => `Note ${n}.md`;
afterEach(() => vi.useRealTimers());

it('evicts old candidates, reorders edits and handles a rename without rescanning', async () => {
  vi.useFakeTimers();
  const total = EDITED_CANDIDATES + 4;
  const vault = new Vault(new MemoryFS('Tidal notes', Object.fromEntries(
    Array.from({ length: total }, (_, i) => [note(i), '# Tide readings']),
  )));
  await vault.load();
  const index = new FakeIndex();
  for (let i = 0; i < total; i++) {
    vault.get(note(i))!.stat.mtime = i;
    index.change(note(i));
  }
  const store = homeActivity(appFor(vault, index));
  const paths = () => store.snapshot()!.edited.map(({ path }) => path);
  index.markReady();
  await vi.runAllTimersAsync();
  expect(paths()).toHaveLength(EDITED_CANDIDATES);
  expect(paths().at(-1)).toBe(note(4));
  expect(index.indexedNotes).toHaveBeenCalledTimes(1);

  vault.get(note(0))!.stat.mtime = total;
  index.change(note(0));
  await vi.runAllTimersAsync();
  expect(paths()[0]).toBe(note(0));
  expect(paths().at(-1)).toBe(note(5));
  expect(paths()).not.toContain(note(4));

  const newer = note(total - 2);
  vault.get(newer)!.stat.mtime = total + 1;
  index.change(newer);
  await vi.runAllTimersAsync();
  expect(paths().slice(0, 2)).toEqual([newer, note(0)]);

  const renamed = 'Renamed tide readings.md';
  await vault.rename(note(5), renamed);
  index.delete(note(5));
  index.change(renamed);
  await vi.runAllTimersAsync();
  expect(paths().at(-1)).toBe(renamed);
  expect(index.indexedNotes).toHaveBeenCalledTimes(1);

  await vault.delete(note(0), 'permanent');
  index.delete(note(0));
  await vi.runAllTimersAsync();
  expect(paths()[0]).toBe(newer);
  expect(paths().at(-1)).toBe(note(4));
  expect(index.indexedNotes).toHaveBeenCalledTimes(2);

  store.dispose();
  const last = store.snapshot();
  index.delete(note(total - 1));
  await vi.runAllTimersAsync();
  expect(store.snapshot()).toBe(last);
});

it('publishes failure whether Home opens before or after the initial index fails', async () => {
  const index = new FakeIndex();
  const app = appFor(new Vault(new MemoryFS()), index);
  const first = homeActivity(app);
  expect(first.snapshot()).toBeUndefined();
  index.fail();
  expect(first.snapshot()).toBeNull();
  const second = homeActivity(app);
  expect(second.snapshot()).toBeNull();
  expect(index.indexedNotes).not.toHaveBeenCalled();
  first.dispose();
  second.dispose();
});
