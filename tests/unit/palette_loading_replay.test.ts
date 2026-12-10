// @vitest-environment happy-dom
import { createComponent } from 'solid-js';
import { render } from 'solid-js/web';
import { afterEach, expect, it, vi } from 'vitest';
import type { App } from '@/core/app';
import { PaletteView } from '@/features/core/palette/PaletteView';
import type { KeyLike, PaletteEvent } from '@/features/core/palette/types';

const { choose, provider } = vi.hoisted(() => {
  const choose = vi.fn();
  return { choose, provider: (scope: string) => ({
    query(q: string) {
      if (q === 'lose focus') (document.activeElement as HTMLElement)?.blur();
      return { sections: [{ id: scope, items: [q, q + ' second'] }], matches: 2, total: 2 };
    },
    render: (item: string) => item,
    choose: (item: string) => choose(scope, item),
    hints: [], noun: scope, emptyText: 'Empty',
  }) };
});
vi.mock('@/features/core/palette/commandsProvider', () => ({ createCommandsProvider: () => provider('commands') }));
vi.mock('@/features/core/palette/notesProvider', () => ({ createNotesProvider: () => provider('notes') }));
vi.mock('@/features/core/palette/tagsProvider', () => ({ createTagsProvider: () => provider('tags') }));
vi.mock('@/features/core/palette/headingsProvider', () => ({ createHeadingsProvider: () => provider('headings') }));
vi.mock('@/features/core/palette/settingsProvider', () => ({ createSettingsProvider: () => provider('settings') }));

const key = (key: string): KeyLike => ({ key, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false });
const text = (text: string): PaletteEvent => ({ text, isComposing: false });
const disposers: (() => void)[] = [];
afterEach(() => { disposers.splice(0).forEach((f) => f()); document.body.replaceChildren(); choose.mockClear(); });

async function replay(events: PaletteEvent[]) {
  const host = document.createElement('div');
  document.body.append(host);
  const close = vi.fn();
  // The final snapshot lets these events exercise both initialization contracts.
  const init = { text: events.filter((e) => 'text' in e).at(-1)?.text ?? '', events };
  disposers.push(render(() => createComponent(PaletteView, { app: { commands: { os: 'mac' } } as unknown as App, scope: 'commands', init, close, register: () => {} }), host));
  await Promise.resolve();
  return { host, close };
}

it('stops after the first Enter closes the palette', async () => {
  const { close } = await replay([text('toggle'), key('Enter'), key('Enter')]);
  expect(choose.mock.calls).toEqual([['commands', 'toggle']]);
  expect(close).toHaveBeenCalledTimes(1);
});

it('runs Enter in its original scope before later input switches scope', async () => {
  await replay([text('toggle'), key('Enter'), text('/Plan')]);
  expect(choose.mock.calls).toEqual([['commands', 'toggle']]);
});

it('interleaves scope prefixes, navigation and text changes', async () => {
  await replay([text('/'), text('/P'), text('/Pl'), text('/Plan'), key('ArrowDown'), key('Enter')]);
  expect(choose.mock.calls).toEqual([['notes', 'Plan second']]);
});

it('stops replay when an input update moves focus away', async () => {
  const { close } = await replay([text('lose focus'), key('Enter')]);
  expect(choose).not.toHaveBeenCalled();
  expect(close).not.toHaveBeenCalled();
});

it('keeps scope changes across Tab and a later replacement of the shell text', async () => {
  await replay([text('/Plan'), key('Tab'), text('/Plans'), text('@field notes'), key('Enter')]);
  expect(choose.mock.calls).toEqual([['tags', 'field notes']]);
});

it('parses a prefix when IME composition ends', async () => {
  await replay([{ text: '@field', isComposing: true }, text('@field'), key('Enter')]);
  expect(choose.mock.calls).toEqual([['tags', 'field']]);
});

it('returns to the opening scope on Backspace after consuming a prefix', async () => {
  await replay([text('/'), key('Backspace'), text(''), text('toggle'), key('Enter')]);
  expect(choose.mock.calls).toEqual([['commands', 'toggle']]);
});
