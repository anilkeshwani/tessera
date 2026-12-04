// @vitest-environment happy-dom
import { createComponent } from 'solid-js';
import { render } from 'solid-js/web';
import { afterEach, expect, it, vi } from 'vitest';
import type { App } from '@/core/app';
import DatePicker from '@/editor/properties/DatePicker';
import { isoDate } from '@/editor/properties/dateFormat';

const disposers: (() => void)[] = [];
afterEach(() => { disposers.splice(0).forEach((dispose) => dispose()); document.body.replaceChildren(); });

function picker(value: unknown) {
  const host = document.createElement('div');
  document.body.append(host);
  const onChange = vi.fn(), onClose = vi.fn();
  const app = { settings: { store: { editor: { dateFormat: 'YYYY-MM-DD', dateTimeFormat: 'YYYY-MM-DD HH:mm', relativeDates: false } } } } as App;
  disposers.push(render(() => createComponent(DatePicker, { app, anchor: host, value, withTime: true, onChange, onClose }), host));
  const input = document.querySelector<HTMLInputElement>('[aria-label="Date and time"]')!;
  const button = (label: string) => [...document.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === label)!;
  const fill = (text: string) => { input.value = text; input.dispatchEvent(new Event('input', { bubbles: true })); };
  return { input, button, fill, onChange, onClose };
}

it.each(['2026-12-04T14:30:45.123Z', '2026-12-04 14:30:00', '2026-02-30T14:30:00', 'unknown date', '   '])('keeps unchanged values without saving: %s', (value) => {
  const view = picker(value);
  expect(view.input.value).not.toBe('');
  view.button('Apply').click();
  expect(view.onChange).not.toHaveBeenCalled();
  expect(view.onClose).toHaveBeenCalledOnce();
});

it('keeps invalid text visible and rejects an invalid replacement', () => {
  const view = picker('unknown date');
  expect(view.input.value).toBe('unknown date');
  view.fill('2026-02-30');
  view.button('Apply').click();
  expect(view.onChange).not.toHaveBeenCalled();
  expect(view.onClose).not.toHaveBeenCalled();
  expect(view.input.getAttribute('aria-invalid')).toBe('true');
  view.fill('2026-12-05T15:45');
  view.button('Apply').click();
  expect(isoDate(view.onChange.mock.calls[0][0], true)).toBe('2026-12-05T15:45');
});

it.each(['clear', 'erase'])('clears an invalid value only on an explicit %s', (action) => {
  const view = picker('unknown date');
  if (action === 'erase') view.fill('');
  view.button(action === 'erase' ? 'Apply' : 'Clear').click();
  expect(view.onChange).toHaveBeenCalledExactlyOnceWith(null);
});

it('saves a time edit when the date text stays unchanged', () => {
  const view = picker('2026-12-04T14:30:00');
  const time = document.querySelector<HTMLInputElement>('[aria-label="Time"]')!;
  time.value = '16:45';
  time.dispatchEvent(new Event('input', { bubbles: true }));
  view.button('Apply').click();
  expect(isoDate(view.onChange.mock.calls[0][0], true)).toBe('2026-12-04T16:45');
});
