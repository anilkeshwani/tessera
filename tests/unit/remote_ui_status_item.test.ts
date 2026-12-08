// @vitest-environment happy-dom
import { afterEach, expect, it } from 'vitest';
import { createSignal } from 'solid-js';
import { createComponent, render } from 'solid-js/web';
import type { App } from '@/core/app';
import { setPendingChanges } from '@/core/remote/pendingCount';
import type { RemoteVaultStatus } from '@/platform/tesseraNative';
import { RemoteStatusItem } from '@/features/remote/RemoteStatusItem';

afterEach(() => document.body.replaceChildren());

it('shows journaled notes and queued settings writes as one count', () => {
  const app = {} as App;
  const [status, setStatus] = createSignal<RemoteVaultStatus | null>({ state: 'offline', pending: 0, stderr: [] });
  const host = document.body.appendChild(document.createElement('div'));
  const dispose = render(() => createComponent(RemoteStatusItem, { app, host: 'box', store: { status, dispose: () => {} }, onOpen: () => {} }), host);
  const pending = () => host.querySelector('.rv-status-pending')?.textContent ?? '';
  expect(pending()).toBe('');
  setPendingChanges(app, 1);
  expect(pending()).toBe('1 change waiting');
  setStatus({ state: 'offline', pending: 2, stderr: [] });
  expect(pending()).toBe('3 changes waiting');
  setPendingChanges(app, 0);
  setStatus({ state: 'connected', pending: 0, stderr: [] });
  expect(pending()).toBe('');
  dispose();
});
