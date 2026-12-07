// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest';
import { createComponent, createSignal } from 'solid-js';
import { render } from 'solid-js/web';
import type { SettingsTab } from '@/ui/api';

vi.mock('@/ui/Icon', () => ({ Icon: () => null }));

import { SettingsWindow } from '@/features/core/settings/SettingsWindow';

afterEach(() => document.body.replaceChildren());

it('hides a zero count and reads the count once per change', () => {
  const [n, setN] = createSignal(0);
  const count = vi.fn(() => ({ n: n(), unit: 'installed' }));
  const tab = { id: 'demo-tab', title: 'Demo', count, component: () => null } as unknown as SettingsTab;
  const host = document.body.appendChild(document.createElement('div'));
  const dispose = render(() => createComponent(SettingsWindow, { tabs: () => [tab], close: () => {}, mobile: true }), host);
  const item = () => host.querySelector<HTMLButtonElement>('[data-tab="demo-tab"]')!;
  expect(item().querySelector('.settings-nav-count')).toBeNull();
  expect(item().getAttribute('aria-label')).toBeNull();
  count.mockClear();
  setN(2);
  expect(count).toHaveBeenCalledTimes(1);
  expect(item().querySelector('.settings-nav-count')!.textContent).toBe('2');
  expect(item().getAttribute('aria-label')).toBe('Demo, 2 installed');
  dispose();
});
