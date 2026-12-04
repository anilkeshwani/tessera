// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { KeybindingsFile, KEYBINDINGS_FILE } from '@/core/keybindings/file';
import type { FsEvent, VaultFS } from '@/core/fs/VaultFS';

function fakeFs(watchesKeybindings: boolean) {
  let text = '[]';
  let mtime = 1;
  const listeners = new Set<(e: FsEvent[]) => void>();
  const stat = vi.fn(async () => ({ type: 'file' as const, size: text.length, mtime, ctime: 1 }));
  const fs = {
    stat,
    readText: async () => text,
    watchesKeybindings,
    watch: (cb: (e: FsEvent[]) => void) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
  } as unknown as VaultFS;
  return {
    fs,
    stat,
    listeners,
    edit(next: string) {
      text = next;
      mtime++;
    },
    emit(path: string) {
      for (const l of listeners) l([{ type: 'modify', path, stat: { type: 'file', size: 0, mtime, ctime: 1 } }]);
    },
  };
}

afterEach(() => vi.useRealTimers());

describe('KeybindingsFile watching', () => {
  it('reloads on a watcher event for its path and does not poll', async () => {
    vi.useFakeTimers();
    const f = fakeFs(true);
    const seen: string[] = [];
    const file = new KeybindingsFile(f.fs, (_r, t) => seen.push(t));
    await file.load();
    seen.length = 0;
    file.watch();
    f.stat.mockClear();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(f.stat).not.toHaveBeenCalled();
    f.edit('[{ "key": "a", "command": "x" }]');
    f.emit('notes/other.md');
    await vi.advanceTimersByTimeAsync(10);
    expect(seen).toEqual([]);
    f.emit(KEYBINDINGS_FILE);
    await vi.advanceTimersByTimeAsync(10);
    expect(seen).toHaveLength(1);
    file.dispose();
    expect(f.listeners.size).toBe(0);
  });

  it('polls when the file system does not report the file', async () => {
    vi.useFakeTimers();
    const f = fakeFs(false);
    const file = new KeybindingsFile(f.fs, () => {});
    await file.load();
    file.watch();
    f.stat.mockClear();
    await vi.advanceTimersByTimeAsync(5100);
    expect(f.stat).toHaveBeenCalled();
    file.dispose();
  });
});
