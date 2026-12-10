import { createSignal, For, Show } from 'solid-js';
import type { App } from '@/core/app';
import { basename, dirname } from '@/core/path';
import { downloadBlob, errorMessage } from '@/features/workflow/shared/vaultUtils';
import { Button, Select, SettingRow, Slider, Toggle } from '@/ui/primitives';
import { exportDefaults, loadExportPrefs, saveExportPrefs, type ExportFormat, type ExportFormatPrefs, type ExportScope } from '../exportPrefs';
import { dataUrlToBytes } from '../fileFormats';
import { checkedExportHtml, checkedSvgFile } from '../printDocument';
import type { ExportOptions } from '../protocol';
import type { DiagramSession } from '../session';
import { DgIcon } from './icons';

const FORMATS: { value: ExportFormat; label: string; hint: string }[] = [
  { value: 'svg', label: 'SVG', hint: 'Sharp at any size' },
  { value: 'png', label: 'PNG', hint: 'An image for slides and chats' },
  { value: 'jpeg', label: 'JPEG', hint: 'A compact image with a solid background' },
  { value: 'webp', label: 'WebP', hint: 'A compact image with optional transparency' },
  { value: 'html', label: 'HTML', hint: 'An offline web page with clickable links' },
  { value: 'pdf', label: 'PDF', hint: 'Page images with clickable links' },
  { value: 'drawio', label: 'Diagram', hint: 'A copy that opens in any draw.io editor' },
];

function imageBytes(data: unknown, format: 'png' | 'jpeg' | 'webp'): Uint8Array {
  if (typeof data !== 'string' || !new RegExp(`^data:image/${format};base64,[A-Za-z0-9+/]+={0,2}$`).test(data)) {
    throw new Error(`The export contains an invalid ${format.toUpperCase()} image.`);
  }
  return dataUrlToBytes(data);
}

function usableScope(session: DiagramSession, format: ExportFormat, scope: ExportScope): ExportScope {
  return scope === 'selection' && !session.selection().count ? (format === 'html' ? 'all' : 'page') : scope;
}

async function render(session: DiagramSession, format: ExportFormat, prefs: ExportFormatPrefs, scope: ExportScope) {
  const { engine } = session;
  const opts = (page?: number): ExportOptions => ({
    format: format === 'svg' ? 'svg' : 'png',
    selection: scope === 'selection',
    page,
    scale: format === 'svg' ? 1 : prefs.scale,
    border: 12,
    transparent: prefs.transparent && format !== 'pdf',
    embed: prefs.embed && (format === 'svg' || format === 'png'),
    theme: prefs.dark ? 'dark' : 'light',
  });

  switch (format) {
    case 'svg': {
      const data = await engine.call('exportDiagram', opts());
      if (typeof data !== 'string' || !/^(?:<\?xml[^>]*>\s*)?<svg[\s>]/.test(data)) throw new Error('The export contains an invalid SVG.');
      // The frame is untrusted: nothing in the file may run or load.
      checkedSvgFile(data);
      return { data, ext: prefs.embed ? 'drawio.svg' : 'svg', type: 'image/svg+xml' };
    }
    case 'png':
      return { data: imageBytes(await engine.call('exportPng', opts()), format), ext: prefs.embed ? 'drawio.png' : 'png', type: 'image/png' };
    case 'jpeg':
    case 'webp': {
      const data = await engine.call('exportImage', { ...opts(), format, quality: prefs.quality / 100 });
      return { data: imageBytes(data, format), ext: format, type: `image/${format}` };
    }
    case 'html': {
      const data = await engine.call('exportHtml', { selection: scope === 'selection', theme: prefs.dark ? 'dark' : 'light' });
      return { data: checkedExportHtml(data), ext: 'html', type: 'text/html' };
    }
    case 'pdf': {
      const { buildPdf, pngToJpeg } = await import('../pdf');
      const indexes = scope === 'all' ? session.pages().list.map((_, i) => i) : [undefined];
      const images = [];
      for (const i of indexes) {
        const image = await pngToJpeg(await engine.call('exportPng', opts(i)));
        const links = await engine.call('exportLinks', opts(i));
        images.push({ ...image, links });
      }
      return { data: buildPdf(images), ext: 'pdf', type: 'application/pdf' };
    }
    case 'drawio': {
      const data = await engine.call('getXml');
      if (typeof data !== 'string') throw new Error('The export contains invalid diagram data.');
      return { data, ext: 'drawio', type: 'application/xml' };
    }
  }
}

async function runExport(app: App, session: DiagramSession, format: ExportFormat, prefs: ExportFormatPrefs, target: 'vault' | 'download'): Promise<void> {
  if (format !== 'drawio' && prefs.scope === 'selection' && !session.selection().count) {
    throw new Error('Select the shapes you want to export.');
  }
  const { data, ext, type } = await render(session, format, prefs, prefs.scope);
  const stem = basename(session.path).replace(/\.(drawio|dio)(\.(xml|svg|png))?$/i, '');
  if (target === 'download') {
    downloadBlob(`${stem}.${ext}`, typeof data === 'string' ? data : new Uint8Array(data), type);
    return;
  }
  const dot = ext.lastIndexOf('.');
  const path = app.vault.availablePath(dirname(session.path), dot > 0 ? `${stem}.${ext.slice(0, dot)}` : stem, ext.slice(dot + 1));
  await app.vault.create(path, data);
  app.ui.notice(`Exported to "${path}".`);
}

export async function exportAgain(app: App, session: DiagramSession): Promise<void> {
  const prefs = loadExportPrefs(app);
  if (!prefs.format) {
    app.commands.execute('diagrams:export');
    return;
  }
  await runExport(app, session, prefs.format, prefs.formats[prefs.format] ?? exportDefaults(prefs.format), 'download');
}

export function ExportDialog(props: { app: App; session: DiagramSession; onClose: () => void }) {
  const s = props.session;
  const initial = loadExportPrefs(props.app);
  const legacyFormat = props.app.settings.data<unknown>('diagrams:export-format', null);
  const [format, setFormat] = createSignal<ExportFormat>(
    initial.format ?? FORMATS.find((item) => item.value === legacyFormat)?.value ?? 'svg',
  );
  const [drafts, setDrafts] = createSignal(initial.formats);
  const [busy, setBusy] = createSignal(false);
  const draft = () => drafts()[format()] ?? exportDefaults(format(), !!s.selection().count);
  const scope = () => usableScope(s, format(), draft().scope);
  const raster = () => ['png', 'jpeg', 'webp', 'pdf'].includes(format());
  const lossy = () => format() === 'jpeg' || format() === 'webp';
  const editable = () => format() === 'svg' || format() === 'png';
  const set = <K extends keyof ExportFormatPrefs>(key: K, value: ExportFormatPrefs[K]) => {
    setDrafts({ ...drafts(), [format()]: { ...draft(), [key]: value } });
  };

  async function run(target: 'vault' | 'download') {
    if (busy()) return;
    const choice = format();
    const prefs = { ...draft(), scope: scope() };
    setBusy(true);
    try {
      await runExport(props.app, s, choice, prefs, target);
      const stored = loadExportPrefs(props.app);
      saveExportPrefs(props.app, { ...stored, format: choice, formats: { ...stored.formats, [choice]: prefs } });
      props.onClose();
    } catch (error) {
      props.app.ui.notice(`Export failed. ${errorMessage(error)}`, { kind: 'error' });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div class="dg-modal-backdrop" onClick={(e) => e.target === e.currentTarget && props.onClose()} onKeyDown={(e) => e.key === 'Escape' && props.onClose()}>
      <div class="dg-modal" role="dialog" aria-modal="true" aria-labelledby="dg-export-title">
        <div class="dg-panel-head">
          <span class="dg-panel-title" id="dg-export-title">Export</span>
          <button type="button" class="dg-icon-btn" aria-label="Close" onClick={() => props.onClose()}>
            <DgIcon name="close" size={16} />
          </button>
        </div>
        <div class="dg-formats" role="radiogroup" aria-label="Format">
          <For each={FORMATS}>
            {(f) => (
              <button type="button" role="radio" class="dg-format" aria-checked={format() === f.value} onClick={() => setFormat(f.value)}>
                <strong>{f.label}</strong>
                <span>{f.hint}</span>
              </button>
            )}
          </For>
        </div>
        <Show when={format() !== 'drawio'}>
          <SettingRow name="Include">
            <Select<ExportScope>
              aria-label="Include"
              value={scope()}
              onChange={(value) => set('scope', value)}
              options={[
                ...(format() !== 'html' ? [{ value: 'page' as const, label: 'Current page' }] : []),
                ...(s.selection().count ? [{ value: 'selection' as const, label: 'Selection' }] : []),
                ...(format() === 'html' || format() === 'pdf' ? [{ value: 'all' as const, label: 'All pages' }] : []),
              ]}
            />
          </SettingRow>
          <Show when={raster()}>
            <SettingRow name="Scale">
              <Select aria-label="Scale" value={String(draft().scale)} onChange={(value) => set('scale', Number(value))}
                options={['1', '2', '3', '4'].map((value) => ({ value, label: `${value}x` }))} />
            </SettingRow>
          </Show>
          <Show when={lossy()}>
            <SettingRow name="Quality">
              <Slider aria-label="Quality" min={50} max={100} value={draft().quality} onChange={(value) => set('quality', value)} format={(value) => `${value}%`} />
            </SettingRow>
          </Show>
          <SettingRow name="Dark version" description="Uses the canvas colors adapted for a dark background.">
            <Toggle value={draft().dark} onChange={(value) => set('dark', value)} label="Dark version" />
          </SettingRow>
          <Show when={editable() || format() === 'webp'}>
            <SettingRow name="Transparent background">
              <Toggle value={draft().transparent} onChange={(value) => set('transparent', value)} label="Transparent background" />
            </SettingRow>
          </Show>
          <Show when={editable()}>
            <SettingRow name="Keep editable" description="Stores the diagram inside the image so it opens here or in draw.io again.">
              <Toggle value={draft().embed} onChange={(value) => set('embed', value)} label="Keep editable" />
            </SettingRow>
          </Show>
        </Show>
        <div class="dg-modal-actions">
          <Button variant="ghost" disabled={busy()} onClick={() => void run('download')} icon="download">
            Download
          </Button>
          <Button variant="primary" disabled={busy()} onClick={() => void run('vault')}>
            Save to vault
          </Button>
        </div>
      </div>
    </div>
  );
}
