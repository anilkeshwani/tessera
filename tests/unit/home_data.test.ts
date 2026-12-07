import { describe, expect, it } from 'vitest';
import { hasResolvedLink, insertEdited, onboardingSteps, selectEdited, selectRecent, showGettingStarted, type EditedNote } from '@/features/home/data';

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
  it('shows for small vaults until dismissed', () => {
    expect(showGettingStarted(0, false)).toBe(true);
    expect(showGettingStarted(5, false)).toBe(true);
    expect(showGettingStarted(6, false)).toBe(false);
    expect(showGettingStarted(0, true)).toBe(false);
    expect(showGettingStarted(undefined, false)).toBe(false);
  });
});

describe('Home onboarding checklist', () => {
  it('ticks each step from live counts and links', () => {
    expect(onboardingSteps(0, false).map((step) => step.done)).toEqual([false, false, false]);
    expect(onboardingSteps(1, false).map((step) => step.done)).toEqual([true, false, false]);
    expect(onboardingSteps(2, true).map((step) => step.done)).toEqual([true, true, true]);
  });

  it('suggests renaming the only note while it is still Untitled', () => {
    expect(onboardingSteps(1, false, 'Untitled')[1].help).toMatch(/Rename "Untitled"/);
    expect(onboardingSteps(1, false, 'Tide log')[1].help).not.toMatch(/Rename/);
  });

  it('detects a resolved outgoing link without scanning files', () => {
    expect(hasResolvedLink(new Map([['A.md', new Map()]]))).toBe(false);
    expect(hasResolvedLink(new Map([['A.md', new Map()], ['B.md', new Map([['A.md', 1]])]]))).toBe(true);
  });
});
