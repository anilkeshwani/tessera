import { createMemo, createResource, createSignal, For, Show } from 'solid-js';
import type { App, Feature } from '@/core/app';
import { isMarkdown, stem } from '@/core/path';
import { copyText } from '@/ui/shell/leafMenu';
import { Button, SettingRow, TextInput } from '@/ui/primitives/controls';
import { VirtualList } from '@/ui/primitives/VirtualList';
import { registerPlaintextPurger } from '@/core/plaintextPurge';
import { reportError } from '../shared/vaultUtils';
import { collapseContext, diffStats, lineDiff } from './lineDiff';
import { idbKv, SnapshotStore, type SnapshotMeta } from './snapshotStore';

interface RecoveryPrefs {
  intervalMinutes: number;
  keepDays: number;
}

const DEFAULTS: RecoveryPrefs = { intervalMinutes: 5, keepDays: 7 };
const prefsOf = (app: App): RecoveryPrefs => ({ ...DEFAULTS, ...app.settings.data<Partial<RecoveryPrefs>>('fileRecovery', {}) });
const optsOf = (app: App) => {
  const p = prefsOf(app);
  return { intervalMs: Math.max(0, p.intervalMinutes) * 60_000, keepDays: Math.max(1, p.keepDays) };
};

const fmtTime = (ts: number) => new Date(ts).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });

function RecoveryDialog(props: { app: App; store: SnapshotStore; close: () => void; initial: string | null }) {
  const { app, store } = props;
  const [paths] = createResource(() => store.paths());
  const [selected, setSelected] = createSignal<string | null>(props.initial);
  const [history, { refetch: refetchHistory }] = createResource(selected, (p) => store.history(p));
  const [chosen, setChosen] = createSignal<number | null>(null);
  const [filter, setFilter] = createSignal('');
  const shown = createMemo(() => {
    const q = filter().trim().toLowerCase();
    return (paths() ?? []).filter((m) => !q || m.path.toLowerCase().includes(q));
  });
  const selectedTs = () => chosen() ?? history()?.[0]?.ts ?? null;
  const [view] = createResource(
    () => (selected() && selectedTs() !== null ? ([selected()!, selectedTs()!] as const) : null),
    async ([path, ts]) => {
      const snap = await store.get(path, ts);
      const current = app.vault.exists(path) ? await app.vault.read(path) : '';
      return snap ? { snap: snap.text, current, ops: lineDiff(current, snap.text) } : null;
    },
  );
  const rows = createMemo(() => collapseContext(view()?.ops ?? [], 3).slice(0, 3000));
  const stats = createMemo(() => diffStats(view()?.ops ?? []));

  const pick = (p: string) => {
    setSelected(p);
    setChosen(null);
  };
  const restore = async () => {
    const path = selected();
    const v = view();
    if (!path || !v) return;
    const exists = app.vault.exists(path);
    const ok = await app.ui.confirm({
      title: exists ? `Restore "${stem(path)}"?` : `Recreate "${stem(path)}"?`,
      message: exists ? 'The note gets the text of this snapshot. Its current text is saved as a snapshot first, so you can undo this.' : 'The note was deleted. It is created again with the text of this snapshot.',
      confirmLabel: 'Restore',
    });
    if (!ok) return;
    try {
      if (exists) await store.record(path, v.current, Date.now(), { intervalMs: 0, keepDays: optsOf(app).keepDays });
      await app.vault.modify(path, v.snap);
      app.ui.notice(`Restored "${stem(path)}".`);
      await refetchHistory();
      props.close();
      void app.workspace.openFile(path);
    } catch (err) {
      reportError(app, 'Could not restore the note', err);
    }
  };

  return (
    <div class="wf-rec">
      <div class="wf-rec-files">
        <input class="text-input" placeholder="Filter notes" aria-label="Filter notes" value={filter()} onInput={(e) => setFilter(e.currentTarget.value)} />
        <Show when={!paths.loading} fallback={<div class="wf-empty">Loading</div>}>
          <Show when={shown().length} fallback={<div class="wf-empty">No notes have snapshots yet. Snapshots are taken while you edit.</div>}>
            <VirtualList class="wf-rec-list" items={shown()} rowHeight={44} aria-label="Notes with snapshots">
              {(m: SnapshotMeta) => (
                <button type="button" class="wf-rec-file" classList={{ 'is-active': m.path === selected() }} onClick={() => pick(m.path)}>
                  <span class="wf-rec-file-name">
                    {stem(m.path)}
                    <Show when={!app.vault.exists(m.path)}>
                      <em> (deleted)</em>
                    </Show>
                  </span>
                  <span class="wf-rec-file-meta">{m.path.includes('/') ? m.path.slice(0, m.path.lastIndexOf('/')) + ' · ' : ''}{fmtTime(m.ts)}</span>
                </button>
              )}
            </VirtualList>
          </Show>
        </Show>
      </div>
      <div class="wf-rec-detail">
        <Show when={selected()} fallback={<div class="wf-empty">Choose a note to see its snapshots.</div>}>
          <div class="wf-rec-times" role="listbox" aria-label="Snapshots">
            <For each={history() ?? []}>
              {(m) => (
                <button type="button" role="option" aria-selected={m.ts === selectedTs()} class="wf-rec-time" classList={{ 'is-active': m.ts === selectedTs() }} onClick={() => setChosen(m.ts)}>
                  {fmtTime(m.ts)}
                </button>
              )}
            </For>
          </div>
          <div class="wf-rec-bar">
            <span class="wf-rec-stats">
              <span class="wf-add">+{stats().added}</span> <span class="wf-del">-{stats().removed}</span> restoring changes the note by this much
            </span>
            <Button icon="copy" disabled={!view()} onClick={() => view() && void copyText(app, view()!.snap, 'Snapshot copied')}>Copy</Button>
            <Button icon="rotate-ccw" variant="primary" disabled={!view()} onClick={() => void restore()}>Restore</Button>
          </div>
          <div class="wf-diff" role="region" aria-label="Changes against the current note">
            <Show when={view()} fallback={<div class="wf-empty">Loading</div>}>
              <Show when={stats().added + stats().removed > 0} fallback={<div class="wf-empty">This snapshot matches the current note.</div>}>
                <For each={rows()}>
                  {(r) =>
                    r === null ? (
                      <div class="wf-diff-gap">...</div>
                    ) : (
                      <div class="wf-diff-row" classList={{ 'is-add': r.kind === 'add', 'is-del': r.kind === 'del' }}>
                        <span class="wf-diff-mark">{r.kind === 'add' ? '+' : r.kind === 'del' ? '-' : ' '}</span>
                        <span class="wf-diff-text">{r.text || ' '}</span>
                      </div>
                    )
                  }
                </For>
              </Show>
            </Show>
          </div>
        </Show>
      </div>
    </div>
  );
}

function RecoverySettings(props: { app: App; store: () => SnapshotStore | null }) {
  const app = props.app;
  const prefs = () => prefsOf(app);
  const set = (patch: Partial<RecoveryPrefs>) => app.settings.setData('fileRecovery', { ...prefs(), ...patch });
  const num = (v: string, min: number, fallback: number) => {
    const n = Math.floor(Number(v));
    return Number.isFinite(n) && n >= min ? n : fallback;
  };
  return (
    <div class="settings-tab">
      <SettingRow name="Snapshot interval" description="Minutes between snapshots of one note while you edit it.">
        <TextInput type="number" value={String(prefs().intervalMinutes)} onChange={(v) => set({ intervalMinutes: num(v, 1, DEFAULTS.intervalMinutes) })} />
      </SettingRow>
      <SettingRow name="Keep history" description="Days to keep snapshots. Older ones are deleted.">
        <TextInput type="number" value={String(prefs().keepDays)} onChange={(v) => set({ keepDays: num(v, 1, DEFAULTS.keepDays) })} />
      </SettingRow>
      <SettingRow name="Clear history" description="Deletes every snapshot of this vault. Snapshots live in this device's browser storage, not in the vault.">
        <Button
          variant="danger"
          onClick={async () => {
            const store = props.store();
            if (!store) return;
            if (await app.ui.confirm({ title: 'Clear all snapshots?', message: 'This cannot be undone.', confirmLabel: 'Clear', danger: true })) {
              await store.clear();
              app.ui.notice('File recovery history cleared.');
            }
          }}
        >
          Clear
        </Button>
      </SettingRow>
    </div>
  );
}

export const fileRecoveryFeature: Feature = {
  id: 'file-recovery',
  name: 'File recovery',
  description: 'Keeps recent snapshots of your notes so you can compare and restore earlier text.',
  defaultOn: true,
  setup(app) {
    let store: SnapshotStore | null = null;
    let disposed = false;
    const timers = new Map<string, ReturnType<typeof setTimeout>>();
    const lastAttempt = new Map<string, number>();
    let pruneTimer: ReturnType<typeof setInterval> | undefined;

    const storeReady = idbKv(app.vault.cacheName)
      .then((kv) => {
        if (disposed) return null;
        store = new SnapshotStore(kv);
        void store.prune(Date.now(), optsOf(app).keepDays).catch(() => {});
        pruneTimer = setInterval(() => void store?.prune(Date.now(), optsOf(app).keepDays).catch(() => {}), 3_600_000);
        return store;
      })
      .catch((err) => {
        console.warn('file recovery storage is unavailable', err);
        return null;
      });

    const snapshot = async (path: string) => {
      timers.delete(path);
      lastAttempt.set(path, Date.now());
      if (!store || !app.vault.exists(path)) return;
      try {
        await store.record(path, await app.vault.read(path), Date.now(), optsOf(app));
      } catch (err) {
        console.warn('snapshot failed', err);
      }
    };

    const offs = [
      app.vault.on('modify', (entry) => {
        if (!isMarkdown(entry.path) || !store) return;
        const { intervalMs } = optsOf(app);
        const wait = (lastAttempt.get(entry.path) ?? -Infinity) + intervalMs - Date.now();
        if (wait <= 0) void snapshot(entry.path);
        else if (!timers.has(entry.path)) timers.set(entry.path, setTimeout(() => void snapshot(entry.path), wait));
      }),
      app.vault.on('rename', (entry, old) => {
        if (isMarkdown(old)) void store?.rename(old, entry.path);
      }),
      registerPlaintextPurger(async (path) => {
        clearTimeout(timers.get(path));
        timers.delete(path);
        await (await storeReady)?.remove(path);
      }),
      app.commands.register({
        id: 'file-recovery:open',
        name: 'File recovery: Open snapshots',
        icon: 'history',
        run: async () => {
          const s = await storeReady;
          if (!s) {
            app.ui.notice('File recovery cannot store snapshots here because browser storage is unavailable.', { kind: 'error' });
            return;
          }
          const active = app.workspace.activeFile();
          const hasActive = !!active && (await s.history(active)).length > 0;
          app.ui.modal({ title: 'File recovery', class: 'wf-rec-modal', content: (close) => <RecoveryDialog app={app} store={s} close={close} initial={hasActive ? active : null} /> });
        },
      }),
      app.workspace.registerSettingsTab({ id: 'file-recovery', title: 'File recovery', icon: 'history', section: 'features', order: 50, component: () => <RecoverySettings app={app} store={() => store} /> }),
    ];
    return () => {
      disposed = true;
      offs.forEach((o) => o());
      timers.forEach(clearTimeout);
      clearInterval(pruneTimer);
    };
  },
};
