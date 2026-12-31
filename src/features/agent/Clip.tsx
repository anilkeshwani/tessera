import { createEffect, createSignal, onCleanup, onMount, Show, type JSX } from 'solid-js';
import { Button } from '@/ui/primitives/controls';

/** A box that shows its first lines and says when there is more. */
export function Clip(props: { children: JSX.Element }) {
  let body!: HTMLDivElement;
  let content!: HTMLDivElement;
  const [open, setOpen] = createSignal(false);
  const [cut, setCut] = createSignal(false);
  const measure = () => {
    if (!open()) setCut(body.scrollHeight > body.clientHeight + 1);
  };
  createEffect(measure);
  onMount(() => {
    const observer = new ResizeObserver(measure);
    observer.observe(body);
    observer.observe(content);
    onCleanup(() => observer.disconnect());
  });
  return (
    <div class="ag-clip">
      <div ref={body} class="ag-clip-body" classList={{ 'is-open': open(), 'is-cut': cut() && !open() }}>
        <div ref={content}>{props.children}</div>
      </div>
      <Show when={cut()}>
        <Button variant="ghost" class="ag-clip-toggle" aria-expanded={open()} onClick={() => setOpen(!open())}>{open() ? 'Show less' : 'Show all'}</Button>
      </Show>
    </div>
  );
}
