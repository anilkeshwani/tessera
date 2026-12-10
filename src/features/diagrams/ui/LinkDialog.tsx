import { createSignal, createUniqueId, For, Match, Show, Switch } from 'solid-js';
import { Button, Select } from '@/ui/primitives';
import { buildLinkAction, parseLinkAction, type ParsedLink, type VisibilityAction } from '../linkActions';
import type { CellDataApi } from '../protocolAreas';
import type { DiagramSession } from '../session';
import './data.css';

const LINK_KINDS = [
  { value: 'note', label: 'Note or file' },
  { value: 'web', label: 'Web or mail' },
  { value: 'page', label: 'Page' },
  { value: 'action', label: 'Action' },
] as const;
type LinkKind = typeof LINK_KINDS[number]['value'];

const OPERATIONS = [
  { value: 'toggle', label: 'Toggle' },
  { value: 'show', label: 'Show' },
  { value: 'hide', label: 'Hide' },
] satisfies { value: VisibilityAction; label: string }[];

function noteOrFile(value: string): string {
  if (value.startsWith('[[') || /[/:\\]|\.[\w-]+(?:#.*)?$/.test(value)) return value;
  return `[[${value}]]`;
}

function LinkForm(props: {
  session: DiagramSession;
  initial: ParsedLink;
  targets: ReturnType<CellDataApi['linkTargets']>;
  allTags: string[];
  close: () => void;
}) {
  const { initial, targets, session } = props;
  const action = initial.kind === 'action' && initial.actions.length === 1 ? initial.actions[0] : null;
  const selectors = action && action.type !== 'open' && action.type !== 'select' ? action.target : null;
  const selectedLayer = selectors?.cells?.length === 1 && !selectors.tags &&
    targets.layers.some((layer) => layer.id === selectors.cells?.[0]) ? selectors.cells[0] : '';
  const editableAction = selectors !== null && (!selectors.cells || !!selectedLayer);
  const web = initial.kind === 'url' && /^(?:https?:|mailto:)/i.test(initial.href);
  const [kind, setKind] = createSignal<LinkKind>(
    initial.kind === 'page' || initial.kind === 'action' ? initial.kind : web ? 'web' : 'note',
  );
  const [note, setNote] = createSignal(initial.kind === 'url' && !web ? initial.href : '');
  const [url, setUrl] = createSignal(initial.kind === 'url' && web ? initial.href : '');
  const [page, setPage] = createSignal(initial.kind === 'page' ? initial.pageId : targets.pages[0]?.id ?? '');
  const [operation, setOperation] = createSignal<VisibilityAction>(
    action?.type === 'toggle' || action?.type === 'show' || action?.type === 'hide' ? action.type : 'toggle',
  );
  const [targetKind, setTargetKind] = createSignal<'tags' | 'layer'>(
    selectedLayer ? 'layer' : 'tags',
  );
  const [layer, setLayer] = createSignal(selectedLayer || targets.layers[0]?.id || '');
  const [tags, setTags] = createSignal(editableAction ? selectors.tags ?? [] : []);
  const [replace, setReplace] = createSignal(false);
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal('');
  const listId = createUniqueId();
  const files = session.app.vault.markdownFiles().slice(0, 200);

  const optionsWithCurrent = (entries: { id: string; name: string }[], current: string) => {
    const options = entries.map(({ id, name }) => ({ value: id, label: name }));
    if (current && !entries.some((entry) => entry.id === current)) options.push({ value: current, label: current });
    return options;
  };
  const allTags = [...new Set([...props.allTags, ...tags()])].sort((a, b) => a.localeCompare(b));
  const readOnly = () => !replace() && (initial.kind === 'unknown' || (initial.kind === 'action' && !editableAction));

  const spec = (): string => {
    switch (kind()) {
      case 'note': {
        const value = note().trim();
        if (!value || /[\r\n]/.test(value)) throw new Error('Enter a note name or file path.');
        const href = noteOrFile(value);
        if (href.startsWith('[[') && !/^\[\[[^\[\]]+\]\]$/.test(href)) throw new Error('Enter a valid wikilink.');
        return buildLinkAction({ kind: 'url', href });
      }
      case 'web':
        if (!/^(?:https?:|mailto:)/i.test(url().trim())) throw new Error('Enter a web address or a mailto link.');
        return buildLinkAction({ kind: 'url', href: url() });
      case 'page': return buildLinkAction({ kind: 'page', pageId: page() });
      case 'action': {
        const byLayer = targetKind() === 'layer';
        if (byLayer && !layer()) throw new Error('Choose a layer.');
        if (!byLayer && !tags().length) throw new Error('Choose at least one tag.');
        return buildLinkAction({
          kind: 'action',
          actions: [{ type: operation(), target: byLayer ? { cells: [layer()] } : { tags: tags() } }],
          title: !replace() && initial.kind === 'action' ? initial.title : undefined,
        });
      }
    }
  };

  const save = async (remove = false) => {
    if (busy() || (!remove && readOnly())) return;
    setBusy(true);
    setError('');
    try {
      await session.engine.call('setLinks', remove ? null : spec());
      props.close();
    } catch (error) {
      setError((error as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <form class="dialog-body dg-data-body" onSubmit={(event) => { event.preventDefault(); void save(); }}>
      <Show when={!readOnly()} fallback={
        <Switch>
          <Match when={initial.kind === 'unknown' && initial}>
            {(unknown) => <label class="dg-data-field">Current link
              <textarea class="text-input" rows={3} value={unknown().raw} readOnly />
            </label>}
          </Match>
          <Match when={initial.kind === 'action' && initial}>
            {(current) => <div class="dg-data-field">
              <span>{current().title || 'Current action'}</span>
              <ol class="dg-data-action-list">
                <For each={current().actions}>
                  {(step) => <li>{step.type === 'open' ? `Open ${step.href}` :
                    `${step.type[0].toUpperCase()}${step.type.slice(1)} ${[
                      ...(step.target.tags ?? []).map((tag) => `tag ${tag}`),
                      ...(step.target.cells ?? []).map((id) => targets.layers.find((layer) => layer.id === id)?.name ?? `cell ${id}`),
                    ].join(', ')}`}</li>}
                </For>
              </ol>
            </div>}
          </Match>
        </Switch>
      }>
        <div class="dg-seg dg-data-segments" role="group" aria-label="Link kind">
          <For each={LINK_KINDS}>
            {(entry) => <button type="button" class="dg-seg-btn" classList={{ 'is-on': kind() === entry.value }}
              aria-pressed={kind() === entry.value} onClick={() => { setKind(entry.value); setError(''); }}>{entry.label}</button>}
          </For>
        </div>
        <Switch>
          <Match when={kind() === 'note'}>
            <label class="dg-data-field">
              Note name or file path
              <input class="text-input" list={listId} value={note()} onInput={(event) => setNote(event.currentTarget.value)} />
              <datalist id={listId}><For each={files}>{(file) => <option value={file.path} />}</For></datalist>
            </label>
          </Match>
          <Match when={kind() === 'web'}>
            <label class="dg-data-field">
              Web address or mailto link
              <input class="text-input" type="url" value={url()} onInput={(event) => setUrl(event.currentTarget.value)} />
            </label>
          </Match>
          <Match when={kind() === 'page'}>
            <div class="dg-data-field">Page
              <Select aria-label="Page" value={page()} onChange={setPage} options={optionsWithCurrent(targets.pages, page())} />
            </div>
          </Match>
          <Match when={kind() === 'action'}>
            <div class="dg-data-field">Action
              <Select aria-label="Action" value={operation()} onChange={setOperation} options={OPERATIONS} />
            </div>
            <div class="dg-data-field">Target by
              <Select aria-label="Target by" value={targetKind()} onChange={setTargetKind}
                options={[{ value: 'tags', label: 'Tags' }, { value: 'layer', label: 'Layer' }]} />
            </div>
            <Show when={targetKind() === 'tags'} fallback={
              <div class="dg-data-field">Layer
              <Select aria-label="Layer" value={layer()} onChange={setLayer}
                options={targets.layers.map(({ id, name }) => ({ value: id, label: name }))} />
              </div>
            }>
              <fieldset class="dg-data-targets">
                <legend>Tags</legend>
                <For each={allTags} fallback={<span class="dg-hint">No tags on this page.</span>}>
                  {(tag) => <label>
                    <input type="checkbox" checked={tags().includes(tag)} onChange={(event) => {
                      setTags(event.currentTarget.checked ? [...tags(), tag] : tags().filter((entry) => entry !== tag));
                    }} />
                    {tag}
                  </label>}
                </For>
              </fieldset>
            </Show>
          </Match>
        </Switch>
      </Show>
      <Show when={error()}><div class="dg-data-error" role="alert">{error()}</div></Show>
      <div class="dialog-actions">
        <Button onClick={props.close} disabled={busy()}>Cancel</Button>
        <Button disabled={busy()} onClick={() => void save(true)}>Remove link</Button>
        <Show when={readOnly()} fallback={<Button type="submit" variant="primary" disabled={busy()}>Save</Button>}>
          <Button variant="primary" disabled={busy()} onClick={() => { setReplace(true); setError(''); }}>Replace</Button>
        </Show>
      </div>
    </form>
  );
}

export async function openLinkDialog(session: DiagramSession): Promise<void> {
  const ui = session.app.ui;
  if (!session.selection().count) {
    ui.notice('Select a shape or connector to edit its link.');
    return;
  }
  const [current, targets, tags] = await Promise.all([
    session.engine.call('cellData'), session.engine.call('linkTargets'), session.engine.call('tags'),
  ]);
  ui.modal({
    title: 'Edit link',
    class: 'dg-data-dialog',
    content: (close) => <LinkForm session={session} initial={parseLinkAction(current?.link)}
      targets={targets} allTags={tags.all} close={close} />,
  });
}
