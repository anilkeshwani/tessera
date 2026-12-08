import type { App, Feature } from '@/core/app';
import { copyText } from '@/ui/shell/leafMenu';
import type { OpenUrlRequest } from '@/platform/tesseraNative';
import type { UriAction } from './actions';

// The parser and handlers load on first use to keep them out of the startup bundle.
const actions = () => import('./actions');
const handleUri = (...args: Parameters<typeof import('./actions').handleUri>) => void actions().then((m) => m.handleUri(...args));
const handleUriAction = (app: App, a: UriAction) => void actions().then((m) => m.handleUriAction(app, a));

export const uriFeature: Feature = {
  id: 'uri',
  name: 'URI handling',
  description: 'Handles tessera:// and obsidian:// links that open, create or search notes, and copies links to notes.',
  defaultOn: true,
  setup(app) {
    const offs: (() => void)[] = [];
    let disposed = false;

    // Notes send tessera:// and obsidian:// links here instead of to the OS (see editor/live).
    const onNoteUri = (e: Event) => {
      const url = (e as CustomEvent<{ url?: unknown }>).detail?.url;
      if (typeof url === 'string') handleUri(app, url, 'note');
    };
    window.addEventListener('tessera:open-uri', onNoteUri);
    offs.push(() => window.removeEventListener('tessera:open-uri', onNoteUri));

    const native = window.tesseraNative;
    if (native?.onOpenUrl) {
      const follow = (req: OpenUrlRequest) => {
        if (req.vault && req.vault !== app.vault.name) return;
        if (req.url) handleUri(app, req.url, 'os', { vault: req.vault || undefined, clipboard: req.clipboard });
        else if (req.file) handleUriAction(app, { action: 'open', vault: req.vault || undefined, file: req.file });
      };
      offs.push(native.onOpenUrl(follow));
      // A vault switch in the same window disposes this feature; links sent meanwhile wait for the next setup.
      offs.push(() => void native.stopUrls?.().catch(() => {}));
      // Links that arrived while the vault was loading wait in the main process until this call.
      void native.pendingUrls?.().then((reqs) => { if (!disposed) reqs.forEach(follow); }).catch((err) => console.warn('uri: could not read the waiting links', err));
    }
    if (app.platform.shell === 'capacitor') {
      void import('@capacitor/app')
        .then(async ({ App: CapApp }) => {
          const handle = await CapApp.addListener('appUrlOpen', (ev: { url: string }) => handleUri(app, ev.url));
          if (disposed) void handle.remove();
          else offs.push(() => void handle.remove());
        })
        .catch((err) => console.warn('uri: the Capacitor app plugin is unavailable', err));
    }

    offs.push(
      app.commands.register({
        id: 'uri:copy-link',
        name: 'URI: Copy link to this note',
        icon: 'link',
        check: (checking) => {
          const f = app.workspace.activeFile();
          if (!f) return false;
          if (!checking) void import('./parseUri').then((m) => copyText(app, m.buildOpenUri(app.vault.name, f), 'Link copied'));
          return true;
        },
      }),
    );
    return () => {
      disposed = true;
      offs.forEach((o) => o());
    };
  },
};
