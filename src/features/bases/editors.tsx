import { createSignal, For, onMount } from 'solid-js';
import type { App } from '@/core/app';
import { Icon } from '@/ui/primitives';
import type { BaseController } from './controller';
import type { Column, ResultRow } from './engine';

export type EditorType = 'text' | 'number' | 'checkbox' | 'date' | 'datetime' | 'list' | 'tags';

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const DATETIME = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/;

/** Editor for a property: the vault's type for the name, else the shape of the current value. */
export function editorTypeFor(known: string | undefined, name: string, raw: unknown): EditorType {
  switch (known) {
    case 'number': case 'checkbox': case 'date': case 'datetime': case 'tags': return known;
    case 'multitext': case 'aliases': return 'list';
    case 'text': return 'text';
  }
  if (name.toLowerCase() === 'tags') return 'tags';
  if (Array.isArray(raw)) return 'list';
  if (typeof raw === 'boolean') return 'checkbox';
  if (typeof raw === 'number') return 'number';
  if (typeof raw === 'string') {
    if (DATE.test(raw)) return 'date';
    if (DATETIME.test(raw)) return 'datetime';
  }
  return 'text';
}

export function isEditable(col: Column, row: ResultRow): boolean {
  return col.kind === 'note' && row.file.rec.ext === 'md';
}

/** Writes one frontmatter property. `undefined` removes it. */
export function writeProperty(app: App, path: string, name: string, value: unknown): Promise<void> {
  return app.files.processFrontmatter(path, (fm) => {
    if (value === undefined) delete fm[name];
    else fm[name] = value;
  });
}

export function rawValue(row: ResultRow, name: string): unknown {
  return row.file.frontmatter()[name];
}

interface EditorProps {
  app: App;
  ctl: BaseController;
  row: ResultRow;
  column: Column;
  onDone: () => void;
}

/** Inline typed editor for text, number, date, datetime, list and tags properties. Checkboxes toggle in place and need no editor. */
export function CellEditor(props: EditorProps) {
  const name = props.column.name;
  const raw = rawValue(props.row, name);
  const type = editorTypeFor(props.ctl.propertyType(name), name, raw);
  let finished = false;
  const done = () => {
    if (finished) return;
    finished = true;
    props.onDone();
  };
  const save = (value: unknown) => {
    if (finished) return;
    finished = true;
    writeProperty(props.app, props.row.path, name, value)
      .catch((e: Error) => props.app.ui.notice(`Could not save "${name}": ${e.message}`, { kind: 'error' }))
      .finally(props.onDone);
  };

  if (type === 'list' || type === 'tags') return <ListEditor initial={Array.isArray(raw) ? raw.map(String) : raw ? [String(raw)] : []} tags={type === 'tags'} onSave={(l) => save(l)} onCancel={done} />;

  let input!: HTMLInputElement;
  onMount(() => {
    input.focus();
    if (type === 'text' || type === 'number') input.select();
  });
  const htmlType = type === 'number' ? 'number' : type === 'date' ? 'date' : type === 'datetime' ? 'datetime-local' : 'text';
  const initial = raw === null || raw === undefined ? '' : type === 'datetime' ? String(raw).replace(' ', 'T').slice(0, 16) : String(raw);
  const commit = () => {
    const v = input.value;
    if (v === '') return save(undefined);
    if (type === 'number') {
      const n = Number(v);
      return Number.isFinite(n) ? save(n) : done();
    }
    save(v);
  };
  return (
    <input
      ref={input}
      class="bs-editor"
      type={htmlType}
      value={initial}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === 'Enter') commit();
        else if (e.key === 'Escape') done();
      }}
      onBlur={commit}
      onClick={(e) => e.stopPropagation()}
    />
  );
}

function ListEditor(props: { initial: string[]; tags: boolean; onSave: (v: string[]) => void; onCancel: () => void }) {
  const [items, setItems] = createSignal(props.initial);
  let input!: HTMLInputElement;
  onMount(() => input.focus());
  const clean = (s: string) => (props.tags ? s.replace(/^#/, '').trim() : s.trim());
  const add = () => {
    const parts = input.value.split(',').map(clean).filter(Boolean);
    if (parts.length) setItems((l) => [...l, ...parts.filter((p) => !l.includes(p))]);
    input.value = '';
  };
  const finish = () => {
    add();
    props.onSave(items());
  };
  return (
    <div class="bs-list-editor" onFocusOut={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) finish(); }}>
      <For each={items()}>
        {(item) => (
          <span class="bs-chip">
            {item}
            <button type="button" class="bs-chip-x" aria-label={`Remove ${item}`} onMouseDown={(e) => e.preventDefault()} onClick={() => setItems((l) => l.filter((x) => x !== item))}>
              <Icon name="x" size={12} />
            </button>
          </span>
        )}
      </For>
      <input
        ref={input}
        class="bs-editor bs-editor-inline"
        placeholder={props.tags ? 'Add tag' : 'Add value'}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === 'Enter' || e.key === ',') {
            e.preventDefault();
            if (input.value) add();
            else if (e.key === 'Enter') finish();
          } else if (e.key === 'Escape') props.onCancel();
          else if (e.key === 'Backspace' && !input.value) setItems((l) => l.slice(0, -1));
        }}
      />
    </div>
  );
}
