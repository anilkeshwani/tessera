import type { App } from '@/core/app';
import type { Settings } from '@/core/settings';
import { Select, SettingHeading, Slider, Toggle } from '@/ui/primitives/controls';
import { Pref } from './prefRows';
import DateFormats from './dateFormats';

type EditorKey = keyof Settings['editor'];

export default function EditorTab(props: { app: App }) {
  const app = props.app;
  const s = app.settings;
  const e = () => s.store.editor;
  const toggle = (key: EditorKey, name: string, desc?: string) => (
    <Pref app={app} group="editor" key={key} name={name} description={desc}>
      <Toggle value={(key === 'renderTables' || key === 'alignTableSource' || key === 'detectCodeLanguage' ? e()[key] !== false : e()[key]) as boolean} onChange={(v) => s.set('editor', key, v as never)} label={name} />
    </Pref>
  );
  return (
    <div class="settings-tab">
      <SettingHeading>Editing</SettingHeading>
      <Pref app={app} group="editor" key="defaultMode" name="Default editing mode" description="How notes open. Visual editing keeps formatting marks hidden.">
        <Select
          value={e().defaultMode}
          options={[{ value: 'live', label: 'Live preview' }, { value: 'source', label: 'Source mode' }, { value: 'reading', label: 'Reading view' }, { value: 'visual', label: 'Visual' }]}
          onChange={(v) => s.set('editor', 'defaultMode', v)}
          aria-label="Default editing mode"
        />
      </Pref>
      <Pref app={app} group="editor" key="properties" name="Properties in documents" description="How the frontmatter block at the top of a note is shown.">
        <Select
          value={e().properties}
          options={[{ value: 'visible', label: 'Visible (expanded)' }, { value: 'collapsed', label: 'Collapsed by default' }, { value: 'hidden', label: 'Hidden' }, { value: 'source', label: 'Source' }]}
          onChange={(v) => s.set('editor', 'properties', v)}
          aria-label="Properties in documents"
        />
      </Pref>
      <DateFormats app={app} />
      {toggle('spellcheck', 'Spellcheck', 'Underline misspelled words while you type.')}
      {toggle('strictLineBreaks', 'Strict line breaks', 'Single line breaks are ignored in reading view, as in standard Markdown.')}

      <SettingHeading>Display</SettingHeading>
      {toggle('lineNumbers', 'Line numbers')}
      {toggle('showIndentGuides', 'Indentation guides', 'Draw a vertical guide for each indent level.')}
      {toggle('backlinksInDocument', 'Backlinks in document', 'Show the notes that link here at the bottom of each note.')}
      {toggle('renderTables', 'Render tables in live preview')}
      {toggle('detectCodeLanguage', 'Detect language of untagged code blocks', 'Color code without a language tag when its syntax identifies the language.')}
      {toggle('alignTableSource', 'Align table source', 'Pad edited table columns in Markdown.')}
      {toggle('editEmbedsInPlace', 'Edit embedded notes in place', 'Click an embedded note, heading or block in live preview to edit it where it appears.')}
      {toggle('foldHeadings', 'Fold headings', 'Show fold arrows beside headings.')}
      {toggle('foldIndent', 'Fold indented lines', 'Show fold arrows beside lines with indented children.')}

      <SettingHeading>Typing</SettingHeading>
      {toggle('autoPairBrackets', 'Auto-pair brackets', 'Typing ( or [ also inserts the closing character.')}
      {toggle('autoPairMarkdown', 'Auto-pair Markdown syntax', 'Typing ** or _ around a selection wraps it.')}
      <Pref app={app} group="editor" key="italicMarker" name="Italic marker" description="What the italic command writes. Inside a word it always uses asterisks.">
        <Select
          value={e().italicMarker}
          options={[{ value: '_', label: 'Underscore (_text_)' }, { value: '*', label: 'Asterisk (*text*)' }]}
          onChange={(v) => s.set('editor', 'italicMarker', v)}
          aria-label="Italic marker"
        />
      </Pref>
      {toggle('smartLists', 'Smart lists', 'Continue and renumber lists on Enter.')}
      {toggle('indentWithTabs', 'Indent with tabs', 'Off indents with spaces.')}
      <Pref app={app} group="editor" key="tabSize" name="Tab size" description="Columns per indent level.">
        <Slider value={e().tabSize} min={2} max={8} onChange={(v) => s.set('editor', 'tabSize', v)} aria-label="Tab size" />
      </Pref>
    </div>
  );
}
