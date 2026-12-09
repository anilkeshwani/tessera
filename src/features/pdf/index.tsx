import type { App, Feature } from '@/core/app';
import { PdfView } from './PdfView';
import { activeTab, type PdfTab } from './registry';
import { PdfSearchFeed, searchEnabled, setSearchEnabled } from './searchFeed';
import { PdfSettings } from './settings';
import './pdf.css';

// Embeds and the demo vault load the reader through this module too, so every PDF import shares
// one lazy chunk and the startup bundle's preload map names it once.
export { renderPdfEmbed } from './embed';
export { demoPdfFiles } from './demo';

/** Palette commands that act on the focused PDF tab; they register when the reader first loads. */
function commands(app: App) {
  const on = (id: string, name: string, icon: string, run: (t: PdfTab) => void) =>
    app.commands.register({
      id: `pdf:${id}`,
      name: `PDF: ${name}`,
      icon,
      check(checking) {
        const tab = activeTab(app);
        if (!tab) return false;
        if (!checking) run(tab);
        return true;
      },
    });
  return [
    app.commands.register({ id: 'pdf:toggle-vault-search', name: 'PDF: include PDFs in vault search (on or off)', icon: 'search', run: () => setSearchEnabled(app, !searchEnabled(app)) }),
    on('find', 'find in document', 'search', (t) => t.openFind()),
    on('toggle-dark-pages', 'toggle dark pages', 'moon', (t) => t.ctl.toggleTone()),
    on('rotate-clockwise', 'rotate clockwise', 'rotate-cw', (t) => void t.ctl.reader.rotate(90)),
    on('rotate-counterclockwise', 'rotate counterclockwise', 'rotate-ccw', (t) => void t.ctl.reader.rotate(-90)),
    on('toggle-pages', 'toggle pages and contents', 'panel-left', (t) => t.toggleLeft()),
    on('toggle-annotations', 'toggle annotations', 'panel-right', (t) => t.toggleRight()),
    on('extract-highlights', 'extract highlights to note', 'file-plus', (t) => void t.ctl.extractToNote()),
    on('undo', 'undo annotation change', 'undo-2', (t) => t.ctl.store.undo()),
    on('redo', 'redo annotation change', 'redo-2', (t) => t.ctl.store.redo()),
    on('copy-page-link', 'copy link to current page', 'link', (t) => {
      const page = t.ctl.page();
      void navigator.clipboard.writeText(t.ctl.linkTo({ page }, `p. ${page}`)).then(() => app.ui.notice('Link to the page copied'));
    }),
  ];
}

export const pdfFeature: Feature = {
  id: 'pdf',
  name: 'PDF reader',
  description: 'Reads, searches and annotates PDF files.',
  core: true,
  setup(app) {
    const offs = [
      app.workspace.registerView({ type: 'pdf', icon: 'file-text', extensions: ['pdf'], component: (p) => <PdfView {...p} app={app} /> }),
      app.workspace.registerSettingsTab({ id: 'pdf', title: 'PDF reader', icon: 'file-text', section: 'features', order: 55, component: () => <PdfSettings app={app} /> }),
      ...commands(app),
    ];
    // Vault search over PDF text, while the setting is on.
    let feed: PdfSearchFeed | null = null;
    const sync = () => {
      const on = searchEnabled(app);
      if (on && !feed) feed = new PdfSearchFeed(app);
      else if (!on && feed) {
        feed.dispose(true);
        feed = null;
      }
    };
    sync();
    offs.push(app.settings.onChange(sync), () => feed?.dispose());
    return () => offs.forEach((o) => o());
  },
};
