import { createMemo, createSignal, For, Index, onCleanup, onMount, Show } from 'solid-js';
import type { App } from '@/core/app';
import type { PropertyType } from '@/core/metadata/types';
import { Icon } from '@/ui/Icon';
import { Button, IconButton } from '@/ui/primitives/controls';
import { EmptyState, useMetadataVersion } from '../shared/common';
import { stringify } from 'yaml';
import { Properties } from '@/editor/properties/Properties';
import { watchOverflow } from '@/editor/properties/overflowFade';
import { ValueEditor } from './editors';
import { coerceValue, emptyValue, PROPERTY_TYPES, resolveType, TYPE_ICONS, TYPE_LABELS } from './typeLogic';
import { typesStore } from './typesStore';

function isNested(v: unknown): boolean {
  return v !== null && typeof v === 'object' && (!Array.isArray(v) || v.some((x) => x !== null && typeof x === 'object'));
}

export function FilePropertiesPane(props: { app: App }) {
  const app = props.app;
  let root!: HTMLDivElement;
  onMount(() => onCleanup(watchOverflow(root)));
  const types = typesStore(app);
  const version = useMetadataVersion(app, 120);
  const [adding, setAdding] = createSignal(false);
  const [newName, setNewName] = createSignal('');
  const active = () => app.workspace.contextFile();
  const isNote = () => !!active() && /\.md$/i.test(active()!);

  const entries = createMemo(() => {
    version();
    const p = active();
    const fm = p ? app.metadata.getCache(p)?.frontmatter : undefined;
    return fm ? Object.entries(fm) : [];
  });
  const known = createMemo(() => (version(), app.metadata.propertyNames()));

  const typeOf = (name: string, value: unknown): PropertyType => resolveType(name, value, types.overrides(), known().get(name)?.type);

  async function write(fn: (fm: Record<string, unknown>) => void): Promise<void> {
    const p = active();
    if (!p) return;
    try {
      await app.files.processFrontmatter(p, fn);
    } catch (err) {
      console.error('could not update properties', err);
      app.ui.notice('Could not update the properties. Check the YAML in source mode.', { kind: 'error' });
    }
  }

  const setValue = (name: string, value: unknown) => write((fm) => void (fm[name] = value));
  const remove = (name: string) => write((fm) => void delete fm[name]);

  async function rename(from: string, to: string): Promise<void> {
    const next = to.trim();
    if (!next || next === from) return;
    if (entries().some(([k]) => k !== from && k.toLowerCase() === next.toLowerCase())) {
      app.ui.notice(`A property named "${next}" already exists`, { kind: 'error' });
      return;
    }
    await write((fm) => {
      fm[next] = fm[from];
      delete fm[from];
    });
  }

  function typeMenu(name: string, value: unknown, at: MouseEvent): void {
    const current = typeOf(name, value);
    const lower = name.toLowerCase();
    app.ui.menu(
      PROPERTY_TYPES.filter((t) => (t !== 'tags' || lower === 'tags') && (t !== 'aliases' || lower === 'aliases')).map((t) => ({
        label: TYPE_LABELS[t],
        icon: TYPE_ICONS[t],
        checked: t === current,
        onClick: () => {
          void types.setType(name, t).then(() => setValue(name, coerceValue(value, t)));
        },
      })),
      at,
    );
  }

  async function addProperty(): Promise<void> {
    const name = newName().trim();
    setAdding(false);
    setNewName('');
    if (!name) return;
    if (entries().some(([k]) => k.toLowerCase() === name.toLowerCase())) {
      app.ui.notice(`A property named "${name}" already exists`, { kind: 'error' });
      return;
    }
    const type = resolveType(name, '', types.overrides(), known().get(name)?.type);
    await write((fm) => void (fm[name] = emptyValue(type)));
  }

  /**
   * A nested value edits through the Properties widget's groups, scoped to this one key: the
   * widget sees `{ name: value }` and its changes are written back in the key's place.
   */
  function NestedValue(p: { name: string; value: unknown }) {
    const yaml = createMemo(() => stringify({ [p.name]: p.value }, { lineWidth: 0 }));
    const update = (mutator: (fm: Record<string, unknown>) => void) =>
      void write((fm) => {
        const sub: Record<string, unknown> = { [p.name]: fm[p.name] };
        mutator(sub);
        const [key] = Object.keys(sub);
        const entries = Object.entries(fm).flatMap(([k, v]): [string, unknown][] => (k !== p.name ? [[k, v]] : key === undefined ? [] : [[key, sub[key]]]));
        for (const k of Object.keys(fm)) delete fm[k];
        for (const [k, v] of entries) fm[k] = v;
      });
    return <Properties app={app} yaml={yaml} sourcePath={() => active() ?? ''} update={update} embedded />;
  }

  return (
    <div class="pr" ref={root}>
      <Show when={isNote()} fallback={<EmptyState icon="file-text" title={active() ? 'No properties here' : 'No note open'}>{active() ? 'Properties are available for Markdown notes.' : 'Open a note to edit its properties.'}</EmptyState>}>
        <div class="ps-toolbar">
          <span class="ps-toolbar-title">{entries().length} {entries().length === 1 ? 'property' : 'properties'}</span>
          <span class="ps-toolbar-fill" />
          <IconButton icon="plus" label="Add property" onClick={() => setAdding(true)} />
        </div>
        <div class="ps-scroll pr-list">
          <Index each={entries()}>
            {(entry) => {
              const name = () => entry()[0];
              const value = () => entry()[1];
              const type = () => typeOf(name(), value());
              return (
                <Show when={!isNested(value())} fallback={<div class="pr-nested-row"><NestedValue name={name()} value={value()} /></div>}>
                <div class="pr-row">
                  <button type="button" class="pr-type" aria-label={`Type of ${name()}: ${TYPE_LABELS[type()]}`} title={TYPE_LABELS[type()]} onClick={(e) => typeMenu(name(), value(), e)}>
                    <Icon name={TYPE_ICONS[type()]} size={15} />
                  </button>
                  <input
                    class="pr-name"
                    type="text"
                    value={name()}
                    aria-label="Property name"
                    spellcheck={false}
                    onChange={(e) => void rename(name(), e.currentTarget.value)}
                    onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
                  />
                  <div class="pr-value">
                    <ValueEditor app={app} value={value()} type={type()} label={name()} onCommit={(v) => void setValue(name(), v)} />
                  </div>
                  <button type="button" class="icon-btn pr-remove" aria-label={`Remove ${name()}`} onClick={() => void remove(name())}>
                    <Icon name="x" size={14} />
                  </button>
                </div>
                </Show>
              );
            }}
          </Index>
          <Show when={adding()}>
            <div class="pr-row pr-new">
              <span class="pr-type is-static"><Icon name="plus" size={15} /></span>
              <input
                class="pr-name"
                type="text"
                list="pr-suggestions"
                placeholder="Property name"
                aria-label="New property name"
                value={newName()}
                spellcheck={false}
                ref={(el) => queueMicrotask(() => el.focus())}
                onInput={(e) => setNewName(e.currentTarget.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') void addProperty();
                  else if (e.key === 'Escape') (setAdding(false), setNewName(''));
                }}
                onBlur={() => void addProperty()}
              />
              <datalist id="pr-suggestions">
                <For each={[...known().keys()].sort()}>{(n) => <option value={n} />}</For>
              </datalist>
            </div>
          </Show>
          <Show when={!entries().length && !adding()}>
            <EmptyState icon="file-properties" title="No properties">
              Properties store structured data at the top of a note, such as tags, dates and status.
              <div class="ps-empty-action"><Button variant="primary" icon="plus" onClick={() => setAdding(true)}>Add property</Button></div>
            </EmptyState>
          </Show>
          <Show when={entries().length > 0 && !adding()}>
            <button type="button" class="pr-add" onClick={() => setAdding(true)}>
              <Icon name="plus" size={14} /> Add property
            </button>
          </Show>
        </div>
      </Show>
    </div>
  );
}
