import { createSignal, For, Show, type Accessor } from 'solid-js';
import type { RemoteLocationInfo } from './remoteFeature';
import type { RemoteStatusStore } from './remoteStatusStore';
import { pendingLines, serverVersions, statusErrorSentence, statusView, watchNote } from './statusModel';
import { Button } from '@/ui/primitives/controls';
import './remote.css';

export function RemoteStatusPanel(props: { location: RemoteLocationInfo; store: RemoteStatusStore; notesPending: Accessor<number>; reconnect: () => Promise<void>; rescan: () => Promise<void>; notify: (message: string) => void }) {
  const status = props.store.status;
  const view = () => statusView(props.location.host, status());
  const [busy, setBusy] = createSignal<'reconnect' | 'rescan' | null>(null);
  const run = async (what: 'reconnect' | 'rescan', fn: () => Promise<void>) => {
    setBusy(what);
    try {
      await fn();
    } catch (err) {
      props.notify(`Could not ${what}: ${(err as Error).message}`);
    } finally {
      setBusy(null);
    }
  };
  const detail = () => [status()?.error?.message ?? '', ...(status()?.stderr ?? [])].filter(Boolean).join('\n');
  return (
    <div class="dialog-body rv-body">
      <dl class="rv-facts">
        <dt>Host</dt>
        <dd>{props.location.host}</dd>
        <dt>Folder</dt>
        <dd>{props.location.path}</dd>
        <dt>State</dt>
        <dd>
          <span class="rv-state">
            <span class={`rv-dot is-${view().state}`} aria-hidden="true" />
            {view().stateLabel}
          </span>
          <For each={pendingLines(status(), props.notesPending())}>{(line) => <span class="rv-pending-line">{line}</span>}</For>
        </dd>
        <For each={serverVersions(status())}>
          {(v) => (
            <>
              <dt>{v.label}</dt>
              <dd>{v.value}</dd>
            </>
          )}
        </For>
        <Show when={status()?.roundTripMs !== undefined}>
          <dt>Round trip</dt>
          <dd>{Math.round(status()!.roundTripMs!)} ms</dd>
        </Show>
      </dl>
      <Show when={statusErrorSentence(props.location.host, status())}>{(s) => <div class="rv-error" role="alert"><p class="rv-error-text">{s()}</p></div>}</Show>
      <Show when={watchNote(status())}>{(n) => <p class="rv-warn">{n()}</p>}</Show>
      <Show when={detail()}>
        <details class="rv-details">
          <summary>Details</summary>
          <pre class="rv-pre">{detail()}</pre>
        </details>
      </Show>
      <div class="dialog-actions">
        <Button icon="rotate-cw" disabled={busy() !== null} onClick={() => void run('reconnect', props.reconnect)}>Reconnect</Button>
        <Button icon="refresh-cw" disabled={busy() !== null || status()?.state !== 'connected'} onClick={() => void run('rescan', props.rescan)}>Rescan</Button>
      </div>
    </div>
  );
}
