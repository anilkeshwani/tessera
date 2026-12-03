import { For } from 'solid-js';
import type { App } from '@/core/app';
import { Button, Select, SettingHeading, SettingRow, TextInput, Toggle } from '@/ui/primitives/controls';

export default function FilesTab(props: { app: App }) {
  const s = props.app.settings;
  const f = () => s.store.files;
  return (
    <div class="settings-tab">
      <SettingHeading>New notes</SettingHeading>
      <SettingRow name="Default location for new notes">
        <Select
          value={f().newFileLocation}
          options={[{ value: 'root', label: 'Vault folder' }, { value: 'current', label: 'Same folder as current file' }, { value: 'folder', label: 'In the folder specified below' }]}
          onChange={(v) => s.set('files', 'newFileLocation', v)}
          aria-label="Default location for new notes"
        />
      </SettingRow>
      <SettingRow name="Folder for new notes">
        <TextInput value={f().newFileFolder} placeholder="Example: Inbox" onChange={(v) => s.set('files', 'newFileFolder', v.replace(/^\/+|\/+$/g, ''))} />
      </SettingRow>
      <SettingHeading>Links</SettingHeading>
      <SettingRow name="New link format">
        <Select
          value={f().newLinkFormat}
          options={[{ value: 'shortest', label: 'Shortest path when possible' }, { value: 'relative', label: 'Relative path to file' }, { value: 'absolute', label: 'Absolute path in vault' }]}
          onChange={(v) => s.set('files', 'newLinkFormat', v)}
          aria-label="New link format"
        />
      </SettingRow>
      <SettingRow name="Use [[Wikilinks]]" description="Off: new links use Markdown syntax, [text](path.md).">
        <Toggle value={f().useWikilinks} onChange={(v) => s.set('files', 'useWikilinks', v)} label="Use wikilinks" />
      </SettingRow>
      <SettingRow name="Update links when files move" description="Rewrites links in other notes when you rename or move a file.">
        <Toggle value={f().alwaysUpdateLinks} onChange={(v) => s.set('files', 'alwaysUpdateLinks', v)} label="Update links" />
      </SettingRow>
      <SettingHeading>Attachments</SettingHeading>
      <SettingRow name="Default location for attachments">
        <Select
          value={f().attachmentLocation}
          options={[
            { value: 'root', label: 'Vault folder' }, { value: 'folder', label: 'In the folder specified below' },
            { value: 'current', label: 'Same folder as current file' }, { value: 'subfolder', label: 'In a subfolder of the current folder' },
          ]}
          onChange={(v) => s.set('files', 'attachmentLocation', v)}
          aria-label="Default location for attachments"
        />
      </SettingRow>
      <SettingRow name="Attachment folder">
        <TextInput value={f().attachmentFolder} placeholder="Example: attachments" onChange={(v) => s.set('files', 'attachmentFolder', v.replace(/^\/+|\/+$/g, ''))} />
      </SettingRow>
      <SettingHeading>Deleting</SettingHeading>
      <SettingRow name="Confirm before deleting">
        <Toggle value={f().confirmDelete} onChange={(v) => s.set('files', 'confirmDelete', v)} label="Confirm before deleting" />
      </SettingRow>
      <SettingRow name="Deleted files">
        <Select
          value={f().trash}
          options={[{ value: 'system', label: 'Move to system trash' }, { value: 'vault', label: 'Move to .trash in the vault' }, { value: 'permanent', label: 'Delete permanently' }]}
          onChange={(v) => s.set('files', 'trash', v)}
          aria-label="Deleted files"
        />
      </SettingRow>
      <SettingHeading>Display</SettingHeading>
      <SettingRow name="Show all file extensions" description="Markdown files always hide their extension.">
        <Toggle value={f().showAllExtensions} onChange={(v) => s.set('files', 'showAllExtensions', v)} label="Show all file extensions" />
      </SettingRow>
      <SettingRow name="Sticky folders in file explorer" description="Keeps the open folder and its parents pinned at the top of the explorer while you scroll inside them.">
        <Toggle value={f().stickyFolders} onChange={(v) => s.set('files', 'stickyFolders', v)} label="Sticky folders in file explorer" />
      </SettingRow>
      <SettingRow name="Excluded files" description="Paths that rank lowest in the quick switcher and are left out of search and graph." vertical>
        <div class="settings-list">
          <For each={f().excluded}>
            {(p, i) => (
              <div class="settings-list-row">
                <span>{p}</span>
                <Button variant="ghost" onClick={() => s.set('files', 'excluded', f().excluded.filter((_, j) => j !== i()))}>Remove</Button>
              </div>
            )}
          </For>
          <TextInput
            value=""
            placeholder="Add a folder path and press Enter"
            onChange={(v) => {
              const t = v.trim().replace(/^\/+|\/+$/g, '');
              if (t && !f().excluded.includes(t)) s.set('files', 'excluded', [...f().excluded, t]);
            }}
          />
        </div>
      </SettingRow>
    </div>
  );
}
