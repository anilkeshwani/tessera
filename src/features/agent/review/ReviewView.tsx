import { createEffect, createMemo, createSignal, For, on, onCleanup, Show, type JSX } from 'solid-js';
import { openDocs } from '@/editor/doc/openDocs';
import { lineChanges, type DocModel } from '@/editor/doc/registry';
import { registerDiffNav } from '@/features/git/diff/navigation';
import { splitLines } from '@/core/sync/diff3';
import type { Leaf } from '@/ui/api';
import { Button } from '@/ui/primitives/controls';
import type { ReviewDeps, ReviewState } from './index';
import { buildHunks, hunkMatches, isText, revertHunk, type Hunk, type HunkLine } from './model';

const MAX_CHANGED_LINES = 2000;
const REFRESH_DELAY = 150;
const STALE = 'The note changed. Check the diff again.';
const BUSY = 'Wait for the agent to finish';

type Before = { text: string } | { binary: true } | null;

interface Loaded {
  before: Before;
  /** Null when the file does not exist. */
  after: string | null;
  /** The file exists but the vault index does not list it, as for dot files. */
  outside: boolean;
  /** False for a link or a folder, where writing could change another file. */
  plain: boolean;
}

interface ShownHunk {
  hunk: Hunk;
  lines: HunkLine[];
  /** Cut by the render limit: reverting it would change lines the user cannot see. */
  partial: boolean;
}

export function parseState(state: Record<string, unknown> | undefined): ReviewState | null {
  const { from, path, conversation } = state ?? {};
  if (typeof from !== 'string' || !from || typeof path !== 'string' || !path) return null;
  return { from, path, conversation: typeof conversation === 'string' ? conversation : '' };
}

function capHunks(hunks: Hunk[]): { shown: ShownHunk[]; truncated: boolean } {
  const shown: ShownHunk[] = [];
  let left = MAX_CHANGED_LINES;
  for (const hunk of hunks) {
    let end = 0;
    for (; end < hunk.lines.length; end++) {
      if (hunk.lines[end].kind === 'context') continue;
      if (left === 0) break;
      left--;
    }
    const partial = end < hunk.lines.length;
    if (!partial) shown.push({ hunk, lines: hunk.lines, partial });
    else {
      if (hunk.lines.slice(0, end).some((l) => l.kind !== 'context')) shown.push({ hunk, lines: hunk.lines.slice(0, end), partial });
      return { shown, truncated: true };
    }
  }
  return { shown, truncated: false };
}

const bare = (text: string) => text.replace(/\r?\n$/, '');

function range(h: Hunk): string {
  const [start, count] = h.newCount ? [h.newStart, h.newCount] : [h.oldStart, h.oldCount];
  return count === 1 ? `line ${start + 1}` : `lines ${start + 1} to ${start + count}`;
}
const capital = (s: string) => s[0].toUpperCase() + s.slice(1);

/** Lines that differ only in "\r\n" against "\n" look identical on screen, so the hunk says why. */
function endingsDiffer(h: Hunk): boolean {
  const removed = new Set(h.lines.filter((l) => l.kind === 'del').map((l) => l.text));
  return h.lines.some((l) => l.kind === 'add' && l.text.endsWith('\n') && removed.has(l.text.endsWith('\r\n') ? `${l.text.slice(0, -2)}\n` : `${l.text.slice(0, -1)}\r\n`));
}

export function ReviewView(props: { deps: ReviewDeps; leaf: Leaf }): JSX.Element {
  const { app, checkpoints } = props.deps;
  const state = createMemo(() => parseState(props.leaf.viewState().state), null, {
    equals: (a, b) => a?.from === b?.from && a?.path === b?.path && a?.conversation === b?.conversation,
  });
  const [data, setData] = createSignal<Loaded | null>(null, {
    equals: (a, b) => a === b || (!!a && !!b && a.before === b.before && a.after === b.after && a.outside === b.outside && a.plain === b.plain),
  });
  const [loadError, setLoadError] = createSignal<string | null>(null);
  const [failed, setFailed] = createSignal<{ message: string; retry: () => void } | null>(null);
  const [acting, setActing] = createSignal(false);
  let root!: HTMLDivElement;
  let seq = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  /** A checkpoint never changes, so it is read once per state. */
  let cached: { before: Before } | null = null;
  let cursor = -1;

  const openModel = (path: string): DocModel | null => {
    const model = openDocs(app)?.get(path);
    return model && !model.disposed && !model.loadError ? model : null;
  };
  /** An unsaved editor buffer is the truth; otherwise the file is, byte for byte. */
  const readAfter = async (path: string): Promise<string | null> => {
    const model = openModel(path);
    if (model?.dirty) return model.text();
    return readFile(path);
  };
  const readFile = async (path: string): Promise<string | null> => {
    if (app.vault.get(path)) return app.vault.read(path);
    return (await app.vault.fs.stat(path))?.type === 'file' ? app.vault.fs.readText(path) : null;
  };
  const isPlain = async (path: string) => (await app.vault.fs.stat(path))?.type !== 'folder' && props.deps.isPlainFile(path);
  const busy = createMemo(() => {
    const s = state();
    return !!s && props.deps.turnRunning(s.conversation);
  });

  async function load(): Promise<void> {
    clearTimeout(timer);
    const s = state();
    const id = ++seq;
    if (!s) return;
    try {
      const before = cached ? cached.before : await checkpoints.read(s.from, s.path);
      if (id !== seq) return;
      cached = { before };
      const after = await readAfter(s.path);
      const plain = await isPlain(s.path);
      if (id !== seq) return;
      setLoadError(null);
      setData({ before, after, plain, outside: after !== null && !app.vault.get(s.path) });
    } catch (err) {
      if (id === seq) setLoadError((err as Error).message);
    }
  }

  createEffect(
    on(state, () => {
      cached = null;
      cursor = -1;
      setData(null);
      setLoadError(null);
      setFailed(null);
      void load();
    }),
  );

  const touched = (...paths: string[]) => {
    const path = state()?.path;
    if (!path || !paths.includes(path)) return;
    clearTimeout(timer);
    timer = setTimeout(() => void load(), REFRESH_DELAY);
  };
  // Typing changes the buffer before any vault event does.
  const onDocChanged = (e: Event) => touched((e as CustomEvent<{ path: string }>).detail.path);
  window.addEventListener('tessera:doc-changed', onDocChanged);
  const offs = [
    app.vault.on('modify', (e) => touched(e.path)),
    app.vault.on('create', (e) => touched(e.path)),
    app.vault.on('delete', (e) => touched(e.path)),
    app.vault.on('rename', (e, oldPath) => touched(e.path, oldPath)),
  ];
  onCleanup(() => {
    seq++;
    clearTimeout(timer);
    window.removeEventListener('tessera:doc-changed', onDocChanged);
    for (const off of offs) off();
  });

  const view = createMemo(() => {
    const d = data();
    if (!d) return null;
    const { before, after } = d;
    const absentBefore = before === null;
    const label = absentBefore ? 'Delete file' : after === null ? 'Restore file' : 'Revert file';
    const oldText = before && 'text' in before ? before.text : '';
    const binary = (!!before && 'binary' in before) || !isText(oldText) || (after !== null && !isText(after));
    const same = !binary && (absentBefore ? after === null : after === oldText);
    const hunks = binary || same ? [] : buildHunks(oldText, after ?? '');
    let added = 0;
    let removed = 0;
    for (const h of hunks) {
      for (const l of h.lines) {
        if (l.kind === 'add') added++;
        else if (l.kind === 'del') removed++;
      }
    }
    return {
      label,
      binary,
      same,
      added,
      removed,
      exists: after !== null,
      outside: d.outside,
      plain: d.plain,
      /** A hunk of an added or deleted file is the whole file, which the header button handles. */
      perHunk: d.plain && !absentBefore && after !== null,
      total: splitLines(after ?? '').length,
      ...capHunks(hunks),
    };
  });

  /** Changes the open buffer and saves it, so the editor keeps its cursor and undo history. */
  async function writeDoc(model: DocModel, text: string): Promise<void> {
    if (text.includes('\r\n')) model.setLineSeparator('\r\n');
    else if (text.includes('\n')) model.setLineSeparator('\n');
    for (const c of lineChanges(model.doc.toString(), text.replace(/\r\n/g, '\n')).reverse()) model.replace(c.from, c.to, c.insert);
    await model.flush();
  }

  async function act(run: () => Promise<void>): Promise<void> {
    if (acting()) return;
    setActing(true);
    setFailed(null);
    try {
      await run();
    } catch (err) {
      setFailed({ message: (err as Error).message, retry: () => void act(run) });
    } finally {
      setActing(false);
    }
  }

  const revert = (hunk: Hunk, index: number) => {
    const s = state();
    if (!s) return;
    void act(async () => {
      if (busy()) return;
      let model = openModel(s.path);
      if (model) {
        await model.loaded;
        // Merges a change on disk that the watcher has not delivered yet.
        if (model.dirty) await model.onModify();
        if (!model.dirty) model = null;
      }
      // Checked again here: the file can have become a link since the diff was drawn.
      if (!(await isPlain(s.path))) return load();
      const current = model ? model.text() : await readFile(s.path);
      if (current === null || !hunkMatches(current, hunk)) {
        app.ui.notice(STALE);
        return load();
      }
      const next = revertHunk(current, hunk);
      if (model) await writeDoc(model, next);
      else if (app.vault.get(s.path)) await app.vault.modify(s.path, next);
      // Writing through the vault would add a file it does not index to the file tree.
      else await app.vault.fs.writeText(s.path, next);
      props.deps.onReverted(s.conversation, [s.path]);
      await load();
      const buttons = root.querySelectorAll<HTMLButtonElement>('.ag-hunk-revert');
      (buttons[Math.min(index, buttons.length - 1)] ?? root).focus();
    });
  };

  const revertFile = async () => {
    const s = state();
    const label = view()?.label;
    if (!s || !label) return;
    const ok = await app.ui.confirm({ title: `Put ${s.path} back to how it was before this turn?`, confirmLabel: label, danger: true });
    if (!ok) return;
    void act(async () => {
      // A turn can start or the file become a link while the question is open.
      if (busy()) return;
      if (!(await isPlain(s.path))) return load();
      const before = cached?.before;
      const model = openModel(s.path);
      await model?.loaded;
      if (model?.dirty && before && 'text' in before && isText(before.text)) await writeDoc(model, before.text);
      else {
        // A buffer left dirty would save itself over the restored file.
        await model?.flush();
        await checkpoints.restore(s.from, [s.path]);
      }
      props.deps.onReverted(s.conversation, [s.path]);
      await load();
    });
  };

  const open = () => {
    const s = state();
    if (!s || view()?.outside) return;
    if (!app.vault.get(s.path)) return app.ui.notice(`${s.path} no longer exists.`);
    void app.workspace.openFile(s.path, { target: 'tab' }).catch((err) => app.ui.notice(`Could not open ${s.path}: ${(err as Error).message}`, { kind: 'error' }));
  };

  onCleanup(
    registerDiffNav(props.leaf, {
      change(dir) {
        const blocks = root.querySelectorAll<HTMLElement>('.ag-hunk');
        if (!blocks.length) return;
        cursor = cursor < 0 ? (dir > 0 ? 0 : blocks.length - 1) : (cursor + dir + blocks.length) % blocks.length;
        blocks[cursor].focus();
        blocks[cursor].scrollIntoView?.({ block: 'nearest' });
      },
    }),
  );

  const gap = (lines: number) => (
    <Show when={lines > 0}>
      <div class="ag-gap">{`${lines} unchanged ${lines === 1 ? 'line' : 'lines'}`}</div>
    </Show>
  );
  const ErrorRow = (p: { message: string; retry: () => void }) => (
    <div class="ag-review-error" role="alert">
      <span>{p.message}</span>
      <Button onClick={p.retry}>Try again</Button>
    </div>
  );

  return (
    <div class="ag-review" ref={root} tabindex="-1">
      <Show when={state()} fallback={<p class="ag-review-note">Nothing to review.</p>}>
        {(s) => (
          <>
            <div class="ag-review-head">
              <button type="button" class="ag-review-path" disabled={view()?.outside} onClick={open}>{s().path}</button>
              <Show when={view()}>
                {(v) => (
                  <>
                    <Show when={v().added || v().removed}>
                      <span class="ag-review-stats">
                        <span class="ag-review-added">+{v().added}</span> <span class="ag-review-removed">{`\u2212${v().removed}`}</span>
                      </span>
                    </Show>
                    <span class="ag-review-actions">
                      <Show when={!v().same && v().plain}>
                        <Button variant="danger" disabled={acting() || busy()} title={busy() ? BUSY : undefined} onClick={() => void revertFile()}>{v().label}</Button>
                      </Show>
                      <Show when={!v().outside}>
                        <Button disabled={!v().exists} onClick={open}>Open note</Button>
                      </Show>
                    </span>
                  </>
                )}
              </Show>
            </div>
            <Show when={loadError()}>{(message) => <ErrorRow message={message()} retry={() => void load()} />}</Show>
            <Show when={failed()}>{(f) => <ErrorRow message={f().message} retry={f().retry} />}</Show>
            <Show when={view()}>
              {(v) => (
                <div class="ag-review-body">
                  <Show when={!v().plain}>
                    <p class="ag-review-note">This file is a link now. Restore it from the changes list.</p>
                  </Show>
                  <Show when={v().same}>
                    <p class="ag-review-note">No changes since this checkpoint.</p>
                  </Show>
                  <Show when={v().binary}>
                    <p class="ag-review-note">This file is not text. It can only be restored as a whole.</p>
                  </Show>
                  <For each={v().shown}>
                    {(item, i) => {
                      const prev = () => v().shown[i() - 1]?.hunk;
                      return (
                        <>
                          {gap(item.hunk.newStart - (prev() ? prev()!.newStart + prev()!.newCount : 0))}
                          <section class="ag-hunk" tabindex="-1" aria-label={capital(range(item.hunk))} onFocusIn={() => (cursor = i())}>
                            <div class="ag-hunk-head">
                              <span>{capital(range(item.hunk))}</span>
                              <Show when={endingsDiffer(item.hunk)}>
                                <span>Line endings differ</span>
                              </Show>
                              <Show when={v().perHunk && !item.partial}>
                                <Button variant="ghost" class="ag-hunk-revert" aria-label={`Revert ${range(item.hunk)}`} disabled={acting() || busy()} title={busy() ? BUSY : undefined} onClick={() => revert(item.hunk, i())}>Revert</Button>
                              </Show>
                            </div>
                            <For each={item.lines}>
                              {(line) => (
                                <div class="ag-line" data-kind={line.kind}>
                                  <span class="ag-line-no">{line.oldLine}</span>
                                  <span class="ag-line-no">{line.newLine}</span>
                                  <span class="ag-line-sign">{line.kind === 'add' ? '+' : line.kind === 'del' ? '-' : ''}</span>
                                  <span class="ag-line-text">
                                    {bare(line.text)}
                                    <Show when={line.kind !== 'context' && !line.text.endsWith('\n')}>
                                      <span class="ag-line-eof">No newline at end of file</span>
                                    </Show>
                                  </span>
                                </div>
                              )}
                            </For>
                          </section>
                        </>
                      );
                    }}
                  </For>
                  <Show when={v().truncated} fallback={v().shown.length ? gap(v().total - v().shown.at(-1)!.hunk.newStart - v().shown.at(-1)!.hunk.newCount) : null}>
                    <p class="ag-review-note">{`Showing the first ${MAX_CHANGED_LINES.toLocaleString('en-US')} changed lines.`}</p>
                  </Show>
                </div>
              )}
            </Show>
          </>
        )}
      </Show>
    </div>
  );
}
