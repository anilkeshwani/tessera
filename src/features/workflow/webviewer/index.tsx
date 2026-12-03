import { createMemo, createSignal, Show } from 'solid-js';
import type { App, Feature } from '@/core/app';
import type { ViewProps } from '@/ui/api';
import { IconButton } from '@/ui/primitives/controls';
import { Icon } from '@/ui/Icon';
import { pickNote } from '../shared/pickers';
import { reportError } from '../shared/vaultUtils';
import { isHttpUrl, parseHttpUrl } from './url';

/** Opens a validated http(s) URL in the system browser. */
function openExternally(app: App, href: string): void {
  const safe = parseHttpUrl(href);
  if (!safe) {
    app.ui.notice('Only http and https links can be opened.', { kind: 'error' });
    return;
  }
  if (window.tesseraNative) void window.tesseraNative.openExternal(safe).catch((err) => reportError(app, 'Could not open the browser', err));
  else window.open(safe, '_blank', 'noopener,noreferrer');
}

function hostOf(href: string): string {
  try {
    return new URL(href).hostname;
  } catch {
    return href;
  }
}

function saveLinkToNote(app: App, href: string): void {
  const safe = parseHttpUrl(href);
  if (!safe) return;
  pickNote(app, {
    placeholder: 'Save the page link to a note',
    allowCreate: true,
    onChoose: (c) =>
      void (async () => {
        try {
          const line = `- [${hostOf(safe)}](<${safe}>)`;
          const path = 'path' in c ? c.path : app.vault.availablePath(app.files.newNoteFolder(null), c.create, 'md');
          await app.files.append(path, line + '\n');
          app.ui.notice(`Saved the link to "${path.replace(/^.*\//, '').replace(/\.md$/i, '')}".`);
        } catch (err) {
          reportError(app, 'Could not save the link', err);
        }
      })(),
  });
}

function WebView(props: ViewProps & { app: App }) {
  const app = props.app;
  const initial = () => {
    const u = props.leaf.viewState().state?.url;
    return isHttpUrl(u) ? u : '';
  };
  const [history, setHistory] = createSignal<string[]>(initial() ? [initial()] : []);
  const [at, setAt] = createSignal(history().length - 1);
  const [draft, setDraft] = createSignal(initial());
  let frame: HTMLIFrameElement | undefined;
  const [loading, setLoading] = createSignal(false);
  const current = createMemo(() => history()[at()] ?? '');

  const go = (input: string) => {
    const href = parseHttpUrl(input);
    if (!href) {
      app.ui.notice('Enter an http or https address.', { kind: 'error' });
      return;
    }
    setHistory((h) => [...h.slice(0, at() + 1), href]);
    setAt((i) => i + 1);
    setDraft(href);
    setLoading(true);
    props.leaf.patchState({ url: href });
  };
  const move = (delta: number) => {
    const i = at() + delta;
    if (i < 0 || i >= history().length) return;
    setAt(i);
    setDraft(history()[i]);
    setLoading(true);
    props.leaf.patchState({ url: history()[i] });
  };

  return (
    <div class="wf-web">
      <form
        class="wf-web-bar"
        onSubmit={(e) => {
          e.preventDefault();
          go(draft());
        }}
      >
        <IconButton icon="arrow-left" label="Back" disabled={at() <= 0} onClick={() => move(-1)} />
        <IconButton icon="arrow-right" label="Forward" disabled={at() >= history().length - 1} onClick={() => move(1)} />
        <IconButton icon="refresh-cw" label="Reload" disabled={!current()} onClick={() => { setLoading(true); if (frame) frame.src = current(); }} />
        <input
          class="text-input wf-web-address"
          type="text"
          inputmode="url"
          autocapitalize="off"
          spellcheck={false}
          placeholder="Enter a web address"
          aria-label="Address"
          value={draft()}
          onInput={(e) => setDraft(e.currentTarget.value)}
          onFocus={(e) => e.currentTarget.select()}
        />
        <IconButton icon="external-link" label="Open in browser" disabled={!current()} onClick={() => openExternally(app, current())} />
        <IconButton icon="bookmark-plus" label="Save page link to a note" disabled={!current()} onClick={() => saveLinkToNote(app, current())} />
      </form>
      <div class="wf-web-body">
        <Show
          when={current()}
          fallback={
            <div class="wf-empty wf-web-empty">
              <Icon name="globe" size={28} />
              <p>Type an address above to open a page.</p>
            </div>
          }
        >
          {/* `current()` only ever holds a URL that parseHttpUrl returned, so its scheme is http or https. */}
          <iframe
            class="wf-web-frame"
            title={hostOf(current())}
            src={current()}
            ref={frame}
            sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-downloads"
            referrerpolicy="no-referrer"
            onLoad={() => setLoading(false)}
          />
          <Show when={loading()}>
            <div class="wf-web-loading" />
          </Show>
          <p class="wf-web-hint">Some sites refuse to appear inside another app. Use "Open in browser" for those.</p>
        </Show>
      </div>
    </div>
  );
}

function openWebViewer(app: App, input?: string): void {
  const href = input ? parseHttpUrl(input) : null;
  if (input && !href) {
    app.ui.notice('Only http and https addresses can be opened.', { kind: 'error' });
    return;
  }
  app.workspace.openView('webview', { target: 'tab', state: href ? { url: href } : undefined });
}

export const webViewerFeature: Feature = {
  id: 'web-viewer',
  name: 'Web viewer',
  description: 'Opens web pages in a tab, with an address bar and a way to save links to notes.',
  defaultOn: false,
  setup(app) {
    const offs = [
      app.workspace.registerView({
        type: 'webview',
        icon: 'globe',
        title: (s) => {
          const u = s.state?.url;
          return isHttpUrl(u) ? hostOf(u) : 'Web viewer';
        },
        component: (props) => <WebView {...props} app={app} />,
        menu: (leaf) => {
          const u = leaf.viewState().state?.url;
          return isHttpUrl(u) ? [{ label: 'Open in browser', icon: 'external-link', onClick: () => openExternally(app, u) }] : [];
        },
      }),
      app.commands.register({
        id: 'web-viewer:open',
        name: 'Web viewer: Open web page',
        icon: 'globe',
        run: async () => {
          const input = await app.ui.prompt({ title: 'Open web page', placeholder: 'https://example.com', confirmLabel: 'Open' });
          if (input === null) return;
          openWebViewer(app, input.trim() || undefined);
        },
      }),
    ];
    return () => offs.forEach((o) => o());
  },
};
