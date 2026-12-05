import { createEffect, createMemo, createSignal, For, on, onCleanup, Show, type Accessor } from 'solid-js';
import type { App } from '@/core/app';
import type { SearchResult } from '@/core/search/types';
import type { Text } from '@codemirror/state';
import { replaceQuery, type Guards } from '@/core/replace/pattern';
import type { FileSnapshot } from '@/core/replace/plan';
import { replacementFor } from '@/core/replace/substitute';
import { toLF } from '@/core/replace/eol';
import { openDocs } from '@/editor/doc/openDocs';
import { Icon } from '@/ui/Icon';
import { Button, IconButton } from '@/ui/primitives/controls';
import { longPress } from '@/ui/primitives/gestures';
import { EmptyState, FileLabel, isMod, openFileFor, Skeleton } from '../shared/common';
import { readNote, type Cancel, type Progress } from '../shared/bulk/engine';
import { sourceSnippet } from '../shared/snippet';
import { VarList, type VarListHandle } from '../shared/VarList';
import { searchState } from '../search/state';
import { noteList, plural, replaceRuns, skippedLines, undoLastReplace } from './lastRun';
import { ReplaceModel, type Entry } from './replaceModel';
import { REGEX_UNAVAILABLE, RegexScanner } from './regexScanner';
import { runReplace } from './runReplace';
import './replace.css';

export interface ReplaceHandle {
  /** Moves focus into the list and selects the first row; false when the list is empty. */
  focusList(): boolean;
  /** Asks to replace every listed match, after a confirmation. */
  replaceAll(): void;
}

type Row =
  | { kind: 'file'; key: string; entry: Entry; count: number; collapsed: boolean }
  | { kind: 'match'; key: string; entry: Entry; index: number };

const KEYS_HELP = 'Enter opens. Shift+Enter replaces. Delete dismisses.';

/**
 * The search pane's results while the Replace field is open: every hit of the query in every note
 * the search found, each shown struck through beside its replacement, with replace and dismiss per
 * hit and per note, "Replace all" behind a confirmation, progress with Cancel, and "Undo replace".
 */
export default function ReplacePanel(props: {
  app: App;
  /** Every note the search found, in its order. */
  results: Accessor<SearchResult[]>;
  searching: Accessor<boolean>;
  /** The query the results belong to. */
  searched: Accessor<string>;
  previewReady: Accessor<boolean>;
  concordance: Accessor<boolean>;
  /** Called when focus should go back to the query field. */
  onEscape: () => void;
  ref?: (h: ReplaceHandle) => void;
}) {
  const app = props.app;
  const st = searchState(app);
  const runs = replaceRuns(app);
  const mobile = app.workspace.isMobile;

  const rq = createMemo(() => replaceQuery(st.query(), { matchCase: st.matchCase(), matchAccents: st.matchAccents(), wholeWord: st.wholeWord() }));
  const guards = createMemo<Guards>(() => ({ skipCode: st.skipCode(), skipLinks: st.skipLinks() }), { skipCode: true, skipLinks: true }, {
    equals: (a, b) => a.skipCode === b.skipCode && a.skipLinks === b.skipLinks,
  });
  const ready = () => {
    const q = rq();
    return st.replaceOpen() && st.preview() && props.previewReady() && q.ok && !!st.query().trim() && props.searched() === st.query().trim();
  };

  const [tick, setTick] = createSignal(0);
  const previewDocs = new Map<string, { doc: Text; text: string }>();
  const readNotes = async (paths: string[]): Promise<(string | null)[]> => {
    const docs = openDocs(app);
    const out: (string | null)[] = new Array(paths.length).fill(null);
    const closed: number[] = [];
    await Promise.all(
      paths.map(async (p, i) => {
        const m = docs?.get(p);
        if (m && !m.disposed) {
          await m.loaded;
          if (m.loadError) out[i] = (await readNote(app, p))?.text ?? null;
          else {
            const doc = m.doc;
            const text = doc.toString();
            previewDocs.set(p, { doc, text });
            out[i] = text;
          }
        }
        else if (app.vault.get(p)) closed.push(i);
      }),
    );
    if (closed.length) {
      const texts = await app.vault.fs.readTextMany(closed.map((i) => paths[i])).catch(() => closed.map(() => null));
      // The preview works in the editor's coordinates: "\n" line breaks.
      closed.forEach((i, k) => (out[i] = texts[k] === null ? null : toLF(texts[k]!).lf));
    }
    return out;
  };
  // One scanner for the preview, which a new search cancels, and one for runs.
  const previewScan = new RegexScanner();
  const runScan = new RegexScanner();
  const model = new ReplaceModel(readNotes, () => setTick((n) => n + 1), (texts, needle, g) => previewScan.scan(texts, needle, g));
  const pending = () => (tick(), model.pending);
  const unavailable = () => (tick(), model.unavailable);
  let disposed = false;
  let cancel: Cancel | null = null;
  onCleanup(() => {
    disposed = true;
    if (cancel) cancel.cancelled = true;
    model.cancel();
    previewScan.dispose();
    runScan.dispose();
  });

  const paths = () => props.results().map((r) => r.path);
  // A search that re-runs for the same query (after an edit, say) streams a partial list first;
  // the preview keeps its list until the full one arrives, so it does not shrink and regrow.
  let shown = '';
  const refresh = () => {
    if (disposed) return;
    const q = rq();
    const key = q.ok && ready() ? JSON.stringify([props.searched(), q.needle, guards()]) : '';
    if (key && key === shown && props.searching()) return;
    shown = key;
    if (!key) previewDocs.clear();
    previewScan.cancel();
    void model.refresh(ready() ? paths() : [], ready() && q.ok ? q.needle : null, guards(), { template: st.replacement(), preserveCase: st.preserveCase() });
  };
  createEffect(on([props.results, rq, guards, props.searched, props.searching, ready], refresh));

  const touch = (path: string) => {
    if (!model.entries.has(path)) return;
    const snapshot = previewDocs.get(path);
    if (snapshot?.doc === openDocs(app)?.get(path)?.doc && snapshot?.text === model.entries.get(path)?.text) return;
    previewDocs.delete(path);
    model.invalidate(path);
    if (!runs.busy()) st.clearPreview();
  };
  const offs = [
    app.vault.on('modify', (e) => touch(e.path)),
    app.vault.on('delete', (e) => touch(e.path)),
    app.vault.on('rename', (_e, old) => touch(old)),
  ];
  const onDoc = (e: Event) => {
    const p = (e as CustomEvent<{ path?: string }>).detail?.path;
    if (p) touch(p);
  };
  window.addEventListener('tessera:doc-changed', onDoc);
  onCleanup(() => {
    offs.forEach((o) => o());
    window.removeEventListener('tessera:doc-changed', onDoc);
  });

  const [collapsed, setCollapsed] = createSignal<Set<string>>(new Set(), { equals: false });
  const totals = createMemo(() => (tick(), model.totals()));
  const rows = createMemo<Row[]>(() => {
    tick();
    if (!ready()) return [];
    const out: Row[] = [];
    const closed = collapsed();
    for (const e of model.listed()) {
      const n = e.stale ? 0 : e.occ.length - e.dismissed.size;
      const c = closed.has(e.path) !== st.collapse();
      out.push({ kind: 'file', key: `f:${e.path}`, entry: e, count: n, collapsed: c || e.stale });
      if (c || e.stale) continue;
      for (let i = 0; i < e.occ.length; i++) if (!e.dismissed.has(i)) out.push({ kind: 'match', key: `m:${e.path}:${e.occ[i].start}`, entry: e, index: i });
    }
    return out;
  });
  const heightOf = (r: Row) => (r.kind === 'file' ? (mobile() ? 48 : 30) : mobile() ? 44 : 26);

  const [selected, setSelected] = createSignal<string | null>(null);
  const [announce, setAnnounce] = createSignal('');
  const [progress, setProgress] = createSignal<Progress | null>(null);
  const [bannerHidden, setBannerHidden] = createSignal(false);
  // An undo, perhaps from the palette, shows its result even after the banner was hidden.
  createEffect(on(runs.last, () => setBannerHidden(false), { defer: true }));
  let list: VarListHandle | undefined;

  const summary = createMemo(() => {
    const t = totals();
    if (!t.matches) return '';
    return `${plural(t.matches, 'match', 'matches')} in ${plural(t.notes, 'note', 'notes')}`;
  });
  // Screen readers hear the count when a search settles, not while notes stream in.
  // An action's own message, which already states what is left, is not replaced by the count right away.
  let actionAt = -Infinity;
  const say = (text: string) => {
    actionAt = performance.now();
    setAnnounce(text);
  };
  createEffect(
    on([summary, pending], () => !pending() && ready() && performance.now() - actionAt > 2000 && setAnnounce(summary() || 'Nothing to replace'), { defer: true }),
  );

  const hitCh = createMemo(() => {
    if (!props.concordance()) return 0;
    let n = 4;
    for (const r of rows().slice(0, 400)) {
      if (r.kind !== 'match') continue;
      const o = r.entry.occ[r.index];
      n = Math.max(n, o.end - o.start + Math.min(28, st.replacement().length) + 1);
    }
    return n;
  });

  const replacementOf = (e: Entry, i: number): string => {
    const q = rq();
    return q.ok ? replacementFor(q.needle, e.text, e.occ[i], { template: st.replacement(), preserveCase: st.preserveCase() }) : '';
  };

  function keepSelection(index: number): void {
    queueMicrotask(() => {
      const rs = rows();
      if (!rs.length) {
        setSelected(null);
        props.onEscape();
        return;
      }
      const i = Math.min(index, rs.length - 1);
      setSelected(rs[i].key);
      list?.scrollToIndex(i);
    });
  }

  async function run(only?: { path: string; index?: number }, chosen?: Map<string, FileSnapshot>): Promise<void> {
    const q = rq();
    if (disposed || !ready() || !q.ok || runs.busy()) return;
    const files = chosen ?? model.snapshot(only);
    if (!files.size) return;
    const before = rows().findIndex((r) => r.key === selected());
    runs.setBusy(true);
    setBannerHidden(false);
    const c: Cancel = { cancelled: false };
    cancel = c;
    setProgress(files.size > 1 ? { done: 0, total: files.size } : null);
    try {
      const report = await runReplace(app, { needle: q.needle, guards: guards(), opts: { template: st.replacement(), preserveCase: st.preserveCase() }, files, scanner: runScan }, (p) => files.size > 1 && setProgress(p), c);
      const written = new Map(report.journal.map((j) => [j.path, toLF(j.after).lf]));
      for (const p of [...report.changed, ...report.missing, ...report.slow, ...report.failed.map((f) => f.path)]) model.invalidate(p);
      const where = report.notes === 1 && files.size === 1 ? noteList([...written.keys()]) : plural(report.notes, 'note', 'notes');
      let message = report.matches ? `Replaced ${plural(report.matches, 'match', 'matches')} in ${where}` : 'Nothing was replaced';
      if (report.failed.some((f) => f.message === REGEX_UNAVAILABLE)) message += `. ${REGEX_UNAVAILABLE}`;
      if (report.cancelled) message = `Stopped after ${plural(report.notes, 'note', 'notes')} of ${files.size.toLocaleString()}. ${message}`;
      // A run that wrote nothing leaves the previous run and its undo in place.
      const skipped = { changed: report.changed, failed: report.failed, missing: report.missing, slow: report.slow };
      const prev = runs.last();
      if (report.journal.length || !prev?.journal) runs.set({ message, ...skipped, journal: report.journal.length ? report.journal : null });
      // A run that wrote nothing keeps the previous run's undo, and still says what it skipped.
      else if (skippedLines(skipped).length) runs.set({ ...prev, followUp: skipped });
      say(`${message}.`);
      // The banner above the list reports the run and offers its undo; no notice repeats it.
      st.clearPreview();
      st.setReplacement('');
      if (!disposed && before >= 0) keepSelection(before);
    } finally {
      cancel = null;
      setProgress(null);
      runs.setBusy(false);
    }
  }

  async function replaceAll(): Promise<void> {
    const q = rq();
    if (!ready() || !q.ok || runs.busy() || pending() || props.searching()) return;
    // The confirmation states the counts of exactly the notes and matches that run, even if the list refreshes meanwhile.
    const chosen = model.snapshot();
    const t = { matches: 0, notes: chosen.size, links: 0 };
    for (const f of chosen.values()) {
      t.matches += f.include.length;
      for (const i of f.include) if (f.occ[i].link) t.links++;
    }
    if (!t.matches) return;
    const what = 'Each match';
    const into = st.replacement()
      ? q.needle.kind === 'regex' && st.replacement().includes('$')
        ? `${what} becomes "${st.replacement()}" with its groups filled in.`
        : `${what} becomes "${st.replacement()}"${st.preserveCase() ? ' in the case of the text it replaces' : ''}.`
      : 'The matches are deleted.';
    const links = t.links
      ? ` ${plural(t.links, 'match is a link target', 'matches are link targets')}, so ${t.links === 1 ? 'that link points' : 'those links point'} to a different note afterward.`
      : '';
    const ok = await app.ui.confirm({
      title: `Replace ${plural(t.matches, 'match', 'matches')} in ${plural(t.notes, 'note', 'notes')}?`,
      message: `${into}${links} "Undo replace" in the search pane restores the notes until the next replace.`,
      confirmLabel: 'Replace all',
    });
    if (ok) await run(undefined, chosen);
  }

  props.ref?.({
    focusList() {
      const first = rows()[0];
      if (!first || !list) return false;
      if (!rows().some((r) => r.key === selected())) setSelected(first.key);
      list.element.focus();
      list.scrollToIndex(Math.max(0, rows().findIndex((r) => r.key === selected())));
      return true;
    },
    replaceAll: () => void replaceAll(),
  });

  const open = (r: Row, e: MouseEvent | KeyboardEvent | null) => {
    if (r.kind === 'file') return openFileFor(app, r.entry.path, e);
    const o = r.entry.occ[r.index];
    openFileFor(app, r.entry.path, e, { state: { select: { from: o.start, to: o.end } } });
  };
  const replaceRow = (r: Row) => void run(r.kind === 'file' ? { path: r.entry.path } : { path: r.entry.path, index: r.index });
  const dismissRow = (r: Row) => {
    const idx = rows().findIndex((x) => x.key === r.key);
    if (r.kind === 'file') model.dismissFile(r.entry.path);
    else model.dismissMatch(r.entry.path, r.index);
    const t = totals();
    say(`Dismissed. ${plural(t.matches, 'match', 'matches')} left in ${plural(t.notes, 'note', 'notes')}.`);
    if (idx >= 0 && selected() === r.key) keepSelection(idx);
  };
  const toggleFile = (path: string) =>
    setCollapsed((s) => {
      s.has(path) ? s.delete(path) : s.add(path);
      return s;
    });
  const rowMenu = (r: Row, at: MouseEvent | { x: number; y: number }) => {
    setSelected(r.key);
    app.ui.menu(
      [
        { label: r.kind === 'file' ? 'Replace in this note' : 'Replace', icon: 'replace', disabled: runs.busy() || r.entry.stale, onClick: () => replaceRow(r) },
        { label: r.kind === 'file' ? 'Dismiss this note' : 'Dismiss', icon: 'x', onClick: () => dismissRow(r) },
        { type: 'separator' },
        { label: 'Open', icon: 'file-text', onClick: () => open(r, null) },
        { label: 'Open in new tab', icon: 'external-link', onClick: () => void app.workspace.openFile(r.entry.path, { target: 'tab' }) },
      ],
      at,
    );
  };

  function onListKey(e: KeyboardEvent): void {
    const rs = rows();
    if (!rs.length) return;
    let idx = rs.findIndex((r) => r.key === selected());
    const go = (i: number) => {
      idx = Math.max(0, Math.min(rs.length - 1, i));
      setSelected(rs[idx].key);
      list?.scrollToIndex(idx);
    };
    const r = rs[idx];
    switch (e.key) {
      case 'ArrowDown': e.preventDefault(); go(idx < 0 ? 0 : idx + 1); break;
      case 'ArrowUp':
        e.preventDefault();
        if (idx <= 0) props.onEscape();
        else go(idx - 1);
        break;
      case 'Home': e.preventDefault(); go(0); break;
      case 'End': e.preventDefault(); go(rs.length - 1); break;
      case 'PageDown': e.preventDefault(); go(idx + 8); break;
      case 'PageUp': e.preventDefault(); go(idx - 8); break;
      case 'ArrowLeft':
      case 'ArrowRight':
        if (r?.kind === 'file' && !r.entry.stale && (e.key === 'ArrowLeft') !== r.collapsed) {
          e.preventDefault();
          toggleFile(r.entry.path);
        } else if (r?.kind === 'match' && e.key === 'ArrowLeft') {
          e.preventDefault();
          go(rs.findIndex((x) => x.kind === 'file' && x.entry === r.entry));
        }
        break;
      case 'Enter':
        if (!r) break;
        e.preventDefault();
        if (e.shiftKey) {
          if (r.entry.stale) model.include(r.entry.path);
          else replaceRow(r);
        } else open(r, e);
        break;
      case 'Delete':
      case 'Backspace':
        if (!r) break;
        e.preventDefault();
        dismissRow(r);
        break;
      case 'ContextMenu':
      case 'F10':
        if (!r || (e.key === 'F10' && !e.shiftKey)) break;
        e.preventDefault();
        {
          const el = list?.element.querySelector('.is-selected') as HTMLElement | null;
          const box = (el ?? list!.element).getBoundingClientRect();
          rowMenu(r, { x: box.left + 24, y: box.bottom });
        }
        break;
      case 'Escape': e.preventDefault(); props.onEscape(); break;
    }
  }

  const last = runs.last;
  const t = totals;
  const leftParts = createMemo(() => {
    const l = t().left;
    const parts: { text: string; action?: { label: string; run: () => void } }[] = [];
    if (l.code) parts.push({ text: `${plural(l.code, 'in code', 'in code')}`, action: { label: 'Include code', run: () => st.setSkipCode(false) } });
    if (l.link) parts.push({ text: `${plural(l.link, 'in a link target', 'in link targets')}`, action: { label: 'Include link targets', run: () => st.setSkipLinks(false) } });
    if (l.key) parts.push({ text: `${plural(l.key, 'property name', 'property names')}` });
    const slow = t().slow;
    if (slow.length) parts.push({ text: `${plural(slow.length, 'note', 'notes')} the regular expression took too long on (${noteList(slow)})` });
    return parts;
  });

  return (
    <div class="rp" classList={{ 'is-idle': !st.preview() }} style={props.concordance() ? { '--sr-hit-ch': String(hitCh()) } : undefined} aria-busy={runs.busy()}>
      <p class="rp-notes">{st.wholeWord() ? 'Matches whole words only.' : 'Matches inside words are included.'}</p>
      <Show when={last() && !bannerHidden()}>
        <div class="rp-banner" role="status" data-testid="replace-banner">
          <Icon name={last()!.undone ? 'undo-2' : 'check'} size={14} class="rp-banner-icon" />
          <div class="rp-banner-text">
            <Show
              when={last()!.undone}
              fallback={
                <>
                  <span>{last()!.message}.</span>
                  <For each={skippedLines(last()!)}>{(line) => <span class="rp-banner-warn"> {line}</span>}</For>
                  <Show when={last()!.followUp}>
                    {(f) => (
                      <span class="rp-banner-warn" data-testid="replace-followup">
                        {' '}
                        The next replace changed nothing. {skippedLines(f()).join(' ')}
                      </span>
                    )}
                  </Show>
                </>
              }
            >
              {(u) => (
                <>
                  <span>Restored {plural(u().restored, 'note', 'notes')}.</span>
                  <Show when={u().refused.length}>
                    <span class="rp-banner-warn">
                      {' '}
                      {plural(u().refused.length, 'note', 'notes')} changed after the replace and {u().refused.length === 1 ? 'was' : 'were'} not undone: {noteList(u().refused)}.
                    </span>
                  </Show>
                </>
              )}
            </Show>
          </div>
          <Show when={last()!.journal}>
            <button type="button" class="rp-link-btn rp-undo" data-testid="replace-undo" disabled={runs.busy()} onClick={() => void undoLastReplace(app)}>
              Undo replace
            </button>
          </Show>
          <IconButton icon="x" label="Hide message" size={14} class="rp-banner-close" onClick={() => setBannerHidden(true)} />
        </div>
      </Show>

      <Show
        when={progress()}
        fallback={
          <Show when={ready()}>
            <div class="sr-bar rp-bar">
              <div class="sr-summary" title={summary()}>
                <span class="sr-summary-text" data-testid="replace-summary">{summary() || (pending() ? '' : 'Nothing to replace')}</span>
                <Show when={pending() > 0 || props.searching()}>
                  <span class="ps-spinner" aria-label="Reading notes" />
                </Show>
              </div>
              <IconButton icon="chevrons-down-up" label="Collapse results" size={15} active={st.collapse()} onClick={() => st.setCollapse(!st.collapse())} />
              <Button
                class="rp-all"
                variant="primary"
                data-testid="replace-all"
                disabled={!t().matches || runs.busy() || pending() > 0 || props.searching()}
                title={pending() > 0 ? 'Still reading notes' : 'Replace every listed match (Cmd+Enter in the Replace field)'}
                onClick={() => void replaceAll()}
              >
                Replace all
              </Button>
            </div>
          </Show>
        }
      >
        {(p) => (
          <div class="rp-progress-row">
            <div class="rp-progress" role="progressbar" aria-label="Replacing" aria-valuemin={0} aria-valuemax={p().total} aria-valuenow={p().done}>
              <div class="rp-progress-text">
                Replacing in {p().done.toLocaleString()} of {plural(p().total, 'note', 'notes')}
              </div>
              <div class="rp-progress-track">
                <div class="rp-progress-fill" style={{ width: `${p().total ? Math.round((p().done / p().total) * 100) : 0}%` }} />
              </div>
            </div>
            <Button
              data-testid="replace-cancel"
              onClick={() => {
                if (!cancel) return;
                cancel.cancelled = true;
                runScan.cancel();
              }}
            >
              Cancel
            </Button>
          </div>
        )}
      </Show>

      <Show when={ready() && unavailable()}>
        <div class="rp-notes" role="status">{REGEX_UNAVAILABLE}</div>
      </Show>
      <Show when={ready() && (leftParts().length || t().dismissed || t().stale)}>
        <div class="rp-notes">
          <Show when={leftParts().length}>
            <div class="rp-note" data-testid="replace-left-out">
              <span>Left out: </span>
              <For each={leftParts()}>
                {(part, i) => (
                  <>
                    {i() > 0 ? (i() === leftParts().length - 1 ? ' and ' : ', ') : ''}
                    <span>{part.text}</span>
                    <Show when={part.action}>
                      {' '}
                      <button type="button" class="rp-link-btn" onClick={() => part.action!.run()}>
                        {part.action!.label.toLowerCase()}
                      </button>
                    </Show>
                  </>
                )}
              </For>
            </div>
          </Show>
          <Show when={t().dismissed || t().stale}>
            <div class="rp-note">
              <span>
                {[t().dismissed ? `${plural(t().dismissed, 'match', 'matches')} dismissed` : '', t().stale ? `${plural(t().stale, 'note', 'notes')} held back after a change` : '']
                  .filter(Boolean)
                  .join(', ')}
                .{' '}
              </span>
              <button type="button" class="rp-link-btn" data-testid="replace-restore" onClick={() => model.restoreAll()}>
                Restore all
              </button>
            </div>
          </Show>
        </div>
      </Show>

      <span class="rp-sr-only" aria-live="polite" data-testid="replace-announce">
        {announce()}
      </span>
      <span class="rp-sr-only" id="rp-keys-help">
        {KEYS_HELP}
      </span>

      <Show
        when={rows().length > 0}
        fallback={
          <Show
            when={st.preview() && st.query().trim()}
            fallback={
              <p class="rp-notes">Choose Preview or press Enter in the replacement field to check changes.</p>
            }
          >
            <Show
              when={rq().ok}
              fallback={
                <div class="rp-why" role="note" data-testid="replace-why">
                  <Icon name="info" size={16} />
                  <span>{(rq() as { reason: string }).reason}</span>
                </div>
              }
            >
              <Show when={ready() && !props.searching() && !pending()} fallback={<Skeleton rows={5} />}>
                <Show
                  when={t().dismissed || t().stale}
                  fallback={
                    <EmptyState icon="replace" title="Nothing to replace">
                      No note has a match outside {st.skipCode() ? 'code, ' : ''}
                      {st.skipLinks() ? 'link targets and ' : ''}property names.
                    </EmptyState>
                  }
                >
                  <EmptyState icon="replace" title="Nothing left to replace">
                    Dismissed matches stay out of the replace until you restore them.
                  </EmptyState>
                </Show>
              </Show>
            </Show>
          </Show>
        }
      >
        <VarList
          items={rows()}
          heightOf={heightOf}
          class="sr-list rp-list"
          tabIndex={0}
          aria-label="Replace preview"
          ref={(h) => {
            list = h;
            h.element.setAttribute('aria-keyshortcuts', 'Enter Shift+Enter Delete');
            h.element.setAttribute('aria-describedby', 'rp-keys-help');
          }}
          onKeyDown={onListKey}
        >
          {(row) =>
            row.kind === 'file' ? (
              <FileRow
                row={row}
                selected={selected() === row.key}
                busy={runs.busy()}
                onSelect={() => setSelected(row.key)}
                onToggle={() => toggleFile(row.entry.path)}
                onOpen={(e) => open(row, e)}
                onReplace={() => replaceRow(row)}
                onDismiss={() => dismissRow(row)}
                onInclude={() => model.include(row.entry.path)}
                onMenu={(at) => rowMenu(row, at)}
              />
            ) : (
              <MatchRow
                row={row}
                selected={selected() === row.key}
                busy={runs.busy()}
                concordance={props.concordance()}
                replacement={replacementOf(row.entry, row.index)}
                onSelect={() => setSelected(row.key)}
                onOpen={(e) => open(row, e)}
                onReplace={() => replaceRow(row)}
                onDismiss={() => dismissRow(row)}
                onMenu={(at) => rowMenu(row, at)}
              />
            )
          }
        </VarList>
      </Show>
    </div>
  );
}

function RowActions(props: { kind: 'file' | 'match'; busy: boolean; onReplace: () => void; onDismiss: () => void }) {
  const stop = (fn: () => void) => (e: MouseEvent) => {
    e.stopPropagation();
    fn();
  };
  return (
    <span class="rp-actions">
      <IconButton
        icon="replace"
        label={props.kind === 'file' ? 'Replace in this note' : 'Replace'}
        size={14}
        class="rp-act"
        tabIndex={-1}
        disabled={props.busy}
        data-testid={props.kind === 'file' ? 'replace-file' : 'replace-match'}
        onClick={stop(props.onReplace)}
      />
      <IconButton
        icon="x"
        label={props.kind === 'file' ? 'Dismiss this note' : 'Dismiss'}
        size={14}
        class="rp-act"
        tabIndex={-1}
        disabled={props.busy}
        data-testid={props.kind === 'file' ? 'dismiss-file' : 'dismiss-match'}
        onClick={stop(props.onDismiss)}
      />
    </span>
  );
}

function FileRow(props: {
  row: Extract<Row, { kind: 'file' }>;
  selected: boolean;
  busy: boolean;
  onSelect: () => void;
  onToggle: () => void;
  onOpen: (e: MouseEvent) => void;
  onReplace: () => void;
  onDismiss: () => void;
  onInclude: () => void;
  onMenu: (at: MouseEvent | { x: number; y: number }) => void;
}) {
  const r = props.row;
  const press = longPress((at) => props.onMenu(at));
  return (
    <div
      class="sr-file rp-file"
      classList={{ 'is-selected': props.selected, 'is-collapsed': r.collapsed, 'is-stale': r.entry.stale }}
      role="option"
      aria-selected={props.selected}
      aria-expanded={r.entry.stale ? undefined : !r.collapsed}
      aria-label={r.entry.stale ? `${r.entry.path}, changed since you dismissed a match, held back` : `${r.entry.path}, ${plural(r.count, 'match', 'matches')}`}
      data-path={r.entry.path}
      onClick={(e) => {
        props.onSelect();
        if (isMod(e)) props.onOpen(e);
        else if (!r.entry.stale) props.onToggle();
      }}
      onContextMenu={(e) => {
        e.preventDefault();
        props.onMenu(e);
      }}
      {...press}
    >
      <Icon name="chevron-right" size={14} class="ps-chevron sr-file-chevron" />
      <FileLabel path={r.entry.path} />
      <Show
        when={!r.entry.stale}
        fallback={
          <>
            <span class="rp-stale" title="This note changed after you dismissed one of its matches. Include it to list its matches again.">
              Changed
            </span>
            <button
              type="button"
              class="rp-link-btn"
              tabIndex={-1}
              onClick={(e) => {
                e.stopPropagation();
                props.onInclude();
              }}
            >
              Include
            </button>
          </>
        }
      >
        <span class="ps-count ps-badge">{r.count}</span>
        <RowActions kind="file" busy={props.busy} onReplace={props.onReplace} onDismiss={props.onDismiss} />
      </Show>
    </div>
  );
}

function MatchRow(props: {
  row: Extract<Row, { kind: 'match' }>;
  selected: boolean;
  busy: boolean;
  concordance: boolean;
  replacement: string;
  onSelect: () => void;
  onOpen: (e: MouseEvent) => void;
  onReplace: () => void;
  onDismiss: () => void;
  onMenu: (at: MouseEvent | { x: number; y: number }) => void;
}) {
  const r = props.row;
  const o = r.entry.occ[r.index];
  const snip = sourceSnippet(r.entry.text, o.start, o.end, props.concordance ? 90 : 40);
  const press = longPress((at) => props.onMenu(at));
  const label = () =>
    `Line ${snip.line + 1}: ${snip.hit} ${props.replacement ? `becomes ${props.replacement}` : 'is deleted'}${o.link ? ', in a link target' : ''}`;
  return (
    <div
      class="sr-match rp-match"
      classList={{ 'is-selected': props.selected }}
      role="option"
      aria-selected={props.selected}
      aria-label={label()}
      onClick={(e) => {
        props.onSelect();
        props.onOpen(e);
      }}
      onContextMenu={(e) => {
        e.preventDefault();
        props.onMenu(e);
      }}
      {...press}
    >
      <div class="sr-match-line" aria-hidden="true">
        <span class="sr-snip-pre rp-pre" classList={{ 'is-empty': !snip.pre }}>
          <span class="rp-pre-text">{snip.pre}</span>
        </span>
        <span class="sr-snip-hit rp-hit" title={`${snip.hit} \u2192 ${props.replacement}`}>
          <Show when={o.link}>
            <Icon name="link" size={11} class="rp-link-icon" />
          </Show>
          <del class="rp-old">{snip.hit}</del>
          <Show when={props.replacement}>
            <ins class="rp-new">{props.replacement}</ins>
          </Show>
        </span>
        <span class="sr-snip-post">{snip.post}</span>
        <Show when={props.concordance}>
          <span class="sr-snip-num">{snip.line + 1}</span>
        </Show>
      </div>
      <RowActions kind="match" busy={props.busy} onReplace={props.onReplace} onDismiss={props.onDismiss} />
    </div>
  );
}
