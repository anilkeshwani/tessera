import { createEffect, createSignal, For, onCleanup, Show } from 'solid-js';
import { Button } from '@/ui/primitives';
import type { LayoutKind } from '../protocol';
import type { DiagramSession } from '../session';
import { DgIcon } from './icons';
import './arrange.css';

const layouts: { kind: LayoutKind; label: string; icon: string }[] = [
  { kind: 'tree-down', label: 'Tree down', icon: 'layoutTree' },
  { kind: 'tree-right', label: 'Tree right', icon: 'layoutTree' },
  { kind: 'organic', label: 'Organic', icon: 'layoutOrganic' },
  { kind: 'circle', label: 'Circle', icon: 'layoutCircle' },
  { kind: 'flow-down', label: 'Flow down', icon: 'layoutFlow' },
  { kind: 'flow-right', label: 'Flow right', icon: 'layoutFlow' },
  { kind: 'elk-layered', label: 'ELK layered', icon: 'layoutFlow' },
  { kind: 'elk-mrtree', label: 'ELK tree', icon: 'layoutTree' },
  { kind: 'elk-radial', label: 'ELK radial', icon: 'layoutCircle' },
  { kind: 'elk-force', label: 'ELK force', icon: 'layoutOrganic' },
];

export function openInsertMermaid(session: DiagramSession): void {
  const ui = session.app.ui;
  ui.modal({
    title: 'Insert from Mermaid',
    class: 'dg-insert-mermaid-dialog',
    content: (close) => {
      const [text, setText] = createSignal('');
      const [busy, setBusy] = createSignal(false);
      const insert = async () => {
        if (busy() || !text().trim()) return;
        setBusy(true);
        try {
          await session.engine.call('insertMermaid', text());
          close();
        } catch (error) {
          ui.notice((error as Error).message, { kind: 'error' });
        } finally {
          setBusy(false);
        }
      };

      return (
        <form class="dialog-body" onSubmit={(event) => { event.preventDefault(); void insert(); }}>
          <textarea
            autofocus
            class="dg-insert-mermaid-text"
            aria-label="Mermaid source"
            placeholder={'Paste Mermaid source, for example:\n\nflowchart LR\n  Idea --> Draft --> Review'}
            spellcheck={false}
            rows={8}
            value={text()}
            onInput={(event) => setText(event.currentTarget.value)}
          />
          <div class="dialog-actions">
            <Button onClick={close} disabled={busy()}>Cancel</Button>
            <Button type="submit" variant="primary" disabled={busy() || !text().trim()}>Insert</Button>
          </div>
        </form>
      );
    },
  });
}

export function openArrangeLayout(session: DiagramSession): void {
  const ui = session.app.ui;
  ui.modal({
    title: 'Arrange layout',
    class: 'dg-arrange-dialog',
    content: (close) => {
      const [kind, setKind] = createSignal<LayoutKind>('tree-down');
      const [preview, setPreview] = createSignal<string>();
      const [loading, setLoading] = createSignal(true);
      const [busy, setBusy] = createSignal(false);
      createEffect(() => {
        const choice = kind();
        let active = true;
        onCleanup(() => { active = false; });
        setPreview(undefined);
        setLoading(true);
        void (async () => {
          try {
            const { svg } = await session.engine.call('layout', choice, false);
            if (active && svg) setPreview('data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg));
          } catch (error) {
            if (active) ui.notice((error as Error).message, { kind: 'error' });
          } finally {
            if (active) setLoading(false);
          }
        })();
      });

      const apply = async () => {
        if (!preview() || busy()) return;
        setBusy(true);
        try {
          await session.engine.call('layout', kind(), true);
          close();
        } catch (error) {
          ui.notice((error as Error).message, { kind: 'error' });
        } finally {
          setBusy(false);
        }
      };

      return (
        <div class="dialog-body">
          <div class="dg-arrange-body">
            <div class="dg-arrange-choices" role="group" aria-label="Layouts">
              <For each={layouts}>
                {(entry) => (
                  <button
                    type="button"
                    class="dg-arrange-choice"
                    aria-pressed={kind() === entry.kind}
                    disabled={busy()}
                    onClick={() => setKind(entry.kind)}
                  >
                    <DgIcon name={entry.icon} size={18} />
                    {entry.label}
                  </button>
                )}
              </For>
            </div>
            <div class="dg-arrange-preview" aria-busy={loading()}>
              <Show when={preview()} fallback={<span role="status">{loading() ? 'Rendering preview…' : 'Preview unavailable.'}</span>}>
                {(src) => <img src={src()} alt="Diagram layout preview" />}
              </Show>
            </div>
          </div>
          <div class="dialog-actions">
            <Button onClick={close} disabled={busy()}>Cancel</Button>
            <Button variant="primary" disabled={!preview() || busy()} onClick={() => void apply()}>Apply</Button>
          </div>
        </div>
      );
    },
  });
}
