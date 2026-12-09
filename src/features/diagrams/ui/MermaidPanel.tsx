import { batch, createEffect, createSignal, For, onCleanup, Show } from 'solid-js';
import { eventToHotkeyString, hotkeyLabel, parseHotkey } from '@/core/commands';
import { Button } from '@/ui/primitives';
import { toMermaidProjection, type MermaidProjection } from '../mermaid/export';
import { parsePanel, planPanel } from '../mermaid/panel';
import type { MermaidEditApi } from '../protocolAreas';
import type { DiagramSession } from '../session';
import { DgIcon } from './icons';
import './mermaidPanel.css';

type Revision = ReturnType<MermaidEditApi['revision']>;
type Snapshot = { path: string; revision: Revision; projection: MermaidProjection };

const APPLY_KEY = 'Mod+Enter';
const sameRevision = (a: Revision, b: Revision) => a.revision === b.revision && a.pageId === b.pageId;

export function MermaidPanel(props: { session: DiagramSession; onClose: () => void }) {
  const session = props.session;
  const engine = session.engine;
  const [snapshot, setSnapshot] = createSignal<Snapshot>();
  const [source, setSource] = createSignal('');
  const [plan, setPlan] = createSignal<ReturnType<typeof planPanel>>();
  const [stale, setStale] = createSignal(false);
  const [layerLocked, setLayerLocked] = createSignal(false);
  const [syncing, setSyncing] = createSignal(false);
  const [applying, setApplying] = createSignal(false);
  const [failure, setFailure] = createSignal('');
  const dirty = () => !!snapshot() && source() !== snapshot()?.projection.text;
  const canApply = () => session.loaded() && !session.editing() && !syncing() && !applying() && !stale() && !layerLocked() && !!plan()?.ops.length;
  let version = 0;
  let closed = false;
  let reloadRequested = false;
  let syncTimer: ReturnType<typeof setTimeout>;
  let parseTimer: ReturnType<typeof setTimeout>;

  function replaceSource(text: string) {
    clearTimeout(parseTimer);
    setSource(text);
    setPlan(undefined);
    setFailure('');
  }

  function parseDraft() {
    clearTimeout(parseTimer);
    const snap = snapshot();
    if (snap && dirty()) setPlan(planPanel(snap.projection, parsePanel(source())));
  }

  function scheduleSync(reload = false) {
    if (closed || !session.loaded()) return;
    const request = ++version;
    reloadRequested ||= reload;
    clearTimeout(syncTimer);
    setSyncing(true);
    syncTimer = setTimeout(() => void sync(request, reloadRequested), 0);
  }

  async function sync(request: number, reload: boolean) {
    try {
      const path = session.path;
      const before = await engine.call('revision');
      if (request !== version) return;
      setLayerLocked(before.layerLocked);
      const old = snapshot();
      if (!reload && old && old.path === path && sameRevision(old.revision, before)) return;
      if (!reload && dirty()) {
        setStale(true);
        return;
      }

      // The projection and revision are separate calls, so a canvas edit can land between them.
      const input = await engine.call('mermaid', false);
      const after = await engine.call('revision');
      if (request !== version) return;
      if (session.path !== path || !sameRevision(before, after)) {
        scheduleSync(reload);
        return;
      }
      batch(() => {
        const projection = toMermaidProjection(input);
        setSnapshot({ path, revision: after, projection });
        setLayerLocked(after.layerLocked);
        setStale(false);
        replaceSource(projection.text);
      });
      reloadRequested = false;
    } catch (error) {
      if (request === version) {
        reloadRequested = false;
        setFailure(error instanceof Error ? error.message : 'Could not read the diagram.');
      }
    } finally {
      if (request === version) setSyncing(false);
    }
  }

  const onCanvasChange = () => {
    if (!applying()) scheduleSync();
  };
  const unsubscribe = [engine.on('changed', onCanvasChange), engine.on('pages', onCanvasChange), engine.on('layers', onCanvasChange)];
  createEffect(() => {
    if (session.loaded()) scheduleSync();
  });
  onCleanup(() => {
    closed = true;
    version++;
    clearTimeout(syncTimer);
    clearTimeout(parseTimer);
    unsubscribe.forEach((off) => off());
  });

  async function apply() {
    const old = snapshot();
    const pending = plan();
    if (!old || !pending || !canApply()) return;
    setApplying(true);
    setFailure('');
    let applied = false;
    try {
      const current = await engine.call('revision');
      if (closed) return;
      setLayerLocked(current.layerLocked);
      if (old.path !== session.path || !sameRevision(old.revision, current)) {
        setStale(true);
        return;
      }
      if (current.layerLocked) return;
      const result = await engine.call('applyMermaid', pending.ops, { revision: old.revision.revision, pageId: old.revision.pageId });
      if (closed) return;
      applied = result.ok;
      if (!result.ok) setFailure(result.error);
    } catch (error) {
      if (!closed) setFailure(error instanceof Error ? error.message : 'Could not apply the Mermaid text.');
    } finally {
      if (!closed) {
        setApplying(false);
        scheduleSync(applied);
      }
    }
  }

  const readOnly = () => !snapshot() || syncing() || applying();
  const status = () => {
    if (applying()) return 'Applying edits…';
    if (layerLocked()) return 'The current layer is locked.';
    if (syncing() || !snapshot()) return 'Reading the diagram…';
    if (stale()) return '';
    if (session.editing()) return 'Finish editing on the canvas.';
    if (dirty()) return plan()?.summary ?? 'Checking the text…';
    return 'No changes to apply.';
  };
  const keyLabel = hotkeyLabel(parseHotkey(APPLY_KEY));

  return (
    <aside
      class="dg-panel dg-mermaid-panel dg-float"
      aria-label="Mermaid text"
      onKeyDown={(event) => {
        if (eventToHotkeyString(event) !== APPLY_KEY || event.repeat) return;
        event.preventDefault();
        event.stopPropagation();
        if (!plan()) parseDraft();
        void apply();
      }}
    >
      <div class="dg-panel-head">
        <span class="dg-panel-title">Mermaid text</span>
        <button type="button" class="dg-icon-btn" aria-label="Close Mermaid text" onClick={props.onClose}>
          <DgIcon name="close" size={16} />
        </button>
      </div>
      <div class="dg-panel-body dg-mermaid-panel-body">
        <Show when={stale()}>
          <div class="dg-mermaid-stale">
            <span role="status">The diagram changed. Reloading discards your text edits.</span>
            <Button disabled={syncing() || applying()} onClick={() => scheduleSync(true)}>Reload text</Button>
          </div>
        </Show>
        <textarea
          aria-label="Mermaid source"
          class="dg-mermaid-source"
          spellcheck={false}
          autocapitalize="off"
          autocomplete="off"
          wrap="off"
          readOnly={readOnly()}
          value={source()}
          onInput={(event) => {
            replaceSource(event.currentTarget.value);
            parseTimer = setTimeout(parseDraft, 300);
          }}
        />
        <div class="dg-mermaid-status" role="status">
          <Show when={failure()}><p class="dg-mermaid-error">{failure()}</p></Show>
          <Show when={!stale() && plan()?.errors.length}>
            <ul class="dg-mermaid-error">
              <For each={plan()?.errors}>{(error) => <li>Line {error.line}. {error.message}</li>}</For>
            </ul>
          </Show>
          <Show when={!failure() || layerLocked()}>{status()}</Show>
        </div>
        <div class="dg-mermaid-actions">
          <Button variant="ghost" disabled={!dirty() || stale() || readOnly()} onClick={() => replaceSource(snapshot()?.projection.text ?? '')}>
            Reset
          </Button>
          <Button variant="primary" disabled={!canApply()} title={`Apply (${keyLabel})`} onClick={() => void apply()}>
            Apply
          </Button>
        </div>
      </div>
    </aside>
  );
}
