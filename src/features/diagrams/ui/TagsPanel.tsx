import { createSignal, createUniqueId, For, onCleanup, Show } from 'solid-js';
import { Button, TextInput } from '@/ui/primitives';
import { isDiagramTag } from '../linkActions';
import type { CellDataApi } from '../protocolAreas';
import type { DiagramSession } from '../session';
import { DgIcon } from './icons';
import './data.css';

export function TagsPanel(props: { session: DiagramSession; onClose: () => void }) {
  const session = props.session;
  const [state, setState] = createSignal<ReturnType<CellDataApi['tags']>>({ all: [], hidden: [] });
  const [filter, setFilter] = createSignal('');
  const [tag, setTag] = createSignal('');
  const [busy, setBusy] = createSignal(false);
  const listId = createUniqueId();
  let active = true;
  let request = 0;
  let refreshTimer: ReturnType<typeof setTimeout> | undefined;

  const showError = (error: unknown) => {
    if (active) session.app.ui.notice((error as Error).message, { kind: 'error' });
  };
  const refresh = async () => {
    const pending = ++request;
    try {
      const next = await session.engine.call('tags');
      if (active && pending === request) setState(next);
    } catch (error) {
      if (pending === request) showError(error);
    }
  };
  const schedule = () => {
    clearTimeout(refreshTimer);
    refreshTimer = setTimeout(() => void refresh(), 120);
  };
  const offChanged = session.engine.on('changed', schedule);
  const offSelection = session.engine.on('selection', schedule);
  onCleanup(() => {
    active = false;
    clearTimeout(refreshTimer);
    offChanged();
    offSelection();
  });
  void refresh();

  const visible = (value: string) => !state().hidden.includes(value);
  const filtered = () => state().all.filter((value) => value.toLowerCase().includes(filter().trim().toLowerCase()));
  const change = async (write: () => Promise<void>) => {
    if (busy()) return;
    setBusy(true);
    try {
      await write();
      if (active) await refresh();
    } catch (error) {
      showError(error);
    } finally {
      if (active) setBusy(false);
    }
  };
  const toggle = (value: string) => {
    const hidden = state().hidden;
    void change(() => session.engine.call('setHiddenTags', visible(value) ? [...hidden, value] : hidden.filter((item) => item !== value)));
  };
  const tagSelection = (add: boolean) => void change(() => session.engine.call('tagSelection', tag().trim(), add));
  const canEdit = () => !busy() && !session.selection().locked && isDiagramTag(tag().trim());

  return (
    <aside class="dg-panel dg-tags dg-float" aria-label="Tags">
      <div class="dg-panel-head">
        <span class="dg-panel-title">Tags</span>
        <button type="button" class="dg-icon-btn" aria-label="Close tags" onClick={() => props.onClose()}>
          <DgIcon name="close" size={16} />
        </button>
      </div>
      <div class="dg-panel-body dg-tags-body">
        <TextInput type="search" live value={filter()} onChange={setFilter} placeholder="Filter tags" />
        <For each={filtered()} fallback={<div class="dg-hint">{state().all.length ? 'No matching tags.' : 'No tags on this page.'}</div>}>
          {(value) => (
            <div class="dg-layer" classList={{ 'is-hidden': !visible(value) }}>
              <span class="dg-layer-name" title={value}>{value}</span>
              <button type="button" class="dg-icon-btn" aria-label={`Show cells tagged ${value}`}
                aria-pressed={visible(value)} disabled={busy()} onClick={() => toggle(value)}>
                <DgIcon name={visible(value) ? 'eye' : 'eyeOff'} size={15} />
              </button>
            </div>
          )}
        </For>
      </div>
      <Show when={session.selection().count > 0}>
        <div class="dg-tags-edit">
          <input class="text-input" aria-label="Tag for selection" placeholder="Tag for selection" list={listId}
            value={tag()} onInput={(event) => setTag(event.currentTarget.value)} />
          <datalist id={listId}><For each={state().all}>{(value) => <option value={value} />}</For></datalist>
          <Button disabled={!canEdit()} onClick={() => tagSelection(true)}>Add tag to selection</Button>
          <Button disabled={!canEdit()} onClick={() => tagSelection(false)}>Remove from selection</Button>
        </div>
      </Show>
    </aside>
  );
}
