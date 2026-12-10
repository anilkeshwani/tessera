// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest';
import { createComponent, render } from 'solid-js/web';
import type { App } from '@/core/app';
import { DateField } from '@/editor/properties/DateField';

const gate = vi.hoisted(() => {
  let open!: () => void;
  const opened = new Promise<void>((r) => (open = r));
  return { open, opened };
});

vi.mock('@/editor/properties/DatePicker', async () => {
  await gate.opened;
  return { default: () => Object.assign(document.createElement('div'), { className: 'fake-picker' }) };
});

afterEach(() => document.body.replaceChildren());
const settle = () => new Promise((r) => setTimeout(r, 10));

it('opens the picker of a date field whose sibling was removed while both pickers were loading', async () => {
  const app = { settings: { store: { editor: {} } } } as unknown as App;
  const field = (label: string) => {
    const host = document.body.appendChild(document.createElement('div'));
    const dispose = render(() => createComponent(DateField, { app, value: null, withTime: false, label, onChange: () => {} }), host);
    return { host, dispose, button: host.querySelector<HTMLButtonElement>('.pp-date-display')! };
  };
  const a = field('Start');
  const b = field('Due');
  a.button.click();
  b.button.click();
  await settle();
  a.dispose();
  gate.open();
  await settle();
  expect(b.host.querySelectorAll('.fake-picker')).toHaveLength(1);
  b.dispose();
});
