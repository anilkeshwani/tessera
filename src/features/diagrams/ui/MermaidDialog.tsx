import { createResource, createSignal, For, Show } from 'solid-js';
import type { App } from '@/core/app';
import { NOT_EXPORTED, toMermaid, type MermaidReportRow } from '../mermaid/export';
import type { DiagramSession } from '../session';
import { Button } from '@/ui/primitives';
import { DgIcon } from './icons';

/**
 * "Copy as Mermaid": the generated flowchart beside a report of what it simplified or left out.
 * The selection is exported when there is one, otherwise the current page.
 */
export function MermaidDialog(props: { app: App; session: DiagramSession; onClose: () => void }) {
  const s = props.session;
  const selection = s.selection().count > 0;
  const [out] = createResource(async () => toMermaid(await s.engine.call('mermaid', selection)));
  const [copied, setCopied] = createSignal('');

  const copy = async (fenced: boolean) => {
    const o = out();
    if (!o) return;
    await navigator.clipboard.writeText(fenced ? '```mermaid\n' + o.text + '```\n' : o.text);
    setCopied(fenced ? 'Copied as a code block' : 'Copied the source');
  };
  const reveal = (row: MermaidReportRow) => void s.engine.call('reveal', row.cellId, undefined, { select: true, flash: true });

  const Rows = (p: { title: string; rows: MermaidReportRow[] }) => (
    <Show when={p.rows.length}>
      <div class="dg-mm-group">
        <div class="dg-mm-group-title">{`${p.title} (${p.rows.length})`}</div>
        <For each={p.rows}>
          {(r) => (
            <button type="button" class="dg-mm-row" onClick={() => reveal(r)}>
              <span class="dg-mm-row-label">{r.label}</span>
              <span class="dg-mm-row-reason">{r.reason}</span>
            </button>
          )}
        </For>
      </div>
    </Show>
  );

  return (
    <div class="dg-modal-backdrop" onClick={(e) => e.target === e.currentTarget && props.onClose()} onKeyDown={(e) => e.key === 'Escape' && props.onClose()}>
      <div class="dg-modal dg-mm" role="dialog" aria-modal="true" aria-labelledby="dg-mm-title">
        <div class="dg-panel-head">
          <span class="dg-panel-title" id="dg-mm-title">{selection ? 'Copy selection as Mermaid' : 'Copy page as Mermaid'}</span>
          <button type="button" class="dg-icon-btn" aria-label="Close" onClick={() => props.onClose()}>
            <DgIcon name="close" size={16} />
          </button>
        </div>
        <Show when={out()} fallback={<div class="dg-mm-wait">{out.error ? `Could not export: ${String(out.error.message ?? out.error)}` : 'Reading the diagram...'}</div>}>
          {(o) => (
            <div class="dg-mm-body">
              <textarea class="dg-mm-text" readOnly spellcheck={false} aria-label="Mermaid source" value={o().text} />
              <div class="dg-mm-report" aria-label="Report">
                <Show when={o().connectorsLeftOut}>
                  <div class="dg-mm-warn" role="alert">{`${o().connectorsLeftOut} ${o().connectorsLeftOut === 1 ? 'connector is' : 'connectors are'} not in the text`}</div>
                </Show>
                <p class="dg-mm-note">{NOT_EXPORTED}</p>
                <Rows title="Left out" rows={o().leftOut} />
                <Rows title="Simplified" rows={o().simplified} />
                <Show when={!o().leftOut.length && !o().simplified.length}>
                  <p class="dg-mm-note">Every shape and connector is in the text.</p>
                </Show>
              </div>
            </div>
          )}
        </Show>
        <div class="dg-modal-actions">
          <span class="dg-mm-copied" role="status">
            {copied()}
          </span>
          <Button variant="ghost" disabled={!out()} onClick={() => void copy(false)}>
            Copy source
          </Button>
          <Button variant="primary" disabled={!out()} onClick={() => void copy(true)}>
            Copy as code block
          </Button>
        </div>
      </div>
    </div>
  );
}
