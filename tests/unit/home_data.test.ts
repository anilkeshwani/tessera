import { describe, expect, it } from 'vitest';
import { insertEdited, selectEdited, selectRecent, showGettingStarted, type EditedNote } from '@/features/home/data';

describe('Home note lists', () => {
  it('keeps the first occurrence of an existing note in recent order', () => {
    const paths = ['Ledge.md', 'Missing.md', 'Tide.md', 'Ledge.md', 'Map.png', 'Shoal.md'];
    expect(selectRecent(paths, (path) => path.endsWith('.md') && path !== 'Missing.md')).toEqual(['Ledge.md', 'Tide.md', 'Shoal.md']);
    expect(selectRecent(Array.from({ length: 50 }, (_, i) => `${i}.md`), () => true)).toHaveLength(9);
  });

  it('fills edited from the next newest notes when all nine top edits are recent', () => {
    const top: EditedNote[] = [];
    for (let i = 1; i <= 100; i++) insertEdited(top, `Note ${i}.md`, i);
    expect(top).toHaveLength(18);
    const recents = top.slice(0, 9).map(({ path }) => path);
    expect(selectEdited(top, recents).map(({ mtime }) => mtime)).toEqual([91, 90, 89, 88, 87, 86, 85, 84, 83]);
  });

  it('orders equal modification times by path', () => {
    const top: EditedNote[] = [];
    insertEdited(top, 'Tide.md', 50);
    insertEdited(top, 'Ledge.md', 50);
    insertEdited(top, 'Fieldwork/Shoal.md', 52);
    expect(selectEdited(top, []).map(({ path }) => path)).toEqual(['Fieldwork/Shoal.md', 'Ledge.md', 'Tide.md']);
  });
});

describe('Home getting started', () => {
  it('shows for a quiet small vault until dismissed', () => {
    expect(showGettingStarted(0, 0, false)).toBe(true);
    expect(showGettingStarted(5, 0, false)).toBe(true);
    expect(showGettingStarted(6, 0, false)).toBe(false);
    expect(showGettingStarted(2, 1, false)).toBe(false);
    expect(showGettingStarted(0, 0, true)).toBe(false);
  });
});
