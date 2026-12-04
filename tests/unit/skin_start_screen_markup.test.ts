// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest';
import { createComponent } from 'solid-js';
import { render } from 'solid-js/web';
import { StartScreen } from '@/ui/StartScreen';
import { UiImpl } from '@/ui/primitives/ui';
import { applyLayout, defaultLayout, mergeLayout } from '@/core/skin/layout';
import type { VaultHost } from '@/platform/vaults';
import { markVaultOpened, resetSessionState } from '@/features/skin/shell/sessionState';

vi.mock('@/features/customize/themes/startTheme', () => ({ applyStartScreenTheme: () => () => {} }));

const SKIN_PARTS = '.start-version, .start-readout, .start-foot, .start-lede, .start-hint, .start-keys, .start-leader';
const disposers: (() => void)[] = [];

function mount(vaults: { id: string; name: string }[] = [{ id: 'a', name: 'Alpha' }]) {
  const host = {
    list: vi.fn(async () => vaults.map((v) => ({ ...v, location: 'here', lastOpened: 1 }))),
    pickFolder: vi.fn(async () => null),
    create: vi.fn(),
    createDemo: vi.fn(),
  };
  const root = document.createElement('div');
  document.body.append(root);
  disposers.push(render(() => createComponent(StartScreen, { host: host as unknown as VaultHost, ui: new UiImpl(), onOpen: vi.fn(), busy: null }), root));
  return { root, panel: () => root.querySelector<HTMLElement>('.start-panel')! };
}

afterEach(() => {
  disposers.splice(0).reverse().forEach((d) => d());
  applyLayout(defaultLayout());
  document.body.innerHTML = '';
  resetSessionState();
});

it('ships no skin markup in the default layout and loads nothing for it', async () => {
  const { root, panel } = mount();
  await vi.waitFor(() => expect(root.querySelector('.start-vault')).not.toBeNull());
  await vi.dynamicImportSettled();
  expect(root.querySelectorAll(SKIN_PARTS)).toHaveLength(0);
  expect(root.querySelector('[data-start-key]')).not.toBeNull();
  expect(root.querySelector('[aria-keyshortcuts]')).toBeNull();
  expect(panel().hasAttribute('data-skin-ready')).toBe(false);
});

it('adds the console parts once the layout module arrives, and the panel is marked ready', async () => {
  applyLayout(mergeLayout({ startScreen: 'console' }));
  const { root, panel } = mount();
  await vi.waitFor(() => expect(root.querySelector('.start-lede')).not.toBeNull());
  expect(panel().hasAttribute('data-skin-ready')).toBe(true);
  expect([...root.querySelectorAll('.start-readout dt')].map((e) => e.textContent)).toEqual(['Version', 'Ready in', 'Vaults']);
  expect(root.querySelector('.start-readout div:last-child dd')?.textContent).toBe('1');
  expect(root.querySelector('.start-version')?.textContent).toMatch(/^Version \S+$/);
  expect(root.querySelector('.start-foot .start-note svg')).not.toBeNull();
  expect(root.querySelector('.start-recent-head .start-hint')?.getAttribute('aria-hidden')).toBe('true');
  const primary = root.querySelector('.start-primary')!;
  expect(primary.querySelector('.start-keys')?.getAttribute('aria-hidden')).toBe('true');
  expect(primary.getAttribute('aria-keyshortcuts')).toMatch(/^(Meta|Control)\+O$/);
  expect(root.querySelector('.start-secondary-btn[data-start-key]')?.getAttribute('aria-keyshortcuts')).toMatch(/\+N$/);
  expect(root.querySelector('[data-testid="create-demo"]')?.hasAttribute('aria-keyshortcuts')).toBe(false);
});

it('prints no shortcuts in the mosaic layout but still adds its lede and footer', async () => {
  applyLayout(mergeLayout({ startScreen: 'mosaic' }));
  const { root } = mount();
  await vi.waitFor(() => expect(root.querySelector('.start-lede')).not.toBeNull());
  expect(root.querySelector('.start-foot')).not.toBeNull();
  expect(root.querySelectorAll('.start-keys, .start-leader, [aria-keyshortcuts]')).toHaveLength(0);
});

it('follows the vault count and removes every added part when the layout returns to default', async () => {
  applyLayout(mergeLayout({ startScreen: 'title-page' }));
  const { root, panel } = mount([]);
  await vi.waitFor(() => expect(root.querySelector('.start-readout')).not.toBeNull());
  await vi.waitFor(() => expect(root.querySelector('.start-readout div:last-child dd')?.textContent).toBe('0'));
  expect(root.querySelector('.start-recent')).toBeNull();
  applyLayout(defaultLayout());
  await vi.waitFor(() => expect(root.querySelectorAll(SKIN_PARTS)).toHaveLength(0));
  expect(root.querySelector('[aria-keyshortcuts]')).toBeNull();
  expect(panel().hasAttribute('data-skin-ready')).toBe(true);
  applyLayout(mergeLayout({ startScreen: 'console' }));
  await vi.waitFor(() => expect(root.querySelectorAll('.start-readout')).toHaveLength(1));
});

it('loads the layout module when the layout turns on after mount', async () => {
  const { root } = mount();
  await vi.waitFor(() => expect(root.querySelector('.start-vault')).not.toBeNull());
  applyLayout(mergeLayout({ startScreen: 'console' }));
  await vi.waitFor(() => expect(root.querySelector('.start-keys')).not.toBeNull());
  expect(root.querySelectorAll('.start-readout')).toHaveLength(1);
});

it('omits the launch time on a start screen reached after a vault was open', async () => {
  applyLayout(mergeLayout({ startScreen: 'console' }));
  markVaultOpened();
  const { root } = mount();
  await vi.waitFor(() => expect(root.querySelector('.start-lede')).not.toBeNull());
  expect([...root.querySelectorAll('.start-readout dt')].map((e) => e.textContent)).toEqual(['Version', 'Vaults']);
});
