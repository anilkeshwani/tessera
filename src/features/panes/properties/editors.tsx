import { createSignal, For, Show } from 'solid-js';
import type { PropertyType } from '@/core/metadata/types';
import { Icon } from '@/ui/Icon';
import { coerceValue, isListType } from './typeLogic';
import type { App } from '@/core/app';
import { DateField } from '@/editor/properties/DateField';

interface EditorProps {
  app: App;
  value: unknown;
  type: PropertyType;
  onCommit: (value: unknown) => void;
  label: string;
}

function asText(v: unknown): string {
  if (v === null || v === undefined) return '';
  return Array.isArray(v) ? v.join(', ') : String(v);
}

function ChipsEditor(props: EditorProps) {
  const [draft, setDraft] = createSignal('');
  const items = () => coerceValue(props.value, props.type) as string[];
  const add = (raw: string) => {
    const parts = raw.split(',').map((s) => s.trim()).filter(Boolean);
    if (!parts.length) return;
    props.onCommit([...items(), ...parts.filter((p) => !items().includes(p))]);
    setDraft('');
  };
  return (
    <div class="pr-chips">
      <For each={items()}>
        {(item, i) => (
          <span class="pr-chip" classList={{ 'is-tag': props.type === 'tags' }}>
            <span class="pr-chip-text">{props.type === 'tags' ? `#${item}` : item}</span>
            <button type="button" class="pr-chip-x" aria-label={`Remove ${item}`} onClick={() => props.onCommit(items().filter((_, j) => j !== i()))}>
              <Icon name="x" size={12} />
            </button>
          </span>
        )}
      </For>
      <input
        class="pr-chip-input"
        type="text"
        value={draft()}
        placeholder={items().length ? '' : 'Add'}
        aria-label={props.label}
        spellcheck={false}
        onInput={(e) => {
          const v = e.currentTarget.value;
          if (v.includes(',')) add(v);
          else setDraft(v);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            add(draft());
          } else if (e.key === 'Backspace' && !draft() && items().length) props.onCommit(items().slice(0, -1));
        }}
        onBlur={() => add(draft())}
      />
    </div>
  );
}

/** Inline editor for one property value, chosen by type. Commits on blur, Enter or change. */
export function ValueEditor(props: EditorProps) {
  return (
    <Show
      when={!isListType(props.type)}
      fallback={<ChipsEditor {...props} />}
    >
      <Show when={props.type === 'checkbox'} fallback={<ScalarEditor {...props} />}>
        <label class="pr-check">
          <input
            type="checkbox"
            checked={props.value === true}
            aria-label={props.label}
            onChange={(e) => props.onCommit(e.currentTarget.checked)}
          />
          <span class="pr-check-box"><Icon name="check" size={12} strokeWidth={3} /></span>
        </label>
      </Show>
    </Show>
  );
}

function ScalarEditor(props: EditorProps) {
  const htmlType = () => (props.type === 'number' ? 'number' : props.type === 'date' ? 'date' : props.type === 'datetime' ? 'datetime-local' : 'text');
  const shown = () => {
    const v = coerceValue(props.value, props.type);
    if (props.type === 'datetime') return String(v ?? '').slice(0, 16);
    return asText(v);
  };
  return (
    <Show when={props.type === 'date' || props.type === 'datetime'} fallback={
    <input
      class="pr-input"
      type={htmlType()}
      value={shown()}
      aria-label={props.label}
      placeholder={props.type === 'text' ? 'Empty' : ''}
      spellcheck={false}
      onChange={(e) => props.onCommit(coerceValue(e.currentTarget.value, props.type))}
      onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
    />
    }>
      <DateField app={props.app} value={props.value} withTime={props.type === 'datetime'} label={props.label} onChange={props.onCommit} />
    </Show>
  );
}
