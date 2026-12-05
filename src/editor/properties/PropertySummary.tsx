import { createEffect, createMemo, createSignal, For, onCleanup, onMount, Show } from 'solid-js';
import type { App } from '@/core/app';
import { DateText } from './DateField';
import { inferType } from './propertyTypes';

export default function PropertySummary(props: { app: App; data: Record<string, unknown> | null }) {
  let root!: HTMLSpanElement;
  const [shown, setShown] = createSignal(0);
  const summary = createMemo(() => {
    const entries = Object.entries(props.data ?? {});
    const tags = entries.find(([key]) => key.toLowerCase() === 'tags')?.[1];
    const list = Array.isArray(tags) ? tags.map(String) : typeof tags === 'string' ? tags.split(',').map((s) => s.trim()) : [];
    const values = entries.filter(([key]) => key.toLowerCase() !== 'tags');
    const short = values.filter(([, v]) => v != null && typeof v !== 'object' && String(v).length > 0 && String(v).length <= 40).slice(0, 3);
    return {
      total: list.length + values.length,
      chips: [...list.slice(0, 8).map((value) => ({ key: 'tags', value, tag: true })), ...short.map(([key, value]) => ({ key, value, tag: false }))],
    };
  });
  const measure = () => {
    if (!root) return;
    const chips = [...root.querySelectorAll<HTMLElement>('.pp-summary-chip')];
    const rest = root.querySelector<HTMLElement>('.pp-summary-rest');
    const gap = parseFloat(getComputedStyle(root).columnGap) || 0;
    const available = root.getBoundingClientRect().width;
    let width = 0;
    let n = 0;
    for (const chip of chips) {
      const next = width + (n ? gap : 0) + chip.getBoundingClientRect().width;
      const reserve = n + 1 < summary().total ? (rest?.getBoundingClientRect().width ?? 0) + gap : 0;
      if (next + reserve > available) break;
      width = next;
      n++;
    }
    setShown(n);
  };
  createEffect(() => { summary(); props.app.settings.store.editor.dateFormat; props.app.settings.store.editor.dateTimeFormat; queueMicrotask(measure); });
  onMount(() => {
    const ro = new ResizeObserver(measure);
    ro.observe(root);
    // measure() rewrites the +N label, and the label's width feeds the next measure; reacting to that
    // write can flip between two counts forever and freeze the window.
    const inLabel = (node: Node) => !!(node instanceof Element ? node : node.parentElement)?.closest('.pp-summary-rest');
    const mo = new MutationObserver((records) => { if (records.some((r) => !inLabel(r.target))) measure(); });
    mo.observe(root, { childList: true, characterData: true, subtree: true });
    measure();
    onCleanup(() => { ro.disconnect(); mo.disconnect(); });
  });
  return <span ref={root} class="pp-summary" aria-label="Property summary">
    <For each={summary().chips}>{(chip, i) => {
      const type = inferType(chip.key, chip.value);
      return <span class="pp-summary-chip" classList={{ 'is-tag': chip.tag, 'is-hidden': i() >= shown() }} aria-hidden={i() >= shown()} title={`${chip.key}: ${String(chip.value)}`}>
        <Show when={type === 'date' || type === 'datetime'} fallback={chip.tag ? `#${String(chip.value).replace(/^#/, '')}` : String(chip.value)}>
          <DateText app={props.app} value={chip.value} withTime={type === 'datetime'} />
        </Show>
      </span>;
    }}</For>
    <span class="pp-summary-rest" data-total={`+${summary().total}`} classList={{ 'is-hidden': summary().total <= shown() }} aria-hidden={summary().total <= shown()}><span>+{summary().total - shown()}</span></span>
  </span>;
}
