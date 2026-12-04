import { Show, type JSX } from 'solid-js';
import { Icon } from '@/ui/Icon';
import { Highlighted } from '@/ui/primitives/controls';
import { fuzzy } from '@/ui/primitives/fuzzy';

/** Standard picker row: icon, title with highlighted matches, optional note and right-side extra. */
export function SuggestRow(props: { icon?: string; title: string; ranges?: [number, number][]; category?: boolean; note?: JSX.Element; aside?: JSX.Element; muted?: boolean }) {
  const prefixEnd = () => props.category && props.title.indexOf(': ') > 0 ? props.title.indexOf(': ') + 2 : 0;
  const ranges = (from: number, to: number): [number, number][] => (props.ranges ?? [])
    .filter(([start, end]) => start < to && end > from)
    .map(([start, end]) => [Math.max(start, from) - from, Math.min(end, to) - from]);
  return (
    <div class="sg-row" classList={{ 'is-muted': props.muted }}>
      <span class="sg-row-icon">
        <Show when={props.icon}>
          <Icon name={props.icon!} size={16} />
        </Show>
      </span>
      <div class="sg-row-text">
        <span class="sg-row-title" classList={{ 'has-category': prefixEnd() > 0 }}>
          <Show when={prefixEnd()} fallback={<Highlighted text={props.title} ranges={props.ranges} />}>
            {(end) => <>
              <span class="sg-row-category">
                <Highlighted text={props.title.slice(0, end() - 2)} ranges={ranges(0, end() - 2)} />
                <span class="sg-row-category-sep"><Highlighted text={props.title.slice(end() - 2, end())} ranges={ranges(end() - 2, end())} /></span>
              </span>
              <span class="sg-row-name"><Highlighted text={props.title.slice(end())} ranges={ranges(end(), props.title.length)} /></span>
            </>}
          </Show>
        </span>
        <Show when={props.note}>
          <span class="sg-row-note">{props.note}</span>
        </Show>
      </div>
      <Show when={props.aside}>
        <span class="sg-row-aside">{props.aside}</span>
      </Show>
    </div>
  );
}

export function folderOption(path: string, query: string): JSX.Element {
  const label = path || '/';
  const m = query ? fuzzy(query, label) : null;
  return <SuggestRow icon="folder" title={label} ranges={m?.ranges} />;
}
