// @vitest-environment happy-dom
import { createRoot } from 'solid-js';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { App } from '@/core/app';
import { MemoryFS } from '@/core/fs/memory';
import { Vault } from '@/core/vault';
import { trackBoardPaths } from '@/features/bases/boardPaths';
import { createBaseController, type BaseControllerOptions } from '@/features/bases/controller';
import { LinkValue, parseBase } from '@/features/bases/engine';
import { tesseraOptions } from '@/features/bases/viewOptions';

const cleanups: (() => void)[] = [];
beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
  vi.useRealTimers();
});

async function fixture(text: string) {
  const fs = new MemoryFS('Database fixture', { 'Test.base': text, 'Card.md': '', 'Target.md': '' });
  const vault = new Vault(fs);
  await vault.load();
  const listeners = new Map<string, Set<() => void>>();
  let resolved = false;
  const createNote = vi.fn(async () => vault.get('Card.md'));
  const notice = vi.fn();
  const app = {
    fs, vault, files: { createNote, newNoteFolder: () => '' }, ui: { notice },
    metadata: {
      getCache: (path: string) => path === 'Card.md' ? {
        frontmatter: { owner: '[[Target.md]]', status: 'Ready' }, links: [{ path: 'Target.md' }],
      } : { frontmatter: { due: '2026-05-18' } },
      propertyNames: () => new Map(),
      allTags: () => [],
      resolve: () => resolved ? 'Target.md' : null,
      on: (event: string, fn: () => void) => {
        if (!listeners.has(event)) listeners.set(event, new Set());
        listeners.get(event)!.add(fn);
        return () => listeners.get(event)?.delete(fn);
      },
    },
  } as unknown as App;
  cleanups.push(() => vault.dispose(), trackBoardPaths(app));
  const mount = (options: Partial<BaseControllerOptions> = {}) => createRoot((dispose) => {
    cleanups.push(dispose);
    return createBaseController({ app, path: 'Test.base', thisPath: () => 'Test.base', ...options });
  });
  return { vault, mount, createNote, notice, resolve: () => {
    resolved = true;
    listeners.get('resolved')?.forEach((emit) => emit());
  } };
}

it('refreshes cached board links and formula dates after metadata resolves without dirty rows', async () => {
  const { mount, resolve } = await fixture(`
filters: 'file.path == "Card.md"'
formulas:
  linkedDate: 'if(file.links[0].asFile(), file.links[0].asFile().properties.due, null)'
views:
  - type: kanban
    name: Board
    groupBy: { property: note.owner, direction: ASC }
    order: [file.links, note.owner]
  - type: calendar
    name: Calendar
    order: [formula.linkedDate]
`);
  const board = mount();
  const calendar = mount({ initialView: 'Calendar' });
  await vi.advanceTimersByTimeAsync(0);
  expect((board.result()!.rows[0].cells[1] as LinkValue).resolved).toBeNull();
  expect(calendar.result()!.rows[0].cells[0]).toBeNull();
  resolve();
  await vi.advanceTimersByTimeAsync(200);
  expect((board.result()!.rows[0].cells[1] as LinkValue).resolved).toBe('Target.md');
  expect((board.result()!.rows[0].cells[0] as LinkValue[])[0].resolved).toBe('Target.md');
  expect(calendar.result()!.rows[0].cells[0]).toBe('2026-05-18');
});

it('cleans order in memory and merges concurrent edits to different lanes on disk', async () => {
  const original = `views:
  - type: kanban
    name: Board
    groupBy: { property: note.status, direction: ASC }
    tessera:
      board:
        cardOrder: { 'value:Ready': ['Old.md', 'Missing.md'] }
`;
  const { vault, mount, notice } = await fixture(original);
  await vault.create('Old.md', '');
  await vault.rename('Old.md', 'New.md');
  const left = mount();
  const right = mount();
  await vi.advanceTimersByTimeAsync(500);
  expect(tesseraOptions(left.view()).board?.cardOrder).toEqual({ 'value:Ready': ['New.md'] });
  expect(await vault.read('Test.base')).toBe(original);
  left.editOptions(0, (options) => { options.board = { ...options.board, limits: { 'value:Ready': 3 } }; });
  right.editOptions(0, (options) => { options.board = { ...options.board, collapsed: ['value:Later'] }; });
  await vi.advanceTimersByTimeAsync(500);
  expect(notice).not.toHaveBeenCalled();
  expect(tesseraOptions(parseBase(await vault.read('Test.base')).views[0]).board).toEqual({
    cardOrder: { 'value:Ready': ['New.md'] }, limits: { 'value:Ready': 3 }, collapsed: ['value:Later'],
  });
});

it('preserves an external database edit when a queued definition edit conflicts', async () => {
  const { vault, mount, notice } = await fixture('views: [{ type: table, name: Table }]');
  const controller = mount();
  await vi.advanceTimersByTimeAsync(0);
  controller.editView((view) => { view.name = 'Local edit'; });
  const external = 'views: [{ type: table, name: External edit }]';
  await vault.modify('Test.base', external);
  await vi.advanceTimersByTimeAsync(500);
  expect(await vault.read('Test.base')).toBe(external);
  expect(controller.view()?.name).toBe('External edit');
  expect(notice).toHaveBeenCalledWith(expect.stringContaining('changed before it could be saved'), { kind: 'error' });
});

it('creates a calendar note with a nested datetime property', async () => {
  const { mount, createNote } = await fixture('');
  const calendar = mount({ source: 'views: [{ type: calendar, name: Schedule }]' });
  await calendar.createNote({ 'schedule.starts': '2026-05-14T09:30' });
  expect(createNote).toHaveBeenCalledWith(expect.objectContaining({
    properties: { schedule: { starts: '2026-05-14T09:30' } },
  }));
});
