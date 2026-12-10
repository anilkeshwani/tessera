// @vitest-environment happy-dom
import { afterEach, expect, it } from 'vitest';
import { Suspense, type Component } from 'solid-js';
import { createComponent, render } from 'solid-js/web';
import { lazyComponent } from '@/ui/lazyComponent';

afterEach(() => document.body.replaceChildren());

function setup() {
  let resolve!: () => void;
  let loads = 0;
  const Late = lazyComponent<Component<{ text: string }>>(() => {
    loads++;
    return new Promise((r) => (resolve = () => r({ default: (p) => document.createTextNode(p.text) })));
  });
  const mount = (text: string) => {
    const host = document.body.appendChild(document.createElement('div'));
    const dispose = render(() => createComponent(Suspense, { get children() { return createComponent(Late, { text }); } }), host);
    return { host, dispose };
  };
  return { mount, resolve: () => resolve(), loads: () => loads };
}
const settle = () => new Promise((r) => setTimeout(r, 10));

it('renders in a boundary that started waiting after the first one was disposed', async () => {
  const s = setup();
  const first = s.mount('first');
  const second = s.mount('second');
  first.dispose();
  s.resolve();
  await settle();
  expect(second.host.textContent).toBe('second');
  expect(s.loads()).toBe(1);
});

it('renders every live instance and loads the chunk once', async () => {
  const s = setup();
  const a = s.mount('a');
  const b = s.mount('b');
  s.resolve();
  await settle();
  expect([a.host.textContent, b.host.textContent]).toEqual(['a', 'b']);
  expect(s.mount('c').host.textContent).toBe('c');
  expect(s.loads()).toBe(1);
});
