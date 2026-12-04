import { createSignal, onCleanup, onMount, Show } from 'solid-js';
import type { SearchSkipped } from '@/core/search/types';
import { VirtualList } from '@/ui/primitives/VirtualList';
import './replace.css';

export function SkippedSearchNotes(props: { files: SearchSkipped[] }) {
  let root!: HTMLDivElement;
  const [expanded, setExpanded] = createSignal(false);
  const [height, setHeight] = createSignal(0);
  onMount(() => {
    const measure = () => setHeight(parseFloat(getComputedStyle(root).getPropertyValue('--row-height')) * 2);
    const observer = new ResizeObserver(measure);
    observer.observe(root);
    measure();
    onCleanup(() => observer.disconnect());
  });
  return (
    <div ref={root} class="rp-search-skipped" data-testid="search-regex-skipped">
      <p role="status">Regular expression search left out {props.files.length.toLocaleString()} {props.files.length === 1 ? 'note' : 'notes'} because a line was too long or the search took too long.</p>
      <details onToggle={(e) => setExpanded(e.currentTarget.open)}>
        <summary>Show skipped notes</summary>
        <Show when={expanded() && height()}>
          <VirtualList items={props.files} rowHeight={height()} class="rp-skipped-list" role="list" tabIndex={0} aria-label="Skipped notes">
            {(file, index) => (
              <div class="rp-skipped-note" role="listitem" aria-posinset={index() + 1} aria-setsize={props.files.length}>
                <span title={file.path}>{file.path}</span>
                <span>{file.reason === 'line-length' ? 'Line too long' : 'Time limit'}</span>
              </div>
            )}
          </VirtualList>
        </Show>
      </details>
    </div>
  );
}
