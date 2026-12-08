import { For } from 'solid-js';
import type { App } from '@/core/app';
import type { OpenIn } from '@/core/settings';
import { Button, Select, SettingHeading, TextInput, Toggle } from '@/ui/primitives/controls';
import ObsidianLinksRow from './obsidianLinksRow';
import { Pref } from './prefRows';

const OPEN_IN: { value: OpenIn; label: string }[] = [
  { value: 'current', label: 'Current tab' }, { value: 'tab', label: 'New tab' }, { value: 'tab-background', label: 'New tab in the background' },
];

export default function FilesTab(props: { app: App }) {
  const app = props.app;
  const s = app.settings;
  const f = () => s.store.files;
  const trim = (v: string) => v.replace(/^\/+|\/+$/g, '');
  return (
    <div class="settings-tab">
      <SettingHeading>Note titles</SettingHeading>
      <Pref app={app} group="files" key="displayTitleSource" fallback="filename" name="Show note titles from" description="Uses one title across the app. Missing or empty titles use the file name.">
        <Select value={f().displayTitleSource ?? 'filename'} options={[
          { value: 'filename', label: 'File name' }, { value: 'property', label: 'title property' },
          { value: 'heading', label: 'First heading (H1)' }, { value: 'property-heading', label: 'Property then heading' },
        ]} onChange={(v) => s.set('files', 'displayTitleSource', v)} aria-label="Show note titles from" />
      </Pref>
      <Pref app={app} group="files" key="displayTitleProperty" fallback="title" name="Title property name" description="The frontmatter property to read. Aliases are not used as titles.">
        <TextInput value={f().displayTitleProperty ?? 'title'} onChange={(v) => s.set('files', 'displayTitleProperty', v.trim() || 'title')} aria-label="Title property name" />
      </Pref>
      <Pref app={app} group="files" key="showTitlesForLinks" fallback={true} name="Show titles for links" description="Displays titles on wikilinks without an alias when note titles are enabled. The file text stays the same.">
        <Toggle value={f().showTitlesForLinks !== false} onChange={(v) => s.set('files', 'showTitlesForLinks', v)} label="Show titles for links" />
      </Pref>
      <Pref app={app} group="files" key="insertTitleAsLinkText" fallback={false} name="Insert title as link text" description="Link autocomplete saves the title as an explicit link alias.">
        <Toggle value={f().insertTitleAsLinkText ?? false} onChange={(v) => s.set('files', 'insertTitleAsLinkText', v)} label="Insert title as link text" />
      </Pref>
      <SettingHeading>New notes</SettingHeading>
      <Pref app={app} group="files" key="newFileLocation" name="Default location for new notes" description="Where Create new note puts the file.">
        <Select
          value={f().newFileLocation}
          options={[{ value: 'root', label: 'Vault folder' }, { value: 'current', label: 'Same folder as current file' }, { value: 'folder', label: 'In the folder specified below' }]}
          onChange={(v) => s.set('files', 'newFileLocation', v)}
          aria-label="Default location for new notes"
        />
      </Pref>
      <Pref app={app} group="files" key="newFileFolder" name="Folder for new notes" description="Used when the location above is a specified folder.">
        <TextInput value={f().newFileFolder} placeholder="Example: Inbox" onChange={(v) => s.set('files', 'newFileFolder', trim(v))} aria-label="Folder for new notes" />
      </Pref>

      <SettingHeading>Links</SettingHeading>
      <Pref app={app} group="files" key="useWikilinks" name="Use [[Wikilinks]]" description="Off: new links use Markdown syntax, [text](path.md).">
        <Toggle value={f().useWikilinks} onChange={(v) => s.set('files', 'useWikilinks', v)} label="Use wikilinks" />
      </Pref>
      <Pref app={app} group="files" key="newLinkFormat" name="New link format" description="How a link to another note is written.">
        <Select
          value={f().newLinkFormat}
          options={[{ value: 'shortest', label: 'Shortest path when possible' }, { value: 'relative', label: 'Relative path to file' }, { value: 'absolute', label: 'Absolute path in vault' }]}
          onChange={(v) => s.set('files', 'newLinkFormat', v)}
          aria-label="New link format"
        />
      </Pref>
      <Pref app={app} group="files" key="alwaysUpdateLinks" name="Update links when files move" description="Rewrites links in other notes when you rename or move a file.">
        <Toggle value={f().alwaysUpdateLinks} onChange={(v) => s.set('files', 'alwaysUpdateLinks', v)} label="Update links" />
      </Pref>

      <SettingHeading>Opening notes</SettingHeading>
      <Pref app={app} group="files" key="openLinksIn" fallback="current" name="Open links in" description="Where a click on a link in a note opens. Cmd+click (Ctrl+click on Windows) and middle click always open a new tab.">
        <Select value={f().openLinksIn ?? 'current'} options={OPEN_IN} onChange={(v) => s.set('files', 'openLinksIn', v)} aria-label="Open links in" />
      </Pref>
      <Pref app={app} group="files" key="openExplorerIn" fallback="current" name="Open files from the explorer in" description="Where a click on a file in the file explorer opens.">
        <Select value={f().openExplorerIn ?? 'current'} options={OPEN_IN} onChange={(v) => s.set('files', 'openExplorerIn', v)} aria-label="Open files from the explorer in" />
      </Pref>
      <Pref app={app} group="files" key="reuseOpenTab" name="Reuse a tab that already shows the note" description="Opening a note that is open in a tab switches to that tab. Opening in a new tab or split on purpose still makes a new tab.">
        <Toggle value={f().reuseOpenTab} onChange={(v) => s.set('files', 'reuseOpenTab', v)} label="Reuse a tab that already shows the note" />
      </Pref>

      <SettingHeading>File explorer</SettingHeading>
      <Pref app={app} group="files" key="folderNotes" fallback={true} name="Folder notes" description="Attach a Markdown note to each folder by its file name.">
        <Toggle value={f().folderNotes !== false} onChange={(v) => s.set('files', 'folderNotes', v)} label="Folder notes" />
      </Pref>
      <Pref app={app} group="files" key="folderNoteName" fallback="folder" name="Folder note name" description="Uses existing files with this name. Changing this setting does not rename files.">
        <Select value={f().folderNoteName ?? 'folder'} options={[{ value: 'folder', label: 'Folder name.md' }, { value: 'index', label: 'index.md' }]} onChange={(v) => s.set('files', 'folderNoteName', v)} aria-label="Folder note name" />
      </Pref>
      <Pref app={app} group="files" key="hideFolderNote" fallback={true} name="Hide the folder note in the file list" description="Open the note from the folder name. The file stays in the vault.">
        <Toggle value={f().hideFolderNote !== false} onChange={(v) => s.set('files', 'hideFolderNote', v)} label="Hide the folder note in the file list" />
      </Pref>
      <Pref app={app} group="files" key="showAllExtensions" name="Show all file extensions" description="Markdown files always hide their extension.">
        <Toggle value={f().showAllExtensions} onChange={(v) => s.set('files', 'showAllExtensions', v)} label="Show all file extensions" />
      </Pref>
      <Pref app={app} group="files" key="stickyFolders" name="Sticky folders" description="Keeps the open folder and its parents pinned at the top of the explorer while you scroll inside them.">
        <Toggle value={f().stickyFolders} onChange={(v) => s.set('files', 'stickyFolders', v)} label="Sticky folders in file explorer" />
      </Pref>
      <Pref app={app} group="files" key="manualOrderNewItems" fallback="bottom" name="New items in manual order" description="Where a new file or folder appears when the explorer sorts by manual order.">
        <Select
          value={f().manualOrderNewItems ?? 'bottom'}
          options={[{ value: 'bottom', label: 'At the bottom of the folder' }, { value: 'top', label: 'At the top of the folder' }]}
          onChange={(v) => s.set('files', 'manualOrderNewItems', v)}
          aria-label="New items in manual order"
        />
      </Pref>
      <Pref app={app} group="files" key="excluded" name="Excluded files" description="Paths that rank lowest in the quick switcher and are left out of search and graph." vertical>
        <div class="settings-list">
          <For each={f().excluded}>
            {(p, i) => (
              <div class="settings-list-row">
                <span>{p}</span>
                <Button variant="ghost" icon="x" aria-label={`Remove ${p}`} onClick={() => s.set('files', 'excluded', f().excluded.filter((_, j) => j !== i()))} />
              </div>
            )}
          </For>
          <TextInput
            value=""
            placeholder="Add a folder path and press Enter"
            aria-label="Add an excluded path"
            onChange={(v) => {
              const t = trim(v.trim());
              if (t && !f().excluded.includes(t)) s.set('files', 'excluded', [...f().excluded, t]);
            }}
          />
        </div>
      </Pref>

      <SettingHeading>Attachments</SettingHeading>
      <Pref app={app} group="files" key="attachmentLocation" name="Attachment location" description="Where pasted images, dropped files and audio recordings are saved.">
        <Select
          value={f().attachmentLocation}
          options={[
            { value: 'root', label: 'Vault root' }, { value: 'folder', label: 'A fixed folder' },
            { value: 'current', label: 'Same folder as the note' }, { value: 'subfolder', label: 'A subfolder beside the note' },
            { value: 'note', label: 'A per-note folder' },
          ]}
          onChange={(v) => s.set('files', 'attachmentLocation', v)}
          aria-label="Attachment location"
        />
      </Pref>
      <Pref app={app} group="files" key="attachmentFolder" name="Attachment folder" description="Use {{notename}} for the note name. Empty uses attachments for a subfolder or attachments/{{notename}} for a per-note folder.">
        <TextInput value={f().attachmentFolder} placeholder={f().attachmentLocation === 'note' ? 'attachments/{{notename}}' : 'attachments'} onChange={(v) => s.set('files', 'attachmentFolder', trim(v))} aria-label="Attachment folder" />
      </Pref>
      <Pref app={app} group="files" key="attachmentNamePattern" fallback="{{notename}} {{date:YYYYMMDD-HHmmss}}" name="Attachment name pattern" description="Pasted images use this name. Variables: {{notename}}, {{date:FORMAT}}, {{original}} (without extension) and {{n}}. Collisions add a counter.">
        <TextInput value={f().attachmentNamePattern ?? '{{notename}} {{date:YYYYMMDD-HHmmss}}'} onChange={(v) => s.set('files', 'attachmentNamePattern', v)} aria-label="Attachment name pattern" />
      </Pref>
      <Pref app={app} group="files" key="renameDroppedAttachments" fallback={false} name="Rename dropped files" description="Apply the attachment name pattern to files dropped into notes or canvases.">
        <Toggle value={f().renameDroppedAttachments ?? false} onChange={(v) => s.set('files', 'renameDroppedAttachments', v)} label="Rename dropped files" />
      </Pref>
      <Pref app={app} group="files" key="attachmentsFollowNote" fallback={false} name="Attachments follow their note" description="Move unshared attachments in a per-note folder when the note moves or is renamed. Moves with more than five files show a preview.">
        <Toggle value={f().attachmentsFollowNote ?? false} onChange={(v) => s.set('files', 'attachmentsFollowNote', v)} label="Attachments follow their note" />
      </Pref>
      <Pref app={app} group="files" key="attachmentIgnore" fallback={[]} name="Keep attachments" description="Paths or glob patterns excluded from unused attachments, one per line. * matches a name and ** matches across folders." vertical>
        <textarea class="text-input" aria-label="Keep attachments" value={(f().attachmentIgnore ?? []).join('\n')} onChange={(e) => s.set('files', 'attachmentIgnore', e.currentTarget.value.split('\n').map((v) => v.trim()).filter(Boolean))} />
      </Pref>

      <SettingHeading>Deleting</SettingHeading>
      <Pref app={app} group="files" key="confirmDelete" name="Confirm before deleting" description="Ask before a file or folder is deleted.">
        <Toggle value={f().confirmDelete} onChange={(v) => s.set('files', 'confirmDelete', v)} label="Confirm before deleting" />
      </Pref>
      <Pref app={app} group="files" key="trash" name="Deleted files" description="Where deleted files go.">
        <Select
          value={f().trash}
          options={[{ value: 'system', label: 'Move to system trash' }, { value: 'vault', label: 'Move to .trash in the vault' }, { value: 'permanent', label: 'Delete permanently' }]}
          onChange={(v) => s.set('files', 'trash', v)}
          aria-label="Deleted files"
        />
      </Pref>
      <ObsidianLinksRow app={app} />
    </div>
  );
}
