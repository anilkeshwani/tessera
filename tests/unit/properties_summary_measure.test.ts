// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { createComponent, render } from 'solid-js/web';
import type { App } from '@/core/app';
import { MemoryFS } from '@/core/fs/memory';
import { SettingsStore } from '@/core/settings';
import PropertySummary from '@/editor/properties/PropertySummary';

const restore: (() => void)[] = [];
afterEach(() => { for (const fn of restore.splice(0)) fn(); });

function stub(proto: object, name: string, get: (this: HTMLElement) => number): void {
  const previous = Object.getOwnPropertyDescriptor(proto, name);
  Object.defineProperty(proto, name, { configurable: true, get });
  restore.push(() => (previous ? Object.defineProperty(proto, name, previous) : delete (proto as Record<string, unknown>)[name]));
}

function boxes(width: (el: HTMLElement) => number): void {
  const previous = HTMLElement.prototype.getBoundingClientRect;
  HTMLElement.prototype.getBoundingClientRect = function () { return new DOMRect(0, 0, width(this), 20); };
  restore.push(() => { HTMLElement.prototype.getBoundingClientRect = previous; });
}

describe('collapsed properties summary', () => {
  it('settles when the +N label width decides whether the last chip fits', async () => {
    // Eight 50 px tag chips on a 435 px line (no stylesheet, so no gap). Eight chips plus the label need 440 px
    // while the label reads "+16" (eight shown) but 430 px while it reads "+17" (seven shown), so a measure
    // that reacts to its own label change alternates between seven and eight chips forever.
    let reads = 0;
    stub(HTMLElement.prototype, 'offsetWidth', function () {
      if (this.classList.contains('pp-summary-rest')) {
        if (++reads > 500) throw new Error('measure loop');
        return this.textContent === '+16' ? 40 : 30;
      }
      return this.classList.contains('pp-summary-chip') ? 50 : 0;
    });
    stub(HTMLElement.prototype, 'clientWidth', function () { return this.classList.contains('pp-summary') ? 435 : 0; });
    boxes((el) => el.clientWidth || el.offsetWidth);
    const errors: unknown[] = [];
    const onError = (e: ErrorEvent) => errors.push(e.error);
    window.addEventListener('error', onError);
    restore.push(() => window.removeEventListener('error', onError));

    const app = { settings: new SettingsStore(new MemoryFS('Synthetic summary')) } as unknown as App;
    const data = { tags: Array.from({ length: 8 }, (_, i) => `topic-${i}`), ...Object.fromEntries(Array.from({ length: 16 }, (_, i) => [`field${i}`, { nested: i }])) };
    const host = document.body.appendChild(document.createElement('div'));
    const dispose = render(() => createComponent(PropertySummary, { app, data }), host);
    restore.push(() => { dispose(); host.remove(); });
    for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));

    expect(errors).toEqual([]);
    expect(reads).toBeLessThan(50);
    const shown = host.querySelectorAll('.pp-summary-chip:not(.is-hidden)').length;
    expect([7, 8]).toContain(shown);
    expect(host.querySelector('.pp-summary-rest')!.textContent).toBe(`+${24 - shown}`);
  });

  it('reserves fractional chip widths so the +N label fits completely', async () => {
    boxes((el) => el.classList.contains('pp-summary') ? 435 : el.classList.contains('pp-summary-chip') ? 50.4 : 32.4);
    const app = { settings: new SettingsStore(new MemoryFS('Fractional summary')) } as unknown as App;
    const data = { tags: Array.from({ length: 8 }, (_, i) => `topic-${i}`), nested: { field: 1 } };
    const host = document.body.appendChild(document.createElement('div'));
    const dispose = render(() => createComponent(PropertySummary, { app, data }), host);
    restore.push(() => { dispose(); host.remove(); });
    await new Promise((r) => setTimeout(r, 0));
    expect(host.querySelectorAll('.pp-summary-chip:not(.is-hidden)')).toHaveLength(7);
    expect(host.querySelector('.pp-summary-rest')!.textContent).toBe('+2');
  });
});
