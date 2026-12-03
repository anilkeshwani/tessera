import { createMemo, createResource, createSignal, For, Show } from 'solid-js';
import type { App } from '@/core/app';
import { stem } from '@/core/path';
import { diffLines, splitLines } from '@/core/sync/diff3';
import type { ActivityRecord } from '@/core/sync/types';
import { copyText } from '@/ui/shell/leafMenu';
import { Button } from '@/ui/primitives/controls';
import type { SyncController } from './controller';

const fmt = (ts: number) => new Date(ts).toLocaleString(undefined, { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });

type Row = { kind: 'same' | 'add' | 'del'; text: string } | null;

/** Line diff from `from` to `to`, with unchanged runs longer than 2 * `context` collapsed to a gap (null). */
function diffRows(from: string, to: string, context = 3): Row[] {
  const a = splitLines(from);
  const b = splitLines(to);
  const rows: Exclude<Row, null>[] = [];
  let p = 0;
  for (const h of diffLines(a, b)) {
    for (; p < h.aStart; p++) rows.push({ kind: 'same', text: a[p] });
    for (let i = h.aStart; i < h.aEnd; i++) rows.push({ kind: 'del', text: a[i] });
    for (let i = h.bStart; i < h.bEnd; i++) rows.push({ kind: 'add', text: b[i] });
    p = h.aEnd;
  }
  for (; p < a.length; p++) rows.push({ kind: 'same', text: a[p] });
  const keep = rows.map((r, i) => r.kind !== 'same' || rows.slice(Math.max(0, i - context), i + context + 1).some((x) => x.kind !== 'same'));
  const out: Row[] = [];
  rows.forEach((r, i) => {
    if (keep[i]) out.push(r);
    else if (out[out.length - 1] !== null) out.push(null);
  });
  return out;
}

/** Versions of one note from git history, with a diff against the current text, restore and copy. */
export function HistoryDialog(props: { app: App; ctl: SyncController; path: string; close: () => void }) {
  const { app, ctl, path } = props;
  const [versions] = createResource(async () => (await ctl.getEngine()).fileHistory(path, 100));
  const [chosen, setChosen] = createSignal<string | null>(null);
  const selected = () => chosen() ?? versions()?.[0]?.oid ?? null;
  const [view] = createResource(selected, async (oid) => {
    const engine = await ctl.getEngine();
    const old = (await engine.readTextAt(oid, path)) ?? '';
    const current = app.vault.exists(path) ? await app.vault.read(path) : '';
    return { old, current };
  });
  const rows = createMemo(() => (view() ? diffRows(view()!.current, view()!.old).slice(0, 4000) : []));
  const same = () => view() && view()!.old === view()!.current;

  const restore = async () => {
    const v = view();
    if (!v) return;
    const ok = await app.ui.confirm({
      title: `Restore this version of "${stem(path)}"?`,
      message: 'The note gets the text of the selected version. The current text stays in the sync history, so this can be undone the same way.',
      confirmLabel: 'Restore',
    });
    if (!ok) return;
    if (app.vault.exists(path)) await app.vault.modify(path, v.old);
    else await app.vault.create(path, v.old);
    app.ui.notice(`Restored "${stem(path)}".`);
    props.close();
  };

  return (
    <div class="sy-history">
      <div class="sy-versions" role="listbox" aria-label="Versions">
        <Show when={!versions.loading} fallback={<div class="sy-empty">Loading history</div>}>
          <Show when={versions()?.length} fallback={<div class="sy-empty">No synced versions of this note yet.</div>}>
            <For each={versions()}>
              {(v) => (
                <button type="button" role="option" aria-selected={v.oid === selected()} class="sy-version" classList={{ 'is-active': v.oid === selected() }} onClick={() => setChosen(v.oid)}>
                  <span class="sy-version-time">{fmt(v.time)}</span>
                  <span class="sy-version-device">{v.device}</span>
                </button>
              )}
            </For>
          </Show>
        </Show>
      </div>
      <div class="sy-detail">
        <div class="sy-bar">
          <span class="sy-legend">
            <span class="sy-add">+ lines in the selected version</span> <span class="sy-del">- lines only in the current note</span>
          </span>
          <Button icon="copy" disabled={!view()} onClick={() => view() && void copyText(app, view()!.old, 'Version copied')}>Copy</Button>
          <Button icon="rotate-ccw" variant="primary" disabled={!view() || !!same()} onClick={() => void restore()}>Restore</Button>
        </div>
        <div class="sy-diff" role="region" aria-label="Differences against the current note">
          <Show when={view()} fallback={<div class="sy-empty">{versions()?.length ? 'Loading' : ''}</div>}>
            <Show when={!same()} fallback={<div class="sy-empty">This version matches the current note.</div>}>
              <For each={rows()}>
                {(r) =>
                  r === null ? (
                    <div class="sy-diff-gap">...</div>
                  ) : (
                    <div class="sy-diff-row" classList={{ 'is-add': r.kind === 'add', 'is-del': r.kind === 'del' }}>
                      <span class="sy-diff-mark">{r.kind === 'add' ? '+' : r.kind === 'del' ? '-' : ' '}</span>
                      <span class="sy-diff-text">{r.text.replace(/\r?\n$/, '') || ' '}</span>
                    </div>
                  )
                }
              </For>
            </Show>
          </Show>
        </div>
      </div>
    </div>
  );
}

/** Recent syncs on this device and recent commits from every device. */
export function ActivityDialog(props: { ctl: SyncController }) {
  const [data] = createResource(async () => {
    const engine = await props.ctl.getEngine();
    const [local, commits] = await Promise.all([engine.activity(), engine.recentCommits(50).catch(() => [])]);
    return { local, commits };
  });
  const summary = (r: ActivityRecord) =>
    r.ok
      ? [`${r.committed} sent`, `${r.received} received`, r.conflicts.length ? `${r.conflicts.length} kept as conflict copies` : ''].filter(Boolean).join(', ')
      : r.error;
  return (
    <div class="sy-activity">
      <Show when={data()} fallback={<div class="sy-empty">Loading</div>}>
        <h3 class="setting-heading">Syncs on this device</h3>
        <Show when={data()!.local.length} fallback={<div class="sy-empty">No syncs yet.</div>}>
          <ul class="sy-log">
            <For each={data()!.local.slice(0, 50)}>
              {(r) => (
                <li classList={{ 'is-error': !r.ok }}>
                  <span class="sy-log-time">{fmt(r.at)}</span>
                  <span class="sy-log-text">
                    {summary(r)}
                    <Show when={r.trigger}> ({r.trigger})</Show>
                  </span>
                  <For each={r.conflicts}>{(c) => <span class="sy-log-sub">{c.path}: other version in {c.copy}</span>}</For>
                </li>
              )}
            </For>
          </ul>
        </Show>
        <h3 class="setting-heading">Recent changes from all devices</h3>
        <ul class="sy-log">
          <For each={data()!.commits}>
            {(c) => (
              <li>
                <span class="sy-log-time">{fmt(c.time)}</span>
                <span class="sy-log-text">{c.message}</span>
              </li>
            )}
          </For>
        </ul>
      </Show>
    </div>
  );
}
