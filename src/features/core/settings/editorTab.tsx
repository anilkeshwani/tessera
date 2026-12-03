import type { App } from '@/core/app';
import type { Settings } from '@/core/settings';
import { Select, SettingHeading, SettingRow, Slider, Toggle } from '@/ui/primitives/controls';

type EditorKey = keyof Settings['editor'];

export default function EditorTab(props: { app: App }) {
  const s = props.app.settings;
  const e = () => s.store.editor;
  const toggle = (key: EditorKey, name: string, desc?: string) => (
    <SettingRow name={name} description={desc}>
      <Toggle value={e()[key] as boolean} onChange={(v) => s.set('editor', key, v as never)} label={name} />
    </SettingRow>
  );
  return (
    <div class="settings-tab">
      <SettingHeading>General</SettingHeading>
      <SettingRow name="Default view for new tabs" description="How notes open: Live Preview shows formatting while you type.">
        <Select
          value={e().defaultMode}
          options={[{ value: 'live', label: 'Live Preview' }, { value: 'source', label: 'Source mode' }, { value: 'reading', label: 'Reading view' }]}
          onChange={(v) => s.set('editor', 'defaultMode', v)}
          aria-label="Default view"
        />
      </SettingRow>
      <SettingRow name="Properties in document" description="How the frontmatter block at the top of a note is shown.">
        <Select
          value={e().properties}
          options={[{ value: 'visible', label: 'Visible' }, { value: 'hidden', label: 'Hidden' }, { value: 'source', label: 'Source' }]}
          onChange={(v) => s.set('editor', 'properties', v)}
          aria-label="Properties in document"
        />
      </SettingRow>
      {toggle('spellcheck', 'Spellcheck')}
      {toggle('strictLineBreaks', 'Strict line breaks', 'Single line breaks are ignored in reading view, as in standard Markdown.')}
      <SettingHeading>Display</SettingHeading>
      {toggle('lineNumbers', 'Line numbers')}
      {toggle('showIndentGuides', 'Indentation guides')}
      {toggle('backlinksInDocument', 'Backlinks in document', 'Show the notes that link here at the bottom of each note.')}
      {toggle('foldHeadings', 'Fold headings')}
      {toggle('foldIndent', 'Fold indented lines')}
      <SettingHeading>Behavior</SettingHeading>
      {toggle('autoPairBrackets', 'Auto-pair brackets')}
      {toggle('autoPairMarkdown', 'Auto-pair Markdown syntax', 'Typing ** or _ around a selection wraps it.')}
      {toggle('smartLists', 'Smart lists', 'Continue and renumber lists on Enter.')}
      {toggle('indentWithTabs', 'Indent with tabs')}
      <SettingRow name="Tab size">
        <Slider value={e().tabSize} min={2} max={8} onChange={(v) => s.set('editor', 'tabSize', v)} aria-label="Tab size" />
      </SettingRow>
      {toggle('vimMode', 'Vim key bindings')}
    </div>
  );
}
