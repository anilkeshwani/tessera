import { createSignal, Show } from 'solid-js';
import type { ReplaceOptions } from '../frame/findReplace';
import type { DiagramSession } from '../session';
import { DgIcon } from './icons';

export function FindBar(props: { session: DiagramSession; onClose: () => void }) {
  const [query, setQuery] = createSignal('');
  const [regex, setRegex] = createSignal(false);
  const [result, setResult] = createSignal<{ total: number; index: number } | null>(null);
  const [showReplace, setShowReplace] = createSignal(false);
  const [replacement, setReplacement] = createSignal('');
  const [replaceStatus, setReplaceStatus] = createSignal('');
  const [searching, setSearching] = createSignal(false);
  const [replacing, setReplacing] = createSignal(false);
  let searchId = 0;
  const run = async (step: 1 | -1) => {
    const id = ++searchId;
    setSearching(true);
    const found = await props.session.engine.call('find', query(), { regex: regex(), step })
      .catch(() => ({ total: 0, index: -1 }));
    if (id === searchId) {
      setResult(found);
      setSearching(false);
    }
  };
  const canReplace = () => !!query() && !searching() && !replacing();
  const replace = async (all: boolean) => {
    if (!canReplace() || (!all && !result()?.total)) return;
    setReplacing(true);
    try {
      const engine = props.session.engine as unknown as {
        call(method: 'replace', query: string, replacement: string, opts: ReplaceOptions): Promise<{ replaced: number; skipped: number }>;
      };
      const { replaced, skipped } = await engine.call('replace', query(), replacement(), { regex: regex(), all });
      setReplaceStatus(skipped ? `${replaced} replaced, ${skipped} locked skipped` : `${replaced} replaced`);
      if (replaced) await run(1);
    } catch {
      setReplaceStatus('Replace failed');
    } finally {
      setReplacing(false);
    }
  };
  return (
    <div class="dg-find dg-float" role="search">
      <div class="dg-find-row">
        <DgIcon name="find" size={15} />
        <input
          type="search"
          placeholder="Find in diagram"
          aria-label="Find in diagram"
          value={query()}
          ref={(el) => queueMicrotask(() => el.focus())}
          onInput={(e) => {
            setQuery(e.currentTarget.value);
            setReplaceStatus('');
            run(1);
          }}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === 'Enter') run(e.shiftKey ? -1 : 1);
            else if (e.key === 'Escape') props.onClose();
          }}
        />
        <Show when={query() ? result() : null}>
          {(r) => <span class="dg-find-count" aria-live="polite">{r().total ? `${r().index + 1} of ${r().total}` : 'No results'}</span>}
        </Show>
        <button type="button" class="dg-seg-btn dg-find-re" classList={{ 'is-on': regex() }} aria-pressed={regex()} aria-label="Regular expression" data-tip="Regular expression" onClick={() => { setRegex(!regex()); setReplaceStatus(''); run(1); }}>
          <DgIcon name="code" size={15} />
        </button>
        <button type="button" class="dg-seg-btn" classList={{ 'is-on': showReplace() }} aria-expanded={showReplace()} aria-label="Toggle replace" data-tip="Toggle replace" onClick={() => setShowReplace(!showReplace())}>
          <DgIcon name="replace" size={15} />
        </button>
        <button type="button" class="dg-icon-btn" aria-label="Previous match" onClick={() => run(-1)}>
          <DgIcon name="chevronDown" size={15} style={{ transform: 'rotate(180deg)' }} />
        </button>
        <button type="button" class="dg-icon-btn" aria-label="Next match" onClick={() => run(1)}>
          <DgIcon name="chevronDown" size={15} />
        </button>
        <button type="button" class="dg-icon-btn" aria-label="Close find" onClick={() => props.onClose()}>
          <DgIcon name="close" size={15} />
        </button>
      </div>
      <Show when={showReplace()}>
        <div class="dg-find-row dg-find-replace">
          <input
            type="text"
            placeholder="Replace with"
            aria-label="Replace with"
            value={replacement()}
            onInput={(e) => { setReplacement(e.currentTarget.value); setReplaceStatus(''); }}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key === 'Enter') replace(false);
              else if (e.key === 'Escape') props.onClose();
            }}
          />
          <button type="button" class="dg-chip" data-tip="Replace the current match" disabled={!canReplace() || !result()?.total} onClick={() => replace(false)}>Replace</button>
          <button type="button" class="dg-chip" data-tip="Replace all matches on this page" disabled={!canReplace()} onClick={() => replace(true)}>Replace all</button>
          <span class="dg-find-count" role="status">{replaceStatus()}</span>
        </div>
      </Show>
    </div>
  );
}
