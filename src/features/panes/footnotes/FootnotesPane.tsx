import { createMemo, createResource, createSignal, For, Show } from 'solid-js';
import type { App } from '@/core/app';
import { Icon } from '@/ui/Icon';
import { currentText, EmptyState, FilterBox, useDocVersion, useMetadataVersion } from '../shared/common';
import { extractFootnotes, type FootnoteItem } from './extract';

export function FootnotesPane(props: { app: App }) {
  const app = props.app;
  const meta = useMetadataVersion(app, 200);
  const doc = useDocVersion(250);
  const [filter, setFilter] = createSignal('');
  const active = () => app.workspace.contextFile();
  const isNote = () => !!active() && /\.md$/i.test(active()!);

  const [items] = createResource(
    () => (isNote() ? ([active()!, meta(), doc()] as const) : null),
    async ([path]) => extractFootnotes(await currentText(app, path)),
  );
  // Keep the previous list while a refresh is in flight, so the pane does not blink on each edit.
  let last: FootnoteItem[] = [];
  const list = createMemo(() => {
    const cur = items();
    if (cur) last = cur;
    return isNote() ? last : [];
  });
  const shown = createMemo(() => {
    const q = filter().trim().toLowerCase();
    return q ? list().filter((f) => f.text.toLowerCase().includes(q) || f.id.toLowerCase().includes(q)) : list();
  });

  function jump(f: FootnoteItem, which: 'ref' | 'def'): void {
    const p = active();
    if (!p) return;
    const offset = which === 'ref' && f.refs.length ? f.refs[0] : (f.defStart ?? f.refs[0]);
    if (offset === undefined) return;
    const ed = app.workspace.activeEditor();
    if (ed && ed.path === p) {
      const pos = ed.offsetToPos(offset);
      ed.setCursor(pos);
      ed.scrollIntoView(pos, true);
      if (!app.workspace.isMobile()) ed.focus();
    } else void app.workspace.openFile(p, { state: { select: { from: offset, to: offset } }, target: app.workspace.activeLeaf()?.peekFile() === p ? 'tab' : undefined });
  }

  return (
    <div class="fn">
      <div class="ps-toolbar">
        <span class="ps-toolbar-title">
          <Show when={isNote() && list().length}>{list().length.toLocaleString()} {list().length === 1 ? 'footnote' : 'footnotes'}</Show>
        </span>
      </div>
      <FilterBox value={filter()} onInput={setFilter} placeholder="Filter footnotes" />
      <Show when={isNote()} fallback={<EmptyState icon="text-quote" title={active() ? 'No footnotes here' : 'No note open'}>{active() ? 'Footnotes are available for Markdown notes.' : 'Open a note to see its footnotes.'}</EmptyState>}>
        <Show
          when={shown().length > 0}
          fallback={
            <EmptyState icon="text-quote" title={list().length ? 'No footnotes match' : 'No footnotes'}>
              {list().length ? 'Try a different filter.' : 'Write [^1] in the text and [^1]: your note on its own line. Footnotes appear here.'}
            </EmptyState>
          }
        >
          <div class="ps-scroll fn-list">
            <For each={shown()}>
              {(f) => (
                <div class="fn-item" classList={{ 'is-warn': f.orphan || f.missing }}>
                  <button type="button" class="fn-main" onClick={() => jump(f, 'ref')}>
                    <span class="fn-number">{f.number}</span>
                    <span class="fn-body">
                      <span class="fn-text">{f.text || (f.missing ? 'No definition for this reference' : '(empty)')}</span>
                      <span class="fn-meta">
                        {f.inline ? 'Inline' : `[^${f.id}]`}
                        <Show when={f.refs.length > 1}> &middot; {f.refs.length} references</Show>
                        <Show when={f.orphan}> &middot; Not referenced</Show>
                      </span>
                    </span>
                  </button>
                  <Show when={!f.inline && f.defStart !== null && f.refs.length > 0}>
                    <button type="button" class="icon-btn fn-def" aria-label="Go to definition" title="Go to definition" onClick={() => jump(f, 'def')}>
                      <Icon name="arrow-down" size={14} />
                    </button>
                  </Show>
                </div>
              )}
            </For>
          </div>
        </Show>
      </Show>
    </div>
  );
}
