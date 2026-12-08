import type { App, Feature } from '@/core/app';
import { copyText } from '@/ui/shell/leafMenu';
import type { UriOrigin } from './actions';

// The parser and handlers load on first use to keep them out of the startup bundle.
const actions = () => import('./actions');
const handleUri = (app: App, url: string, origin?: UriOrigin) => void actions().then((m) => m.handleUri(app, url, origin));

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
    // Links from other apps wait in the main process until this listener asks for them, so it can load late.
    if (native?.onOpenUrl) void actions().then((m) => (disposed ? undefined : offs.push(m.listenForOsLinks(app, native))));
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
