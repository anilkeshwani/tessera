// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest';
import type { App } from '@/core/app';
import { mountBacklinksInDocument } from '@/editor/live/backlinksFooter';

const gate = vi.hoisted(() => {
  let open!: () => void;
  const opened = new Promise<void>((r) => (open = r));
  return { open, opened };
});

vi.mock('@/editor/deps', () => ({
  loadPanes: async () => {
    await gate.opened;
    return { BacklinksInDocument: (p: { path: string }) => document.createTextNode(`links for ${p.path}`) };
  },
}));

afterEach(() => document.body.replaceChildren());

it('renders a backlinks widget built while the old one is destroyed mid-load', async () => {
  const app = {} as App;
  const first = document.body.appendChild(document.createElement('div'));
  const second = document.body.appendChild(document.createElement('div'));
  const disposeFirst = mountBacklinksInDocument(first, app, 'a.md');
  // CodeMirror builds the replacement widget before it destroys the old one.
  mountBacklinksInDocument(second, app, 'b.md');
  disposeFirst();
  gate.open();
  await new Promise((r) => setTimeout(r, 10));
  expect(second.textContent).toBe('links for b.md');
});
