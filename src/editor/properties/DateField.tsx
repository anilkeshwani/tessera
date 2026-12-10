import { createEffect, createSignal, onCleanup, Show, Suspense, type Accessor } from 'solid-js';
import type { App } from '@/core/app';
import { lazyComponent } from '@/ui/lazyComponent';
import { displayDate, fullDate, isoDate } from './dateFormat';

const DatePicker = lazyComponent(() => import('./DatePicker'));
const clocks = new WeakMap<App, { now: Accessor<Date>; users: number; stop: () => void }>();

function dateClock(app: App) {
  let clock = clocks.get(app);
  if (!clock) {
    const [now, setNow] = createSignal(new Date());
    let timer: ReturnType<typeof setTimeout>;
    const refresh = () => {
      clearTimeout(timer);
      const date = new Date();
      setNow(date);
      const next = new Date(date.getFullYear(), date.getMonth(), date.getDate() + 1);
      timer = setTimeout(refresh, next.getTime() - date.getTime() + 50);
    };
    refresh();
    document.addEventListener('visibilitychange', refresh);
    clock = { now, users: 0, stop: () => { clearTimeout(timer); document.removeEventListener('visibilitychange', refresh); } };
    clocks.set(app, clock);
  }
  clock.users++;
  const current = clock;
  onCleanup(() => { if (--current.users === 0) { current.stop(); clocks.delete(app); } });
  return current.now;
}

export function useDateLabel(app: App, value: Accessor<unknown>, withTime: Accessor<boolean>) {
  const [now, setNow] = createSignal(new Date());
  createEffect(() => {
    if (!app.settings.store.editor.relativeDates) return;
    const read = dateClock(app);
    createEffect(() => setNow(read()));
  });
  return {
    text: () => displayDate(value(), withTime(), app.settings.store.editor, now()),
    title: () => fullDate(value(), withTime(), app.settings.store.editor),
  };
}

export function DateText(props: { app: App; value: unknown; withTime?: boolean }) {
  const label = useDateLabel(props.app, () => props.value, () => !!props.withTime);
  return <span title={label.title()}>{label.text()}</span>;
}

export function DateField(props: { app: App; value: unknown; withTime: boolean; label: string; readOnly?: boolean; onChange: (value: string | null) => void }) {
  let button!: HTMLButtonElement;
  const [open, setOpen] = createSignal(false);
  const label = useDateLabel(props.app, () => props.value, () => props.withTime);
  return <>
    <button ref={button} type="button" class="pp-input pp-date-display" aria-label={props.label} title={label.title()}
      aria-haspopup={props.readOnly ? undefined : 'dialog'} aria-expanded={props.readOnly ? undefined : open()}
      disabled={props.readOnly} onClick={() => setOpen((value) => !value)}>{label.text() || 'Empty'}</button>
    <Show when={open()}><Suspense><DatePicker app={props.app} anchor={button} value={props.value} withTime={props.withTime}
      onChange={(value) => { props.onChange(value ? isoDate(value, props.withTime) : null); setOpen(false); }} onClose={() => setOpen(false)} /></Suspense></Show>
  </>;
}
