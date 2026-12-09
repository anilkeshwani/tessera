import { createSignal, For, Show } from 'solid-js';
import { Button, IconButton, SettingRow, TextInput, Toggle } from '@/ui/primitives';
import { isDiagramTag, isPropertyName, isXmlText } from '../linkActions';
import type { CellData } from '../protocolAreas';
import type { DiagramSession } from '../session';
import './data.css';

function propertyRow(name: string, value: string) {
  const [key, setKey] = createSignal(name);
  const [text, setText] = createSignal(value);
  return { key, setKey, text, setText };
}

function EditDataForm(props: { session: DiagramSession; data: CellData; close: () => void }) {
  const { data, session } = props;
  const ui = session.app.ui;
  const [rows, setRows] = createSignal(data.attributes.map(({ name, value }) => propertyRow(name, value)));
  const [newName, setNewName] = createSignal('');
  const [tags, setTags] = createSignal([...new Set(data.tags)]);
  const [tagText, setTagText] = createSignal('');
  const [tooltip, setTooltip] = createSignal(data.tooltip);
  const [placeholders, setPlaceholders] = createSignal(data.placeholders);
  const [busy, setBusy] = createSignal(false);

  const nameError = (name: string, own?: ReturnType<typeof propertyRow>) => {
    if (!isPropertyName(name)) return 'Enter a valid XML property name.';
    if (rows().some((row) => row !== own && row.key() === name) || data.kept.includes(name)) return 'This property name is already in use.';
    return '';
  };
  const addProperty = () => {
    const name = newName();
    if (nameError(name)) return;
    setRows([...rows(), propertyRow(name, '')]);
    setNewName('');
  };
  const addTag = () => {
    const tag = tagText().trim();
    if (!isDiagramTag(tag)) return;
    if (!tags().includes(tag)) setTags([...tags(), tag]);
    setTagText('');
  };
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(data.id);
      ui.notice('Copied ID');
    } catch (error) {
      ui.notice((error as Error).message, { kind: 'error' });
    }
  };
  const invalid = () => rows().some((row) => nameError(row.key(), row) || !isXmlText(row.text())) ||
    (!!newName() && !!nameError(newName())) || (!!tagText().trim() && !isDiagramTag(tagText().trim()));
  const save = async () => {
    if (busy() || invalid()) return;
    addProperty();
    addTag();
    setBusy(true);
    try {
      await session.engine.call('setCellData', {
        attributes: rows().map((row) => ({ name: row.key(), value: row.text() })),
        tags: tags(),
        tooltip: tooltip(),
        placeholders: placeholders(),
      });
      props.close();
    } catch (error) {
      ui.notice((error as Error).message, { kind: 'error' });
    } finally {
      setBusy(false);
    }
  };

  return (
    <form class="dialog-body dg-data-body" onSubmit={(event) => { event.preventDefault(); void save(); }}>
      <div class="dg-data-id">
        <span>{data.diagram ? 'Diagram root ID' : 'Cell ID'}</span>
        <code>{data.id}</code>
        <IconButton icon="copy" label="Copy ID" onClick={() => void copy()} />
      </div>
      <Show when={data.label}><div class="dg-data-label">{data.label}</div></Show>

      <table class="dg-data-table" aria-label="Properties">
        <Show when={rows().length}><thead><tr><th scope="col">Name</th><th scope="col">Value</th><td /></tr></thead></Show>
        <tbody>
          <For each={rows()}>
            {(row) => (
              <tr>
                <td>
                  <TextInput live value={row.key()} onChange={row.setKey} aria-label="Property name" />
                  <Show when={nameError(row.key(), row)}>{(error) => <div class="dg-data-error">{error()}</div>}</Show>
                </td>
                <td>
                  <textarea class="text-input" aria-label="Property value" maxLength={100_000} rows={1}
                    value={row.text()} onInput={(event) => row.setText(event.currentTarget.value)} />
                  <Show when={!isXmlText(row.text())}><div class="dg-data-error">Enter a valid property value.</div></Show>
                </td>
                <td><IconButton icon="trash-2" label={`Remove property ${row.key()}`}
                  onClick={() => setRows(rows().filter((entry) => entry !== row))} /></td>
              </tr>
            )}
          </For>
          <tr>
            <td>
              <TextInput live value={newName()} onChange={setNewName} aria-label="New property name"
                onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); addProperty(); } }} />
              <Show when={newName() && nameError(newName())}>{(error) => <div class="dg-data-error">{error()}</div>}</Show>
            </td>
            <td colspan="2"><Button onClick={addProperty} disabled={!!nameError(newName())}>Add property</Button></td>
          </tr>
        </tbody>
      </table>

      <Show when={data.kept.length}>
        <p class="dg-data-label dg-data-kept">Kept as they are: {data.kept.join(', ')}</p>
      </Show>

      <div class="dg-data-field" role="group" aria-label="Tags">
        <span>Tags</span>
        <div class="dg-data-chips">
          <For each={tags()}>
            {(tag) => <span class="dg-data-chip">{tag}<IconButton icon="x" label={`Remove tag ${tag}`}
              onClick={() => setTags(tags().filter((entry) => entry !== tag))} /></span>}
          </For>
        </div>
        <TextInput live value={tagText()} onChange={setTagText} placeholder="Add a tag" aria-label="Add a tag"
          onKeyDown={(event) => {
            if (event.isComposing || (event.key !== 'Enter' && event.key !== ',')) return;
            event.preventDefault();
            addTag();
          }} />
        <Show when={tagText().trim() && !isDiagramTag(tagText().trim())}>
          <div class="dg-data-error">Enter one tag without spaces.</div>
        </Show>
      </div>

      <label class="dg-data-field">
        Tooltip
        <textarea class="text-input" rows={3} maxLength={100_000} value={tooltip()}
          onInput={(event) => setTooltip(event.currentTarget.value)} />
      </label>
      <SettingRow class="dg-data-setting" name="Use placeholders in the label"
        description={<><code>%name%</code> in the label shows the value of the property named <code>name</code>.</>}>
        <Toggle value={placeholders()} onChange={setPlaceholders} label="Use placeholders in the label" />
      </SettingRow>
      <div class="dialog-actions">
        <Button onClick={props.close} disabled={busy()}>Cancel</Button>
        <Button type="submit" variant="primary" disabled={busy() || invalid()}>Save</Button>
      </div>
    </form>
  );
}

export async function openEditData(session: DiagramSession): Promise<void> {
  const ui = session.app.ui;
  const data = await session.engine.call('cellData');
  if (!data) {
    ui.notice('Select one shape to edit its data');
    return;
  }
  ui.modal({
    title: 'Edit data',
    class: 'dg-data-dialog',
    content: (close) => <EditDataForm session={session} data={data} close={close} />,
  });
}
