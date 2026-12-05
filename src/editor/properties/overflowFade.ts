/**
 * Marks property fields whose content is cut off, so the stylesheet can fade them instead of
 * clipping them abruptly. Single-line inputs (names, text values) overflow sideways; tag lists
 * overflow when they need more than two lines. Measuring is batched into one animation frame and
 * runs on resize, on added or changed rows and when fonts load, never per keystroke.
 */

import { hideTooltip, hideTooltipWithin, showTooltip } from '@/ui/primitives/Tooltip';

const TEXT_INPUTS = '.pp-text-field > .pp-ac > input.pp-input';
// The File properties pane has its own single-line inputs; they fade but do not expand.
const NAME_INPUTS = 'input.pp-name, input.pr-name, input.pr-input';
const PILL_LISTS = '.pp-pills';
const PILL_LINES = 2;

function setFlag(el: HTMLElement, on: boolean): void {
  if (on !== el.hasAttribute('data-overflow')) el.toggleAttribute('data-overflow', on);
}

function setTitle(el: HTMLElement, text: string | null): void {
  if (text === null) {
    if (el.hasAttribute('title')) el.removeAttribute('title');
  } else if (el.title !== text) el.title = text;
}

function setVar(el: HTMLElement, name: string, px: number): void {
  const value = `${Math.round(px)}px`;
  if (el.style.getPropertyValue(name) !== value) el.style.setProperty(name, value);
}

interface InputRead { input: HTMLInputElement; host: HTMLElement; over: boolean }
interface PillRead { list: HTMLElement; over: boolean; clamp: number; full: number; label: string }

function measure(root: HTMLElement): void {
  // All reads first, then all writes, so the block lays out once.
  const inputs: InputRead[] = [];
  for (const input of root.querySelectorAll<HTMLInputElement>(`${TEXT_INPUTS}, ${NAME_INPUTS}`)) {
    const host = input.matches(TEXT_INPUTS) ? (input.parentElement!.parentElement as HTMLElement) : input;
    inputs.push({ input, host, over: input.scrollWidth > input.clientWidth + 1 });
  }
  const pills: PillRead[] = [];
  for (const list of root.querySelectorAll<HTMLElement>(PILL_LISTS)) {
    const top = list.getBoundingClientRect().top;
    const gap = parseFloat(getComputedStyle(list).rowGap) || 0;
    // Only tags count: an empty add-a-tag input wrapping to a line of its own is not cut-off content.
    const boxes = [...list.querySelectorAll(':scope > .pp-pill')].map((c) => c.getBoundingClientRect());
    const lines: number[] = [];
    let bottom = -Infinity;
    for (const b of boxes) {
      if (b.top >= bottom - 1) {
        lines.push(b.top - top);
        bottom = b.bottom;
      } else bottom = Math.max(bottom, b.bottom);
    }
    const over = lines.length > PILL_LINES;
    const texts = over ? [...list.querySelectorAll('.pp-pill-text')].map((t) => t.textContent ?? '') : [];
    pills.push({ list, over, clamp: over ? lines[PILL_LINES] - gap : 0, full: list.scrollHeight, label: texts.join(', ') });
  }
  for (const r of inputs) {
    setFlag(r.host, r.over);
    setTitle(r.input, r.over ? r.input.value : null);
  }
  for (const r of pills) {
    setFlag(r.list, r.over);
    setTitle(r.list, r.over ? r.label : null);
    if (r.over) {
      setVar(r.list, '--pp-clamp-height', r.clamp);
      setVar(r.list, '--pp-full-height', r.full);
    }
  }
}

/** Keeps the `data-overflow` flags of a properties block current; returns the cleanup. */
export function watchOverflow(root: HTMLElement): () => void {
  let active = true;
  const reveal = (event: Event) => {
    const target = event.target as HTMLElement;
    const row = target.closest('.pp-row');
    const focused = event.type === 'focusin' ? target.closest<HTMLElement>('[data-overflow]') : null;
    const field = focused ?? row?.querySelector<HTMLElement>('.pp-text-field[data-overflow], .pp-pills[data-overflow]') ?? target.closest<HTMLElement>('[data-overflow]');
    const input = field?.querySelector<HTMLInputElement>('input.pp-input');
    const text = input?.value ?? field?.title;
    if (text && field) showTooltip(field, text, event instanceof PointerEvent ? event : undefined);
  };
  const dismiss = (event: KeyboardEvent) => { if (event.key === 'Escape') hideTooltip(); };
  let frame = 0;
  const schedule = () => {
    if (!active || frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      measure(root);
    });
  };
  const resize = new ResizeObserver(schedule);
  resize.observe(root);
  const mutate = new MutationObserver(schedule);
  mutate.observe(root, { childList: true, subtree: true, characterData: true });
  root.addEventListener('focusout', schedule);
  root.addEventListener('pointerover', reveal);
  root.addEventListener('pointerout', hideTooltip);
  root.addEventListener('pointerdown', hideTooltip);
  root.addEventListener('focusin', reveal);
  root.addEventListener('focusout', hideTooltip);
  root.addEventListener('keydown', dismiss);
  document.fonts?.addEventListener('loadingdone', schedule);
  void document.fonts?.ready.then(schedule);
  schedule();
  return () => {
    active = false;
    cancelAnimationFrame(frame);
    resize.disconnect();
    mutate.disconnect();
    root.removeEventListener('focusout', schedule);
    root.removeEventListener('pointerover', reveal);
    root.removeEventListener('pointerout', hideTooltip);
    root.removeEventListener('pointerdown', hideTooltip);
    root.removeEventListener('focusin', reveal);
    root.removeEventListener('focusout', hideTooltip);
    root.removeEventListener('keydown', dismiss);
    hideTooltipWithin(root);
    document.fonts?.removeEventListener('loadingdone', schedule);
  };
}
