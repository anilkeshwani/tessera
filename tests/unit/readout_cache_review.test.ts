// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest';
import { createSignal } from 'solid-js';
import { render } from 'solid-js/web';
import type { App } from '@/core/app';
import type { StatusBarItem } from '@/ui/api';
import { installReadout } from '@/features/skin/shell/readout';

const disposers: (() => void)[] = [];
afterEach(() => {
  disposers.splice(0).reverse().forEach((dispose) => dispose());
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it('reuses vault totals on key-to-paint refreshes and invalidates them on vault and graph events', () => {
  vi.useFakeTimers();
  const channels: { port1: { onmessage?: () => void } }[] = [];
  vi.stubGlobal('MessageChannel', class {
    port1 = { onmessage: undefined as (() => void) | undefined, close: vi.fn() };
    port2 = { postMessage: () => this.port1.onmessage?.(), close: vi.fn() };
    constructor() { channels.push(this); }
  });
  vi.stubGlobal('requestAnimationFrame', (fn: FrameRequestCallback) => { fn(0); return 1; });
  const vaultEvents = new Map<string, () => void>();
  const metadataEvents = new Map<string, () => void>();
  const on = (events: Map<string, () => void>) => (name: string, fn: () => void) => {
    events.set(name, fn);
    return () => { events.delete(name); };
  };
  let paths = ['a.md', 'b.md'];
  const markdownFiles = vi.fn(() => paths.map((path) => ({ path })));
  const links = new Map([['a.md', new Map([['b.md', 1]])]]);
  const items: StatusBarItem[] = [];
  const [activeFile, setActiveFile] = createSignal<string | null>(null);
  const app = {
    vault: { markdownFiles, on: on(vaultEvents), get: () => null },
    metadata: { resolvedLinks: links, on: on(metadataEvents), getCache: () => null },
    commands: { on: () => () => {} },
    workspace: { activeFile, activeEditor: () => null, activeLeaf: () => null, registerStatusBarItem: (item: StatusBarItem) => { items.push(item); return () => {}; } },
  } as unknown as App;
  const dispose = installReadout(app);
  disposers.push(dispose);
  const host = document.createElement('div');
  document.body.append(host);
  disposers.push(render(items.find((item) => item.id === 'readout:vault')!.component, host));
  expect(host.textContent).toContain('2 notes 1 link');
  const sample = () => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'x' }));
    vi.advanceTimersByTime(300);
  };
  for (let i = 0; i < 20; i++) sample();
  expect(channels).toHaveLength(1);
  expect(markdownFiles).toHaveBeenCalledTimes(1);
  paths = [...paths, 'c.md'];
  vaultEvents.get('create')!();
  sample();
  expect(host.textContent).toContain('3 notes 1 link');
  links.get('a.md')!.set('c.md', 1);
  metadataEvents.get('resolved')!();
  sample();
  expect(host.textContent).toContain('3 notes 2 links');
  expect(markdownFiles).toHaveBeenCalledTimes(3);
  vaultEvents.get('modify')!();
  sample();
  expect(markdownFiles).toHaveBeenCalledTimes(3);
  for (const event of ['rename', 'delete', 'loaded']) {
    vaultEvents.get(event)!();
    sample();
  }
  expect(markdownFiles).toHaveBeenCalledTimes(6);
  setActiveFile('a.md');
  paths = ['a.md'];
  vaultEvents.get('delete')!();
  sample();
  expect(markdownFiles).toHaveBeenCalledTimes(6);
  setActiveFile(null);
  sample();
  expect(host.textContent).toContain('1 note 0 links');
  expect(markdownFiles).toHaveBeenCalledTimes(7);
  dispose();
  expect(vaultEvents.size).toBe(0);
  expect(metadataEvents.size).toBe(0);
});

it('hides the caret and selection figures in reading view, which has neither', () => {
  vi.useFakeTimers();
  const items: StatusBarItem[] = [];
  const [mode, setMode] = createSignal<'live' | 'reading'>('live');
  const cm = { state: { selection: { main: { head: 5 }, ranges: [{ from: 0, to: 216 }] }, doc: { lineAt: () => ({ number: 3, from: 0 }) } } };
  const app = {
    vault: { markdownFiles: () => [], on: () => () => {}, get: () => null },
    metadata: { resolvedLinks: new Map(), on: () => () => {}, getCache: () => null },
    commands: { on: () => () => {} },
    workspace: {
      activeFile: () => 'a.md',
      activeEditor: () => ({ cm }),
      activeLeaf: () => ({ viewState: () => ({ state: { mode: mode() } }) }),
      registerStatusBarItem: (item: StatusBarItem) => { items.push(item); return () => {}; },
    },
  } as unknown as App;
  disposers.push(installReadout(app));
  const host = document.createElement('div');
  document.body.append(host);
  disposers.push(render(items.find((item) => item.id === 'readout:selection')!.component, host));
  expect(host.textContent).toContain('selected 216');
  setMode('reading');
  vi.advanceTimersByTime(300);
  expect(host.textContent).toBe('');
});
