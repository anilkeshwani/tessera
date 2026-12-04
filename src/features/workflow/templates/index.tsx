import type { App, Feature } from '@/core/app';
import { stem } from '@/core/path';
import { SuggestRow } from '@/features/core/suggestRows';
import { SettingHeading, SettingRow, TextInput } from '@/ui/primitives/controls';
import { fuzzy } from '@/ui/primitives/fuzzy';
import { formatDate } from '../shared/dates';
import { filesInFolder } from '../shared/pickers';
import { reportError } from '../shared/vaultUtils';
import { DefaultTemplateSettings } from './DefaultTemplateSettings';

const cfg = (app: App) => app.settings.store.templates;

/** Inserts template text at the cursor of the active editor and merges its properties into the note. */
export async function insertTemplate(app: App, templatePath: string): Promise<void> {
  const editor = app.workspace.activeEditor();
  if (!editor) {
    app.ui.notice('Open a note in an editing mode to insert a template.', { kind: 'error' });
    return;
  }
  try {
    const c = cfg(app);
    const [raw, { applyTemplate, mapStrings, propertiesEdit, splitTemplate }] = await Promise.all([app.vault.read(templatePath), import('./applyTemplate')]);
    const { properties, body } = splitTemplate(raw);
    const expand = (t: string) => applyTemplate(t, { title: stem(editor.path), now: new Date(), dateFormat: c.dateFormat, timeFormat: c.timeFormat });
    editor.replaceSelection(expand(body));
    if (properties) {
      const expanded = mapStrings(properties, expand) as Record<string, unknown>;
      const edit = propertiesEdit(editor.getValue(), expanded);
      if (edit) editor.replaceRange(edit.insert, editor.offsetToPos(edit.from), editor.offsetToPos(edit.to));
    }
    editor.focus();
  } catch (err) {
    reportError(app, 'Could not insert the template', err);
  }
}

function pickTemplate(app: App): void {
  const folder = cfg(app).folder.trim();
  if (!folder) {
    app.ui.notice('Choose a template folder in Settings > Templates first.', { kind: 'error' });
    app.ui.openSettings('templates');
    return;
  }
  const files = filesInFolder(app, folder);
  if (!files.length) {
    app.ui.notice(`No templates found in "${folder}".`, { kind: 'error' });
    return;
  }
  app.ui.suggest({
    placeholder: 'Choose a template',
    items: (q) => {
      const query = q.trim();
      if (!query) return files;
      return files
        .map((f) => ({ f, m: fuzzy(query, f.stem) }))
        .filter((x) => x.m)
        .sort((a, b) => b.m!.score - a.m!.score)
        .map((x) => x.f);
    },
    render: (f, q) => <SuggestRow icon="layout-template" title={f.stem} ranges={q ? fuzzy(q, f.stem)?.ranges : undefined} />,
    onChoose: (f) => void insertTemplate(app, f.path),
    instructions: [{ key: '↵', label: 'insert' }, { key: 'esc', label: 'cancel' }],
    emptyText: 'No matching templates',
  });
}

function insertNow(app: App, kind: 'date' | 'time'): void {
  const editor = app.workspace.activeEditor();
  if (!editor) {
    app.ui.notice('Open a note in an editing mode first.', { kind: 'error' });
    return;
  }
  const c = cfg(app);
  editor.replaceSelection(kind === 'date' ? formatDate(new Date(), c.dateFormat) : formatDate(new Date(), c.timeFormat, 'HH:mm'));
  editor.focus();
}

function TemplatesSettings(props: { app: App }) {
  const s = props.app.settings;
  const c = () => s.store.templates;
  return (
    <div class="settings-tab">
      <SettingRow name="Template folder location" description="Notes in this folder (and its subfolders) can be inserted as templates.">
        <TextInput value={c().folder} placeholder="Example: Templates" onChange={(v) => s.set('templates', 'folder', v.replace(/^\/+|\/+$/g, ''))} />
      </SettingRow>
      <SettingRow name="Date format" description={<>Used by {'{{date}}'} and "Insert current date". Now: <code class="wf-preview">{formatDate(new Date(), c().dateFormat)}</code></>}>
        <TextInput value={c().dateFormat} placeholder="YYYY-MM-DD" live onChange={(v) => s.set('templates', 'dateFormat', v)} />
      </SettingRow>
      <SettingRow name="Time format" description={<>Used by {'{{time}}'} and "Insert current time". Now: <code class="wf-preview">{formatDate(new Date(), c().timeFormat, 'HH:mm')}</code></>}>
        <TextInput value={c().timeFormat} placeholder="HH:mm" live onChange={(v) => s.set('templates', 'timeFormat', v)} />
      </SettingRow>
      <SettingHeading>Variables</SettingHeading>
      <p class="dt-description">{'{{title}}, {{date}}, {{time}}, {{date:FORMAT}} and {{time:FORMAT}}. Default templates also accept {{cursor}} to place the cursor in a new note.'}</p>
      <DefaultTemplateSettings app={props.app} />
    </div>
  );
}

export const templatesFeature: Feature = {
  id: 'templates',
  name: 'Templates',
  description: 'Inserts snippets of note text from a template folder, with date, time and title variables.',
  defaultOn: true,
  setup(app) {
    const offs = [
      app.commands.register({ id: 'templates:insert', name: 'Templates: Insert template', icon: 'layout-template', run: () => pickTemplate(app) }),
      app.commands.register({ id: 'templates:insert-date', name: 'Templates: Insert current date', icon: 'calendar', run: () => insertNow(app, 'date') }),
      app.commands.register({ id: 'templates:insert-time', name: 'Templates: Insert current time', icon: 'clock', run: () => insertNow(app, 'time') }),
      app.workspace.registerSettingsTab({ id: 'templates', title: 'Templates', icon: 'layout-template', section: 'features', order: 20, component: () => <TemplatesSettings app={app} /> }),
    ];
    return () => offs.forEach((o) => o());
  },
};
