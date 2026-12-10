import { createSignal, Show } from 'solid-js';
import type { App } from '@/core/app';
import { basename, dirname } from '@/core/path';
import { downloadBlob, errorMessage } from '@/features/workflow/shared/vaultUtils';
import { Button, Icon, Select, SettingRow, Toggle } from '@/ui/primitives';
import { loadExportPrefs, saveExportPrefs, type PrintPrefs } from '../exportPrefs';
import { buildPrintHtml, paperInches, preparePrint } from '../printDocument';
import type { PrintPage } from '../protocolAreas';
import type { DiagramSession } from '../session';
import './print.css';

const papers = {
  a4: { width: 210 * 96 / 25.4, height: 297 * 96 / 25.4 },
  letter: { width: 816, height: 1056 },
};

/** Removes the previous job's sheets; set while a job's sheets are on the page. */
let cleanupPrint: (() => void) | null = null;

async function printInBrowser(pages: PrintPage[], opts: Parameters<typeof buildPrintHtml>[1]): Promise<void> {
  const { paper, area, margins, sheets } = preparePrint(pages, opts);
  // Some browsers never fire afterprint; the next job clears what the last one left.
  cleanupPrint?.();

  const root = document.createElement('div');
  root.className = 'dg-print-root';
  root.style.setProperty('--dg-print-width', `${paper.width}px`);
  root.style.setProperty('--dg-print-height', `${paper.height}px`);
  root.style.setProperty('--dg-print-margin', `${margins}px`);
  root.style.setProperty('--dg-print-area-width', `${area.width}px`);
  root.style.setProperty('--dg-print-area-height', `${area.height}px`);
  const style = document.createElement('style');
  style.textContent = `@media print { @page { size: ${paper.width}px ${paper.height}px; margin: 0 } }`;

  const images = sheets.map((sheet) => {
    const section = document.createElement('section');
    section.className = 'dg-print-sheet';
    const viewport = document.createElement('div');
    viewport.className = 'dg-print-area';
    const image = document.createElement('img');
    image.alt = sheet.name;
    image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(sheet.svg)}`;
    image.style.width = `${sheet.width}px`;
    image.style.height = `${sheet.height}px`;
    viewport.append(image);
    section.append(viewport);
    root.append(section);
    return image;
  });
  const media = window.matchMedia('print');
  const clean = () => {
    root.remove();
    style.remove();
    window.removeEventListener('afterprint', clean);
    media.removeEventListener('change', leftPrint);
    if (cleanupPrint === clean) cleanupPrint = null;
  };
  const leftPrint = () => { if (!media.matches) clean(); };
  cleanupPrint = clean;
  document.head.append(style);
  document.body.append(root);
  try {
    await Promise.all(images.map((image) => image.decode()));
    window.addEventListener('afterprint', clean, { once: true });
    media.addEventListener('change', leftPrint);
    window.print();
  } catch (error) {
    clean();
    throw error;
  }
}

export function openPrintDialog(app: App, session: DiagramSession): void {
  app.ui.modal({
    title: 'Print or save as PDF',
    class: 'dg-print-dialog',
    content: (close) => <PrintForm app={app} session={session} close={close} />,
  });
}

function PrintForm(props: { app: App; session: DiagramSession; close: () => void }) {
  const { app, session } = props;
  const [prefs, setPrefs] = createSignal(loadExportPrefs(app).print);
  const [percent, setPercent] = createSignal(String(Math.round(prefs().scale * 10_000) / 100));
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal('');
  const native = window.tesseraNative;
  const canSave = typeof native?.printDiagramPdf === 'function';
  const scope = () => prefs().scope === 'selection' && !session.selection().count ? 'page' : prefs().scope;
  const scaleValid = () => Number(percent()) >= 10 && Number(percent()) <= 1000;
  const set = <K extends keyof PrintPrefs>(key: K, value: PrintPrefs[K]) => {
    setPrefs((previous) => ({ ...previous, [key]: value }));
  };

  async function run(target: 'pdf' | 'print' | 'vault') {
    if (busy() || (!prefs().fit && !scaleValid())) return;
    const choice = { ...prefs(), scope: scope(), scale: scaleValid() ? Number(percent()) / 100 : prefs().scale };
    setBusy(true);
    setError('');
    try {
      const result = await session.engine.call('printPages', {
        scope: choice.scope,
        fit: choice.fit,
        scale: choice.scale,
        background: choice.background,
        theme: choice.theme,
      });
      const paper = choice.paper === 'setup' ? result?.paper : papers[choice.paper];
      const opts = { paper, landscape: choice.landscape, fit: choice.fit, margins: 24 };
      if (target !== 'print' && native?.printDiagramPdf) {
        const html = buildPrintHtml(result?.pages, opts);
        const pdf = await native.printDiagramPdf(html, { ...paperInches(paper, choice.landscape), background: choice.background });
        if (!(pdf instanceof Uint8Array) || new TextDecoder().decode(pdf.subarray(0, 5)) !== '%PDF-') {
          throw new Error('The print job returned an invalid PDF.');
        }
        const stem = basename(session.path).replace(/\.(drawio|dio)(\.(xml|svg|png))?$/i, '');
        if (target === 'vault') {
          const path = app.vault.availablePath(dirname(session.path), stem, 'pdf');
          await app.vault.create(path, pdf);
          app.ui.notice(`Exported to "${path}".`);
        } else {
          downloadBlob(`${stem}.pdf`, new Uint8Array(pdf), 'application/pdf');
        }
      } else {
        await printInBrowser(result?.pages, opts);
      }
      saveExportPrefs(app, { ...loadExportPrefs(app), print: choice });
      props.close();
    } catch (reason) {
      setError(errorMessage(reason));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div class="dialog-body">
      <fieldset class="dg-print-fields" disabled={busy()}>
        <SettingRow name="Pages">
          <span class="select-wrap">
            <select class="select" aria-label="Pages" value={scope()}
              onChange={(event) => set('scope', event.currentTarget.value as PrintPrefs['scope'])}>
              <option value="all" selected={scope() === 'all'}>All pages</option>
              <option value="page" selected={scope() === 'page'}>Current page</option>
              <option value="selection" selected={scope() === 'selection'} disabled={!session.selection().count}>Selection</option>
            </select>
            <Icon name="chevrons-up-down" size={14} class="select-chevron" />
          </span>
        </SettingRow>
        <SettingRow name="Fit">
          <Select<'fit' | 'actual'> aria-label="Fit" value={prefs().fit ? 'fit' : 'actual'}
            onChange={(value) => set('fit', value === 'fit')}
            options={[{ value: 'fit', label: 'Fit each page to one sheet' }, { value: 'actual', label: 'Actual size' }]} />
        </SettingRow>
        <Show when={!prefs().fit}>
          <SettingRow name="Scale (%)">
            <input class="text-input dg-print-percent" type="number" min={10} max={1000} step="any"
              aria-label="Scale percent" aria-invalid={!scaleValid()} value={percent()}
              onInput={(event) => setPercent(event.currentTarget.value)} />
          </SettingRow>
        </Show>
        <SettingRow name="Paper">
          <Select<PrintPrefs['paper']> aria-label="Paper" value={prefs().paper} onChange={(value) => set('paper', value)}
            options={[{ value: 'setup', label: 'From page setup' }, { value: 'a4', label: 'A4' }, { value: 'letter', label: 'US Letter' }]} />
        </SettingRow>
        <SettingRow name="Orientation">
          <Select<'portrait' | 'landscape'> aria-label="Orientation" value={prefs().landscape ? 'landscape' : 'portrait'}
            onChange={(value) => set('landscape', value === 'landscape')}
            options={[{ value: 'portrait', label: 'Portrait' }, { value: 'landscape', label: 'Landscape' }]} />
        </SettingRow>
        <SettingRow name="Background">
          <Toggle label="Background" value={prefs().background} onChange={(value) => set('background', value)} disabled={busy()} />
        </SettingRow>
        <SettingRow name="Theme">
          <Select<PrintPrefs['theme']> aria-label="Theme" value={prefs().theme} onChange={(value) => set('theme', value)}
            options={[{ value: 'light', label: 'Light' }, { value: 'dark', label: 'Dark' }]} />
        </SettingRow>
      </fieldset>
      <p class="dg-print-note">Links stay clickable only in PDFs saved by the desktop app.</p>
      <Show when={error()}><p class="dg-print-error" role="alert">{error()}</p></Show>
      <div class="dialog-actions dg-print-actions">
        <Show when={canSave}>
          <Button disabled={busy() || (!prefs().fit && !scaleValid())} onClick={() => void run('vault')}>Save to vault</Button>
        </Show>
        <Button disabled={busy() || (!prefs().fit && !scaleValid())} onClick={() => void run('print')}>Print…</Button>
        <Button variant="primary" disabled={busy() || (!prefs().fit && !scaleValid())} onClick={() => void run('pdf')}>Save as PDF…</Button>
      </div>
    </div>
  );
}
