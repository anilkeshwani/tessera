// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest';
import { createComponent, createSignal } from 'solid-js';
import { render } from 'solid-js/web';
import { StartScreen } from '@/ui/StartScreen';
import { UiImpl } from '@/ui/primitives/ui';
import { platform } from '@/platform/platform';
import type { VaultHost } from '@/platform/vaults';
import { applyLayout, defaultLayout, mergeLayout } from '@/core/skin/layout';

const theme = vi.hoisted(() => {
  let resolve!: () => void;
  const ready = new Promise<void>((r) => { resolve = r; });
  const cancel = vi.fn();
  return { ready, resolve, cancel, apply: vi.fn(() => cancel) };
});
vi.mock('@/features/customize/themes/startTheme', async () => {
  await theme.ready;
  return { applyStartScreenTheme: theme.apply };
});

const disposers: (() => void)[] = [];
function mount(busy: string | null = null) {
  const ui = new UiImpl();
  const prompt = vi.spyOn(ui, 'prompt');
  const host = {
    list: vi.fn(async () => []), pickFolder: vi.fn(async () => null),
    create: vi.fn(async () => ({ id: 'created' })), createDemo: vi.fn(async () => null),
  };
  const [getBusy, setBusy] = createSignal(busy);
  const root = document.createElement('div');
  document.body.append(root);
  const dispose = render(() => createComponent(StartScreen, {
    host: host as unknown as VaultHost, ui, onOpen: vi.fn(), get busy() { return getBusy(); },
  }), root);
  disposers.push(dispose);
  return { root, dispose, ui, prompt, host, setBusy };
}
function key(key: string, target: EventTarget = window) {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, metaKey: platform.isMac, ctrlKey: !platform.isMac });
  target.dispatchEvent(event);
  return event;
}
afterEach(() => {
  disposers.splice(0).reverse().forEach((dispose) => dispose());
  applyLayout(defaultLayout());
  document.body.innerHTML = '';
  vi.clearAllMocks();
});

it('ignores a theme import resolved after the start screen unmounts', async () => {
  const { dispose } = mount();
  dispose();
  theme.resolve();
  await vi.dynamicImportSettled();
  expect(theme.apply).not.toHaveBeenCalled();
});

it('cancels theme work started before unmount', async () => {
  const { dispose } = mount();
  await vi.dynamicImportSettled();
  expect(theme.apply).toHaveBeenCalledTimes(1);
  dispose();
  expect(theme.cancel).toHaveBeenCalledTimes(1);
});

it.each(['console', 'title-page'] as const)('blocks shortcuts in editable targets and modals in %s', async (startScreen) => {
  applyLayout(mergeLayout({ startScreen }));
  const { ui, prompt, host, root } = mount();
  await vi.waitFor(() => expect(root.querySelector('.start-keys')).not.toBeNull());
  for (const tag of ['input', 'textarea', 'select', 'div']) {
    const target = document.createElement(tag);
    if (tag === 'div') target.contentEditable = 'true';
    document.body.append(target);
    key('n', target);
    key('o', target);
  }
  expect(prompt).not.toHaveBeenCalled();
  expect(host.pickFolder).not.toHaveBeenCalled();
  const modal = ui.modal({ content: () => null });
  key('n');
  key('o');
  expect(prompt).not.toHaveBeenCalled();
  expect(host.pickFolder).not.toHaveBeenCalled();
  modal.close();
  expect(key('n').defaultPrevented).toBe(true);
  key('n');
  key('o');
  expect(prompt).toHaveBeenCalledTimes(1);
  expect(host.pickFolder).not.toHaveBeenCalled();
});

it('checks busy state before opening a prompt and holds the guard until it resolves', async () => {
  applyLayout(mergeLayout({ startScreen: 'console' }));
  const { prompt, host, root, setBusy } = mount('opening');
  await vi.waitFor(() => expect(root.querySelector('.start-keys')).not.toBeNull());
  expect(key('n').defaultPrevented).toBe(false);
  expect(prompt).not.toHaveBeenCalled();
  setBusy(null);
  let resolve!: (name: string | null) => void;
  prompt.mockImplementation(() => new Promise((r) => { resolve = r; }));
  key('n');
  key('n');
  key('o');
  root.querySelector<HTMLButtonElement>('.start-secondary-btn')!.click();
  expect(prompt).toHaveBeenCalledTimes(1);
  expect(host.pickFolder).not.toHaveBeenCalled();
  resolve('Test');
  await vi.waitFor(() => expect(host.create).toHaveBeenCalledWith('Test'));
  key('o');
  expect(host.pickFolder).toHaveBeenCalledTimes(1);
});
