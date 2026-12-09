import { createSignal, Show } from 'solid-js';
import type { DiagramSession } from '../session';
import { DgIcon } from './icons';

/** Finds shapes by label text on the current page; Enter steps forward, Shift+Enter back. */
export function FindBar(props: { session: DiagramSession; onClose: () => void }) {
  const [query, setQuery] = createSignal('');
  const [regex, setRegex] = createSignal(false);
  const [result, setResult] = createSignal<{ total: number; index: number } | null>(null);
  const run = (step: 1 | -1) =>
    void props.session.engine.call('find', query(), { regex: regex(), step }).then(setResult, () => setResult({ total: 0, index: -1 }));
  return (
    <div class="dg-find dg-float" role="search">
      <DgIcon name="find" size={15} />
      <input
        type="search"
        placeholder="Find in diagram"
        aria-label="Find in diagram"
        value={query()}
        ref={(el) => queueMicrotask(() => el.focus())}
        onInput={(e) => {
          setQuery(e.currentTarget.value);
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
      <button type="button" class="dg-seg-btn dg-find-re" classList={{ 'is-on': regex() }} aria-pressed={regex()} aria-label="Regular expression" data-tip="Regular expression" onClick={() => { setRegex(!regex()); run(1); }}>
        <DgIcon name="code" size={15} />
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
  );
}
