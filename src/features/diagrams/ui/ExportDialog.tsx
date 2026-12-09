import { createSignal, For, Show } from 'solid-js';
import type { App } from '@/core/app';
import { basename, dirname } from '@/core/path';
import { downloadBlob } from '@/features/workflow/shared/vaultUtils';
import { Button, Select, SettingRow, Toggle } from '@/ui/primitives';
import { dataUrlToBytes } from '../fileFormats';
import { buildPdf, pngToJpeg } from '../pdf';
import type { ExportOptions } from '../protocol';
import type { DiagramSession } from '../session';
import { DgIcon } from './icons';

type Format = 'svg' | 'png' | 'pdf' | 'drawio';
type Scope = 'page' | 'selection' | 'all';

const FORMATS: { value: Format; label: string; hint: string }[] = [
  { value: 'svg', label: 'SVG', hint: 'Sharp at any size; text stays text' },
  { value: 'png', label: 'PNG', hint: 'An image for slides and chats' },
  { value: 'pdf', label: 'PDF', hint: 'One page per diagram page, as images with clickable links' },
  { value: 'drawio', label: 'Diagram', hint: 'A copy that opens in any draw.io editor' },
];

/**
 * Export: picks a format and its options, then saves the result next to the diagram in the
 * vault or downloads it. Rendering happens in the engine frame, so the export looks like the canvas.
 */
export function ExportDialog(props: { app: App; session: DiagramSession; onClose: () => void }) {
  const s = props.session;
  const [format, setFormat] = createSignal<Format>(props.app.settings.data('diagrams:export-format', 'svg'));
  const [scope, setScope] = createSignal<Scope>(s.selection().count ? 'selection' : 'page');
  const [scale, setScale] = createSignal('2');
  const [transparent, setTransparent] = createSignal(false);
  const [embed, setEmbed] = createSignal(true);
  const [dark, setDark] = createSignal(false);
  const [busy, setBusy] = createSignal(false);
  const stem = () => basename(s.path).replace(/\.(drawio|dio)(\.(xml|svg|png))?$/i, '');

  const opts = (page?: number): ExportOptions => ({
    format: format() === 'svg' ? 'svg' : 'png',
    selection: scope() === 'selection',
    page,
    scale: format() === 'svg' ? 1 : Number(scale()),
    border: 12,
    transparent: transparent() && format() !== 'pdf',
    embed: embed() && format() !== 'pdf',
    theme: dark() ? 'dark' : 'light',
  });

  async function render(): Promise<{ data: string | Uint8Array; ext: string; type: string }> {
    const pages = s.pages().list;
    switch (format()) {
      case 'svg':
        return { data: await s.engine.call('exportDiagram', opts()), ext: embed() ? 'drawio.svg' : 'svg', type: 'image/svg+xml' };
      case 'png':
        return { data: dataUrlToBytes(await s.engine.call('exportPng', opts())), ext: embed() ? 'drawio.png' : 'png', type: 'image/png' };
      case 'pdf': {
        const indexes = scope() === 'all' ? pages.map((_, i) => i) : [undefined];
        const images = [];
        for (const i of indexes) images.push({ ...(await pngToJpeg(await s.engine.call('exportPng', opts(i)))), links: await s.engine.call('exportLinks', opts(i)) });
        return { data: buildPdf(images), ext: 'pdf', type: 'application/pdf' };
      }
      default:
        return { data: await s.engine.call('getXml'), ext: 'drawio', type: 'application/xml' };
    }
  }

  async function run(target: 'vault' | 'download') {
    setBusy(true);
    props.app.settings.setData('diagrams:export-format', format());
    try {
      const out = await render();
      if (target === 'download') downloadBlob(`${stem()}.${out.ext}`, out.data as BlobPart, out.type);
      else {
        const dot = out.ext.lastIndexOf('.');
        const path = props.app.vault.availablePath(dirname(s.path), dot > 0 ? `${stem()}${'.' + out.ext.slice(0, dot)}` : stem(), out.ext.slice(dot + 1));
        await props.app.vault.create(path, out.data);
        props.app.ui.notice(`Exported to "${path}".`);
      }
      props.onClose();
    } catch (err) {
      props.app.ui.notice(`Export failed: ${(err as Error).message}`, { kind: 'error' });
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
            <Select<Scope>
              aria-label="Include"
              value={scope()}
              onChange={setScope}
              options={[
                { value: 'page', label: 'Current page' },
                ...(s.selection().count ? [{ value: 'selection' as Scope, label: 'Selection' }] : []),
                ...(format() === 'pdf' && s.pages().list.length > 1 ? [{ value: 'all' as Scope, label: 'All pages' }] : []),
              ]}
            />
          </SettingRow>
          <Show when={format() !== 'svg'}>
            <SettingRow name="Scale">
              <Select aria-label="Scale" value={scale()} onChange={setScale} options={['1', '2', '3', '4'].map((v) => ({ value: v, label: `${v}x` }))} />
            </SettingRow>
          </Show>
          <SettingRow name="Dark version" description="Uses the canvas colors adapted for a dark background.">
            <Toggle value={dark()} onChange={setDark} label="Dark version" />
          </SettingRow>
          <Show when={format() !== 'pdf'}>
            <SettingRow name="Transparent background">
              <Toggle value={transparent()} onChange={setTransparent} label="Transparent background" />
            </SettingRow>
            <SettingRow name="Keep editable" description="Stores the diagram inside the image, so it opens here or in draw.io again.">
              <Toggle value={embed()} onChange={setEmbed} label="Keep editable" />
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
