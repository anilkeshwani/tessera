// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest';
import { createComponent, render } from 'solid-js/web';
import { watchOverflow } from '@/editor/properties/overflowFade';
import { hideTooltip, hideTooltipWithin, showTooltip, TooltipLayer } from '@/ui/primitives/Tooltip';

afterEach(() => { hideTooltip(); vi.useRealTimers(); document.body.replaceChildren(); });

it('keeps a toolbar tooltip when an unrelated properties block is destroyed', () => {
  vi.useFakeTimers();
  const host = document.body.appendChild(document.createElement('div'));
  const properties = document.body.appendChild(document.createElement('div'));
  const toolbar = document.body.appendChild(document.createElement('div'));
  const button = toolbar.appendChild(document.createElement('button'));
  const dispose = render(() => createComponent(TooltipLayer, {}), host);
  const stop = watchOverflow(properties);
  showTooltip(button, 'Bold (⌘B)');
  stop();
  vi.advanceTimersByTime(500);
  expect(document.querySelector('[role="tooltip"]')?.textContent).toBe('Bold (⌘B)');
  hideTooltipWithin(toolbar);
  expect(document.querySelector('[role="tooltip"]')).toBeNull();
  dispose();
});

it('cancels a pending tooltip when its own block is destroyed', () => {
  vi.useFakeTimers();
  const host = document.body.appendChild(document.createElement('div'));
  const button = host.appendChild(document.createElement('button'));
  const dispose = render(() => createComponent(TooltipLayer, {}), document.body.appendChild(document.createElement('div')));
  showTooltip(button, 'Property value');
  hideTooltipWithin(host);
  vi.advanceTimersByTime(500);
  expect(document.querySelector('[role="tooltip"]')).toBeNull();
  dispose();
});
