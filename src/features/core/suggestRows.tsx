import { Show, type JSX } from 'solid-js';
import { Icon } from '@/ui/Icon';
import { Highlighted } from '@/ui/primitives/controls';
import { fuzzy } from '@/ui/primitives/fuzzy';

/** Standard picker row: icon, title with highlighted matches, optional note and right-side extra. */
export function SuggestRow(props: { icon?: string; title: string; ranges?: [number, number][]; note?: JSX.Element; aside?: JSX.Element; muted?: boolean }) {
  return (
    <div class="sg-row" classList={{ 'is-muted': props.muted }}>
      <span class="sg-row-icon">
        <Show when={props.icon}>
          <Icon name={props.icon!} size={16} />
        </Show>
      </span>
      <div class="sg-row-text">
        <span class="sg-row-title">
          <Highlighted text={props.title} ranges={props.ranges} />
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
