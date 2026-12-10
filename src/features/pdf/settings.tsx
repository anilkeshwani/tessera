import type { App } from '@/core/app';
import { SettingRow, Toggle } from '@/ui/primitives/controls';
import { MAX_FILE_BYTES, MAX_TEXT_CHARS, searchEnabled, setSearchEnabled } from './searchFeed';

export function PdfSettings(props: { app: App }) {
  return (
    <div class="settings-tab">
      <SettingRow
        name="Include PDFs in vault search"
        description={`Extracts the text of every PDF in the background and adds it to search results, one line per page. Files over ${MAX_FILE_BYTES / 1024 / 1024} MB are skipped and text stops at ${MAX_TEXT_CHARS.toLocaleString('en-US')} characters per file.`}
      >
        <Toggle value={searchEnabled(props.app)} label="Include PDFs in vault search" onChange={(v) => setSearchEnabled(props.app, v)} />
      </SettingRow>
    </div>
  );
}
