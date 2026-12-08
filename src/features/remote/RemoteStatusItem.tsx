import { Show } from 'solid-js';
import type { App } from '@/core/app';
import { pendingChanges } from '@/core/remote/pendingCount';
import type { RemoteStatusStore } from './remoteStatusStore';
import { statusView } from './statusModel';
import './remote.css';

export function RemoteStatusItem(props: { app: App; host: string; store: RemoteStatusStore; onOpen: () => void }) {
  const notes = pendingChanges(props.app);
  const view = () => statusView(props.host, props.store.status(), notes());
  return (
    <button type="button" class="rv-status" title={view().summary} aria-label={`${view().summary}. Show connection details`} aria-haspopup="dialog" onClick={props.onOpen}>
      <span class={`rv-dot is-${view().state}`} aria-hidden="true" />
      <span>{props.host}</span>
      <Show when={view().pendingLabel}>
        <span class="rv-status-pending">{view().pendingLabel}</span>
      </Show>
    </button>
  );
}
