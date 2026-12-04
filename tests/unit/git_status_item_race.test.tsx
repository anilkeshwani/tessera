// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest';
import { createComponent, createSignal } from 'solid-js';
import { render } from 'solid-js/web';
import type { App } from '@/core/app';
import type { GitStore } from '@/features/git/api';
import type { GitStatus } from '@/platform/gitNative';

let release!: () => void;
const gate = new Promise<void>((r) => (release = r));
vi.mock('@/features/git/entryMenu', async () => {
  await gate;
  return { statusMenu: () => [{ label: 'Open source control' }] };
});
vi.mock('@/features/git/flows', () => ({ createGitFlows: () => ({}) }));
vi.mock('@/ui/Icon', () => ({ Icon: () => null }));

import { GitStatusItem } from '@/features/git/statusItem';

const status = { branch: 'main', head: 'abc1234', upstream: null, ahead: 0, behind: 0, describe: null, operation: null, stashCount: 0, files: [] } as GitStatus;
afterEach(() => document.body.replaceChildren());

it('drops a menu whose model finished loading after the status item was disposed', async () => {
  const menu = vi.fn();
  const app = { ui: { menu }, workspace: { activeFile: () => null }, commands: { execute: vi.fn(), keyLabel: () => undefined } } as unknown as App;
  const [s] = createSignal<GitStatus | null>(status);
  const store = { repo: () => ({ root: '/r' }), status: s, busy: () => null, toRepoPath: (p: string) => p } as unknown as GitStore;
  const host = document.body.appendChild(document.createElement('div'));
  const dispose = render(() => createComponent(GitStatusItem, { app, store, deps: { openDiff: () => {}, openHistory: () => {} } }), host);
  host.querySelector<HTMLButtonElement>('button[aria-haspopup="menu"]')!.click();
  dispose();
  release();
  await new Promise((r) => setTimeout(r, 20));
  expect(menu).not.toHaveBeenCalled();
});
