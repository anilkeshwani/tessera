import { createMemo, createResource, createSignal, For, onCleanup, Show } from 'solid-js';
import type { RemoteDirListing } from '@/platform/tesseraNative';
import type { VaultHost, VaultInfo } from '@/platform/vaults';
import type { UiApi } from '@/ui/api';
import { Button, IconButton } from '@/ui/primitives/controls';
import { matchHosts } from './hostSuggestions';
import { parseRemoteError, remoteErrorSentence, type RemoteErrorInfo } from './errorText';
import './remote.css';

/** The part of `tesseraNative.remote` the folder browser calls. */
export interface RemoteBrowseBridge {
  hosts(): Promise<string[]>;
  browse(host: string, path: string, nodePath?: string): Promise<RemoteDirListing>;
}

export interface OpenRemoteOptions {
  host: VaultHost;
  bridge: RemoteBrowseBridge;
  /** Called with the registered vault once the dialog has closed. */
  onOpen: (vault: VaultInfo) => void;
}

const lastSegment = (path: string) => path.split('/').filter(Boolean).pop() ?? '';
const joinPath = (dir: string, name: string) => `${dir.replace(/\/+$/, '')}/${name}`;

function ErrorBox(props: { error: RemoteErrorInfo; host: string }) {
  return (
    <div class="rv-error" role="alert">
      <p class="rv-error-text">{remoteErrorSentence(props.error, props.host)}</p>
      <details class="rv-details">
        <summary>Details</summary>
        <pre class="rv-pre">{[props.error.message, ...props.error.stderr].filter(Boolean).join('\n')}</pre>
      </details>
    </div>
  );
}

function Dialog(props: OpenRemoteOptions & { close: () => void }) {
  const [host, setHost] = createSignal('');
  const [nodePath, setNodePath] = createSignal('');
  const [name, setName] = createSignal('');
  const [pathText, setPathText] = createSignal('');
  const [listing, setListing] = createSignal<RemoteDirListing | null>(null);
  const [selected, setSelected] = createSignal(0);
  const [busy, setBusy] = createSignal<'browse' | 'add' | null>(null);
  const [error, setError] = createSignal<RemoteErrorInfo | null>(null);
  const [hostList] = createResource(() => props.bridge.hosts().catch(() => [] as string[]));
  let token = 0;
  let listEl: HTMLDivElement | undefined;
  onCleanup(() => token++);

  const suggestions = createMemo(() => matchHosts(hostList() ?? [], host()));
  const vaultName = () => name().trim() || lastSegment(listing()?.path ?? '') || host().trim();
  const optionalNode = () => nodePath().trim() || undefined;

  const go = async (path: string) => {
    const h = host().trim();
    if (!h || busy()) return;
    const mine = ++token;
    setBusy('browse');
    setError(null);
    try {
      const l = await props.bridge.browse(h, path, optionalNode());
      if (mine !== token) return;
      setListing(l);
      setPathText(l.path);
      setSelected(0);
    } catch (err) {
      if (mine !== token) return;
      setError(parseRemoteError(err));
    } finally {
      if (mine === token) setBusy(null);
    }
  };

  const changeHost = (v: string) => {
    setHost(v);
    // A listing belongs to the host it came from.
    token++;
    setListing(null);
    setBusy(null);
    setError(null);
  };

  const dirs = () => listing()?.dirs ?? [];
  const descend = (i: number) => {
    const l = listing();
    const d = dirs()[i];
    if (l && d !== undefined) void go(joinPath(l.path, d));
  };
  const up = () => {
    const p = listing()?.parent;
    if (p != null) void go(p);
  };
  const select = (i: number) => {
    const n = dirs().length;
    if (!n) return;
    const next = Math.max(0, Math.min(n - 1, i));
    setSelected(next);
    listEl?.querySelector<HTMLElement>(`#rv-dir-${next}`)?.scrollIntoView({ block: 'nearest' });
  };
  const onListKey = (e: KeyboardEvent) => {
    if (e.key === 'ArrowDown') select(selected() + 1);
    else if (e.key === 'ArrowUp') select(selected() - 1);
    else if (e.key === 'Home') select(0);
    else if (e.key === 'End') select(dirs().length - 1);
    else if (e.key === 'Enter') descend(selected());
    else if (e.key === 'ArrowLeft' || e.key === 'Backspace') up();
    else return;
    e.preventDefault();
  };

  const open = async () => {
    const l = listing();
    if (!l || busy()) return;
    const mine = ++token;
    setBusy('add');
    setError(null);
    try {
      const info = await props.host.addRemote!(host().trim(), l.path, vaultName(), optionalNode());
      if (mine !== token) return;
      props.close();
      props.onOpen(info);
    } catch (err) {
      if (mine !== token) return;
      setError(parseRemoteError(err));
      setBusy(null);
    }
  };

  return (
    <div class="dialog-body rv-body">
      <div class="rv-field">
        <span class="rv-label">Host</span>
        <span class="rv-row">
          <input
            class="text-input rv-grow"
            value={host()}
            placeholder="user@host or an SSH config alias"
            spellcheck={false}
            autocomplete="off"
            aria-label="Host"
            ref={(el) => queueMicrotask(() => el.focus())}
            onInput={(e) => changeHost(e.currentTarget.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                void go('');
              }
            }}
          />
          <Button variant="primary" disabled={!host().trim() || busy() === 'browse'} onClick={() => void go('')}>Connect</Button>
        </span>
      </div>
      <Show when={suggestions().length}>
        <div class="rv-hosts" role="group" aria-label="Hosts from your SSH config">
          <For each={suggestions()}>
            {(h) => (
              <button type="button" class="rv-chip" onClick={() => { changeHost(h); void go(''); }}>{h}</button>
            )}
          </For>
        </div>
      </Show>

      <Show when={busy() === 'browse' && !listing()}>
        <div class="rv-wait" role="status">
          <span class="rv-spinner" aria-hidden="true" />
          <span>Connecting to {host().trim()}. The first connection installs the Tessera server, which can take several seconds.</span>
        </div>
      </Show>

      <Show when={listing()}>
        {(l) => (
          <div class="rv-field">
            <span class="rv-label" id="rv-folder-label">Folder</span>
            <div class="rv-row">
              <IconButton icon="arrow-up" label="Parent folder" disabled={l().parent == null || busy() !== null} onClick={up} />
              <input
                class="text-input rv-grow"
                value={pathText()}
                spellcheck={false}
                aria-label="Folder path"
                onInput={(e) => setPathText(e.currentTarget.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    void go(pathText().trim());
                  }
                }}
              />
              <Show when={busy() === 'browse'}>
                <span class="rv-spinner" role="status" aria-label="Loading" />
              </Show>
            </div>
            <div
              ref={listEl}
              class="rv-list"
              role="listbox"
              tabindex={0}
              aria-labelledby="rv-folder-label"
              aria-activedescendant={dirs().length ? `rv-dir-${selected()}` : undefined}
              onKeyDown={onListKey}
            >
              <For each={dirs()} fallback={<div class="rv-empty">No folders here. Choose Open to use this folder.</div>}>
                {(d, i) => (
                  <div
                    id={`rv-dir-${i()}`}
                    class="rv-dir"
                    classList={{ 'is-selected': selected() === i() }}
                    role="option"
                    aria-selected={selected() === i()}
                    onClick={() => setSelected(i())}
                    onDblClick={() => descend(i())}
                  >
                    <span class="rv-dir-name">{d}</span>
                  </div>
                )}
              </For>
            </div>
          </div>
        )}
      </Show>

      <Show when={error()}>{(e) => <ErrorBox error={e()} host={host().trim()} />}</Show>

      <details class="rv-advanced">
        <summary>Advanced</summary>
        <label class="rv-field">
          <span class="rv-label">Node path on the server</span>
          <input
            class="text-input"
            value={nodePath()}
            placeholder="Optional, for example /opt/node/bin/node"
            spellcheck={false}
            aria-label="Node path on the server"
            onInput={(e) => setNodePath(e.currentTarget.value)}
          />
          <span class="rv-hint">Used when the server's default node is missing or older than version 20. Choose Connect again after a change.</span>
        </label>
      </details>

      <label class="rv-field">
        <span class="rv-label">Vault name</span>
        <input
          class="text-input"
          value={name()}
          placeholder={lastSegment(listing()?.path ?? '') || 'Name of the folder'}
          spellcheck={false}
          aria-label="Vault name"
          onInput={(e) => setName(e.currentTarget.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              void open();
            }
          }}
        />
      </label>

      <div class="dialog-actions">
        <Button onClick={props.close}>Cancel</Button>
        <Button variant="primary" disabled={!listing() || busy() !== null} onClick={() => void open()}>
          {busy() === 'add' ? 'Opening' : 'Open'}
        </Button>
      </div>
    </div>
  );
}

/** Shows the dialog in the app's modal layer. */
export function showOpenRemoteDialog(ui: UiApi, opts: OpenRemoteOptions): void {
  ui.modal({ title: 'Open remote vault', class: 'rv-modal', content: (close) => <Dialog {...opts} close={close} /> });
}
