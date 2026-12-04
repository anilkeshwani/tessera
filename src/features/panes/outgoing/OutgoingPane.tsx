import { createEffect, createMemo, createSignal, For, on, onCleanup, Show } from 'solid-js';
import type { App } from '@/core/app';
import { IMAGE_EXTS, extname, isMarkdown, stem } from '@/core/path';
import { Icon } from '@/ui/Icon';
import { Button } from '@/ui/primitives/controls';
import { longPress } from '@/ui/primitives/gestures';
import { applyReplacements, buildNameIndex, findNameMentions, relocate, type NameMention } from '../backlinks/mentions';
import { countTypes, TypeChip, TypeFilter } from '../shared/linkTypes';
import { contextOf } from '../shared/snippet';
import {
  copyToClipboard, currentText, debounce, EmptyState, FileLabel, FilterBox, nextTick, openFileFor, SectionHeader, useDocVersion, useMetadataVersion,
} from '../shared/common';

interface Target {
  /** Resolved vault path, or the unresolved link text. */
  key: string;
  count: number;
}

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

function sortedTargets(map: ReadonlyMap<string, number> | undefined, filter: string): Target[] {
  const q = filter.trim().toLowerCase();
  const out: Target[] = [];
  for (const [key, count] of map ?? []) if (!q || key.toLowerCase().includes(q)) out.push({ key, count });
  return out.sort((a, b) => collator.compare(a.key, b.key));
}

function iconFor(path: string): string {
  const ext = extname(path);
  if (isMarkdown(path)) return 'file-text';
  if (IMAGE_EXTS.has(ext)) return 'file-image';
  if (ext === 'pdf') return 'file-text';
  return 'file';
}

export function OutgoingPane(props: { app: App }) {
  const app = props.app;
  const version = useMetadataVersion(app);
  const [filter, setFilter] = createSignal('');
  const [linksOpen, setLinksOpen] = createSignal(true);
  const [unresolvedOpen, setUnresolvedOpen] = createSignal(true);
  const [unlinkedOpen, setUnlinkedOpen] = createSignal(true);
  const active = () => app.workspace.contextFile();

  // Target (vault path, or the link text when unresolved) -> types of the links to it, sorted.
  const typesByTarget = createMemo(() => {
    version();
    const source = active();
    const out = new Map<string, string[]>();
    if (!source) return out;
    for (const l of app.metadata.getCache(source)?.links ?? []) {
      if (!l.type || !l.path) continue;
      const key = app.metadata.resolve(l.path, source) ?? l.path;
      const list = out.get(key) ?? out.set(key, []).get(key)!;
      if (!list.includes(l.type)) list.push(l.type);
    }
    for (const list of out.values()) list.sort();
    return out;
  });
  const [typeFilter, setTypeFilter] = createSignal<string | null>(null);
  const types = createMemo(() => countTypes([...typesByTarget().values()].flat()));
  const activeType = () => {
    const t = typeFilter();
    return t !== null && types().some((x) => x.name === t) ? t : null;
  };
  const byType = (list: Target[]) => {
    const t = activeType();
    return t === null ? list : list.filter((x) => typesByTarget().get(x.key)?.includes(t));
  };
  const resolved = createMemo(() => (version(), active() ? byType(sortedTargets(app.metadata.resolvedLinks.get(active()!), filter())) : []));
  const unresolved = createMemo(() => (version(), active() ? byType(sortedTargets(app.metadata.unresolvedLinks.get(active()!), filter())) : []));

  const fileMenu = (path: string, at: MouseEvent | { x: number; y: number }) =>
    app.ui.menu(
      [
        { label: 'Open', icon: 'file-text', onClick: () => void app.workspace.openFile(path) },
        { label: 'Open in new tab', icon: 'external-link', onClick: () => void app.workspace.openFile(path, { target: 'tab' }) },
        { label: 'Open to the right', icon: 'columns-2', onClick: () => void app.workspace.openFile(path, { target: 'split-right' }) },
        { label: 'Copy path', icon: 'clipboard', onClick: () => void copyToClipboard(app, path, 'Path copied') },
      ],
      at,
    );

  return (
    <div class="og">
      <div class="ps-toolbar">
        <span class="ps-toolbar-title">
          <Show when={active()}>
            {resolved().length.toLocaleString()} {resolved().length === 1 ? 'link' : 'links'}
            <Show when={unresolved().length}>, {unresolved().length.toLocaleString()} unresolved</Show>
          </Show>
        </span>
      </div>
      <FilterBox value={filter()} onInput={setFilter} placeholder="Filter outgoing links" />
      <TypeFilter types={types()} value={activeType()} onChange={setTypeFilter} />
      <Show when={active()} fallback={<EmptyState icon="link-2" title="No note open">Open a note to see the links that leave it.</EmptyState>}>
        {(path) => (
          <div class="ps-scroll">
            <SectionHeader title="Links" count={resolved().length} open={linksOpen()} onToggle={() => setLinksOpen(!linksOpen())} />
            <Show when={linksOpen()}>
              <Show when={resolved().length} fallback={<div class="ps-note">{filter() ? 'No links match the filter.' : 'This note has no links to other files.'}</div>}>
                <div class="og-list">
                  <For each={resolved()}>
                    {(t) => (
                      <div
                        class="og-row"
                        role="button"
                        tabIndex={0}
                        onClick={(e) => openFileFor(app, t.key, e)}
                        onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), openFileFor(app, t.key, e))}
                        onContextMenu={(e) => { e.preventDefault(); fileMenu(t.key, e); }}
                        {...longPress((p) => fileMenu(t.key, p))}
                      >
                        <Icon name={iconFor(t.key)} size={15} class="og-icon" />
                        <FileLabel app={app} path={t.key} stripExt={isMarkdown(t.key)} />
                        <For each={typesByTarget().get(t.key) ?? []}>{(type) => <TypeChip type={type} />}</For>
                        <Show when={t.count > 1}><span class="ps-count">{t.count}</span></Show>
                      </div>
                    )}
                  </For>
                </div>
              </Show>
            </Show>

            <SectionHeader title="Unresolved links" count={unresolved().length} open={unresolvedOpen()} onToggle={() => setUnresolvedOpen(!unresolvedOpen())} />
            <Show when={unresolvedOpen()}>
              <Show when={unresolved().length} fallback={<div class="ps-note">Every link in this note points to an existing file.</div>}>
                <div class="og-list">
                  <For each={unresolved()}>
                    {(t) => (
                      <button type="button" class="og-row is-unresolved" title="Create this note" onClick={() => void app.workspace.openLink(t.key, path())}>
                        <Icon name="file-plus" size={15} class="og-icon" />
                        <span class="ps-file-label"><span class="ps-file-name">{t.key}</span></span>
                        <For each={typesByTarget().get(t.key) ?? []}>{(type) => <TypeChip type={type} />}</For>
                        <Show when={t.count > 1}><span class="ps-count">{t.count}</span></Show>
                        <span class="og-create">Create</span>
                      </button>
                    )}
                  </For>
                </div>
              </Show>
            </Show>

            <UnlinkedInNote app={app} path={path()} open={unlinkedOpen()} onToggle={() => setUnlinkedOpen(!unlinkedOpen())} filter={filter()} />
          </div>
        )}
      </Show>
    </div>
  );
}

function UnlinkedInNote(props: { app: App; path: string; open: boolean; onToggle: () => void; filter: string }) {
  const app = props.app;
  const docVersion = useDocVersion(500);
  const metaVersion = useMetadataVersion(app, 600);
  const [structure, setStructure] = createSignal(0);
  const bumpStructure = debounce(() => setStructure((n) => n + 1), 400);
  const offs = [app.vault.on('create', bumpStructure), app.vault.on('delete', bumpStructure), app.vault.on('rename', bumpStructure)];
  onCleanup(() => {
    offs.forEach((o) => o());
    bumpStructure.cancel();
  });

  const [text, setText] = createSignal('');
  const [mentions, setMentions] = createSignal<NameMention[]>([]);
  const [loaded, setLoaded] = createSignal(false);
  let seq = 0;
  let nameIndex: { structure: number; value: ReturnType<typeof buildNameIndex> } | null = null;

  async function scan(): Promise<void> {
    const my = ++seq;
    const t = await currentText(app, props.path).catch(() => '');
    if (my !== seq) return;
    await nextTick();
    if (nameIndex?.structure !== structure()) {
      const entries: { name: string; path: string }[] = [];
      for (const f of app.vault.markdownFiles()) {
        entries.push({ name: f.stem, path: f.path });
        for (const a of app.metadata.aliases(f.path)) entries.push({ name: a, path: f.path });
      }
      nameIndex = { structure: structure(), value: buildNameIndex(entries) };
    }
    if (my !== seq) return;
    setText(t);
    setMentions(findNameMentions(t, nameIndex.value, { exclude: new Set([props.path]) }).slice(0, 300));
    setLoaded(true);
  }
  const rescan = debounce(() => void scan(), 150);
  onCleanup(() => {
    rescan.cancel();
    seq++;
  });
  createEffect(on([() => props.open, () => props.path, docVersion, metaVersion, structure], ([open]) => open && rescan()));
  createEffect(on(() => props.path, () => setLoaded(false), { defer: true }));

  const groups = createMemo(() => {
    const q = props.filter.trim().toLowerCase();
    const map = new Map<string, NameMention[]>();
    for (const m of mentions()) {
      const target = m.paths[0];
      if (q && !target.toLowerCase().includes(q)) continue;
      (map.get(target) ?? map.set(target, []).get(target)!).push(m);
    }
    return [...map].sort((a, b) => collator.compare(stem(a[0]), stem(b[0])));
  });

  async function link(target: string, items: NameMention[]): Promise<void> {
    const ed = app.workspace.activeEditor();
    const targetStem = stem(target);
    const linkFor = (m: NameMention) => app.metadata.generateLink(target, props.path, '', m.matched === targetStem ? undefined : m.matched);
    try {
      if (ed && ed.path === props.path) {
        // Edit through the live buffer, last mention first so offsets stay valid.
        const cur = ed.getValue();
        const reps = items
          .map((m) => ({ r: relocate(cur, m.matched, m.start), m }))
          .filter((x): x is { r: { start: number; end: number }; m: NameMention } => !!x.r)
          .sort((a, b) => b.r.start - a.r.start);
        for (const { r, m } of reps) ed.replaceRange(linkFor(m), ed.offsetToPos(r.start), ed.offsetToPos(r.end));
      } else {
        await app.vault.process(props.path, (cur) => {
          const reps = items.flatMap((m) => {
            const r = relocate(cur, m.matched, m.start);
            return r ? [{ start: r.start, end: r.end, text: linkFor(m) }] : [];
          });
          return applyReplacements(cur, reps);
        });
      }
      setMentions((all) => all.filter((m) => !items.includes(m)));
    } catch (err) {
      console.error('linking failed', err);
      app.ui.notice('Could not link the mention', { kind: 'error' });
    }
  }

  return (
    <>
      <SectionHeader title="Unlinked mentions" count={loaded() ? groups().reduce((n, g) => n + g[1].length, 0) : undefined} open={props.open} onToggle={props.onToggle} />
      <Show when={props.open}>
        <Show when={groups().length} fallback={<div class="ps-note">{loaded() ? 'No mentions of other notes found in this note.' : 'Scanning…'}</div>}>
          <div class="bl-list">
            <For each={groups()}>
              {([target, items]) => (
                <div class="bl-file is-open">
                  <div class="bl-file-head">
                    <div class="bl-file-toggle is-static">
                      <FileLabel app={app} path={target} />
                      <span class="ps-count">{items.length}</span>
                    </div>
                    <Show when={items.length > 1}>
                      <Button variant="ghost" class="bl-link-all" onClick={() => void link(target, items)}>Link all</Button>
                    </Show>
                  </div>
                  <div class="bl-refs">
                    <For each={items}>
                      {(m) => {
                const ctx = () => {
                          const t = text();
                          const ls = t.lastIndexOf('\n', m.start - 1) + 1;
                          const le = t.indexOf('\n', m.end);
                          return contextOf(t.slice(ls, le < 0 ? t.length : le), m.start - ls, m.end - ls, 70, 120);
                        };
                        return (
                          <div class="bl-ref bl-unlinked">
                            <button
                              type="button"
                              class="bl-ref-main"
                              onClick={() => {
                                const ed = app.workspace.activeEditor();
                                if (ed && ed.path === props.path) {
                                  const pos = ed.offsetToPos(m.start);
                                  ed.setSelection(pos, ed.offsetToPos(m.end));
                                  ed.scrollIntoView(pos, true);
                                } else void app.workspace.openFile(props.path, { state: { select: { from: m.start, to: m.end } } });
                              }}
                            >
                              <span class="bl-context"><span class="bl-context-line">{ctx().before}<mark class="bl-hit">{ctx().hit}</mark>{ctx().after}</span></span>
                            </button>
                            <Button class="bl-link-btn" onClick={() => void link(target, [m])}>Link</Button>
                          </div>
                        );
                      }}
                    </For>
                  </div>
                </div>
              )}
            </For>
          </div>
        </Show>
      </Show>
    </>
  );
}
