// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { installFocusTile } from '@/features/skin/shell/focusTile';

let dispose: (() => void) | undefined;

afterEach(() => {
  dispose?.();
  dispose = undefined;
  document.body.replaceChildren();
});

function surface(className: string, parent: HTMLElement = document.body) {
  const container = document.createElement('div');
  container.className = className;
  const input = document.createElement('input');
  container.append(input);
  parent.append(container);
  return { container, input };
}

function marked() {
  return [...document.querySelectorAll('[data-focus-within="true"]')];
}

const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
/** The tracker rechecks in the frame after a key or click, which is how a pane closes without focusout. */
const nextFrame = () => new Promise<void>((resolve) => requestAnimationFrame(() => setTimeout(resolve, 0)));

describe('focus tile surface tracking', () => {
  it('moves the single marker between a group and a sidebar', () => {
    const first = surface('ws-group');
    const second = surface('ws-sidebar');
    dispose = installFocusTile();

    first.input.focus();
    expect(marked()).toEqual([first.container]);
    second.input.focus();
    expect(marked()).toEqual([second.container]);
    expect(first.container.hasAttribute('data-focus-within')).toBe(false);
  });

  it('clears the marker when focus leaves to body', async () => {
    const pane = surface('ws-group');
    dispose = installFocusTile();
    pane.input.focus();
    pane.input.blur();
    await settle();

    expect(document.activeElement).toBe(document.body);
    expect(marked()).toEqual([]);
    expect(pane.container.hasAttribute('data-focus-within')).toBe(false);
  });

  it('clears a removed container even without a focusout event', async () => {
    const pane = surface('ws-group');
    dispose = installFocusTile();
    pane.input.focus();
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'w' }));
    pane.container.remove();
    await nextFrame();
    await settle();

    expect(marked()).toEqual([]);
    expect(pane.container.hasAttribute('data-focus-within')).toBe(false);
  });

  it('clears the marker when only the focused child is removed', async () => {
    const pane = surface('ws-sidebar');
    dispose = installFocusTile();
    pane.input.focus();
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'w' }));
    pane.input.remove();
    await nextFrame();
    await settle();

    expect(marked()).toEqual([]);
  });

  it('marks only the closest nested container', () => {
    const outer = surface('ws-sidebar');
    const inner = surface('ws-group', outer.container);
    dispose = installFocusTile();
    outer.input.focus();
    expect(marked()).toEqual([outer.container]);
    inner.input.focus();
    expect(marked()).toEqual([inner.container]);
    outer.input.focus();
    expect(marked()).toEqual([outer.container]);
  });

  it('follows a modal and clears its marker when it closes to body', async () => {
    const pane = surface('ws-group');
    const modal = surface('modal modal-suggest');
    dispose = installFocusTile();
    pane.input.focus();
    modal.input.focus();
    expect(marked()).toEqual([modal.container]);
    modal.container.remove();
    await settle();
    expect(marked()).toEqual([]);
    expect(modal.container.hasAttribute('data-focus-within')).toBe(false);
    pane.input.focus();
    expect(marked()).toEqual([pane.container]);
  });

  it('recognizes mobile drawers, main content and sheets', () => {
    dispose = installFocusTile();
    for (const name of ['mb-main', 'mb-drawer', 'sheet']) {
      const pane = surface(name);
      pane.input.focus();
      expect(marked()).toEqual([pane.container]);
    }
  });

  it('initializes from existing focus and removes stale markers', () => {
    const old = surface('ws-sidebar');
    const pane = surface('ws-group');
    old.container.setAttribute('data-focus-within', 'true');
    pane.input.focus();
    dispose = installFocusTile();
    expect(marked()).toEqual([pane.container]);
  });

  it('cleans up listeners, observers and queued updates on disposal', async () => {
    const first = surface('ws-group');
    const second = surface('ws-sidebar');
    dispose = installFocusTile();
    first.input.focus();
    first.input.blur();
    dispose();
    second.input.focus();
    first.container.remove();
    await settle();
    expect(marked()).toEqual([]);
  });
});
