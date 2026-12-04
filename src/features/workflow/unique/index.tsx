import type { App, Feature } from '@/core/app';
import { joinPath, normalizePath } from '@/core/path';
import { SettingRow, TextInput } from '@/ui/primitives/controls';
import { formatDate } from '../shared/dates';
import { createNoteAt, reportError } from '../shared/vaultUtils';
import { applyTemplate } from '../templates/templateVars';
import { uniqueNoteName } from './uniqueName';

const cfg = (app: App) => app.settings.store.uniqueNote;

async function createUniqueNote(app: App): Promise<void> {
  try {
    const c = cfg(app);
    const folder = normalizePath(c.folder);
    const now = new Date();
    const name = uniqueNoteName(c.format, now, (n) => !!app.vault.findCaseInsensitive(joinPath(folder, `${n}.md`)));
    let content = '';
    const tpl = normalizePath(c.template.trim());
    if (tpl) {
      const path = app.vault.exists(tpl) ? tpl : `${tpl}.md`;
      if (app.vault.exists(path)) {
        const t = app.settings.store.templates;
        content = applyTemplate(await app.vault.read(path), { title: name, now, dateFormat: t.dateFormat, timeFormat: t.timeFormat });
      } else {
        app.ui.notice(`Template "${tpl}" was not found. The note is empty.`, { kind: 'error' });
      }
    }
    const entry = tpl
      ? await createNoteAt(app, joinPath(folder, `${name}.md`), content)
      : await app.files.createNote({ name, folder });
    await app.workspace.openFile(entry.path);
  } catch (err) {
    reportError(app, 'Could not create a unique note', err);
  }
}

function UniqueSettings(props: { app: App }) {
  const s = props.app.settings;
  const c = () => s.store.uniqueNote;
  return (
    <div class="settings-tab">
      <SettingRow name="Timestamp format" description={<>Moment-style tokens. Next note: <code class="wf-preview">{formatDate(new Date(), c().format, 'YYYYMMDDHHmm')}</code>. A name that exists gets "-2", "-3" and so on.</>}>
        <TextInput value={c().format} placeholder="YYYYMMDDHHmm" live onChange={(v) => s.set('uniqueNote', 'format', v)} />
      </SettingRow>
      <SettingRow name="Location" description="Folder for new unique notes. Empty uses the vault folder.">
        <TextInput value={c().folder} placeholder="Example: Zettel" onChange={(v) => s.set('uniqueNote', 'folder', v.replace(/^\/+|\/+$/g, ''))} />
      </SettingRow>
      <SettingRow name="Template file" description="Note whose text fills a new unique note.">
        <TextInput value={c().template} placeholder="Example: Templates/Zettel" onChange={(v) => s.set('uniqueNote', 'template', v.trim())} />
      </SettingRow>
    </div>
  );
}

export const uniqueNoteFeature: Feature = {
  id: 'unique-note',
  name: 'Unique note creator',
  description: 'Creates a note named with a timestamp, for Zettelkasten-style ids.',
  defaultOn: false,
  setup(app) {
    const offs = [
      app.commands.register({ id: 'unique-note:create', name: 'Unique note creator: Create new unique note', icon: 'file-plus', run: () => createUniqueNote(app) }),
      app.workspace.registerSettingsTab({ id: 'unique-note', title: 'Unique note creator', icon: 'file-plus', section: 'features', order: 30, component: () => <UniqueSettings app={app} /> }),
    ];
    return () => offs.forEach((o) => o());
  },
};
