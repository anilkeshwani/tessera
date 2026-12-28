// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest';
import { createComponent } from 'solid-js';
import { render } from 'solid-js/web';
import type { SettingsTab } from '@/ui/api';

vi.mock('@/ui/Icon', () => ({ Icon: () => null }));

import { SettingsWindow } from '@/features/core/settings/SettingsWindow';

afterEach(() => document.body.replaceChildren());

const tab = (id: string, section: 'options' | 'features' = 'options') => ({ id, title: id, section, component: () => null }) as unknown as SettingsTab;
// Plugins, sync and feature toggles sort ahead of General inside their own groups.
const tabs = [tab('plugins'), tab('sync', 'features'), tab('features'), tab('editor'), tab('general')];

function active(initial?: string): string | undefined {
  const host = document.body.appendChild(document.createElement('div'));
  const dispose = render(() => createComponent(SettingsWindow, { tabs: () => tabs, initial, close: () => {}, mobile: false }), host);
  const id = host.querySelector<HTMLElement>('.settings-nav-item.is-active')?.dataset.tab;
  expect(host.querySelector<HTMLElement>('.settings-nav-item')!.dataset.tab).toBe('general');
  dispose();
  host.remove();
  return id;
}

it('opens on the first section in the nav', () => {
  expect(active()).toBe('general');
});

it('opens on the section a caller names', () => {
  expect(active('sync')).toBe('sync');
});
