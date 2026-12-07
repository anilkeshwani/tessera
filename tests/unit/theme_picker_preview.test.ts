// @vitest-environment happy-dom
import { createComponent } from 'solid-js';
import { render } from 'solid-js/web';
import { afterEach, expect, it, vi } from 'vitest';
import type { App } from '@/core/app';
import { ThemePicker } from '@/features/customize/themes/ThemesTab';

const { preview, themes } = vi.hoisted(() => ({ preview: vi.fn(), themes: vi.fn(() => [{ key: 'builtin:mosaic', name: 'Mosaic' }]) }));
vi.mock('@/features/customize/themes/index', () => ({
  themeControllerReady: async () => ({ themes, active: () => '', preview }),
}));
vi.mock('@/features/customize/themes/cardPreview', () => ({ loadCardLooks: async () => ({}) }));

let dispose: (() => void) | undefined;
afterEach(() => { dispose?.(); document.body.replaceChildren(); preview.mockClear(); });
const move = (target: Element, x: number, y: number) => target.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerType: 'mouse', clientX: x, clientY: y }));

async function mount() {
  const host = document.createElement('div');
  document.body.append(host);
  dispose = render(() => createComponent(ThemePicker, { app: { fs: {}, platform: {} } as App }), host);
  const vanilla = '[data-theme-key=""] .cz-card';
  await vi.waitFor(() => expect(host.querySelector(vanilla)).not.toBeNull());
  return { card: host.querySelector(vanilla)!, heading: host.querySelector('.cz-family-title')!, picker: host.querySelector('.cz-picker')! };
}

it('ends the preview on real movement onto a heading or blank picker space', async () => {
  const { card, heading, picker } = await mount();
  move(card, 10, 10);
  expect(preview).toHaveBeenLastCalledWith('');
  move(heading, 10, 10);
  expect(preview).toHaveBeenLastCalledWith('');
  move(heading, 11, 10);
  expect(preview).toHaveBeenLastCalledWith(null);
  move(card, 20, 20);
  move(picker, 25, 25);
  expect(preview).toHaveBeenLastCalledWith(null);
});

it('clears preview on window blur and permits the same card to preview again', async () => {
  const { card } = await mount();
  move(card, 10, 10);
  window.dispatchEvent(new Event('blur'));
  expect(preview).toHaveBeenLastCalledWith(null);
  move(card, 11, 10);
  expect(preview).toHaveBeenLastCalledWith('');
  dispose?.();
  preview.mockClear();
  window.dispatchEvent(new Event('blur'));
  expect(preview).not.toHaveBeenCalled();
});

it('offers Vanilla while theme discovery has no results', async () => {
  themes.mockReturnValue([]);
  try {
    const { card } = await mount();
    expect(card.getAttribute('aria-label')).toBe('Use theme Vanilla');
  } finally {
    themes.mockRestore();
  }
});
