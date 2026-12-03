import { createSignal, onCleanup, onMount } from 'solid-js';
import type { App, Feature } from '@/core/app';
import type { ViewProps } from '@/ui/api';

/**
 * Plain-text Markdown view used until the real editor module (src/editor) registers the
 * "markdown" view. Loads the file, saves edits after a pause and restores scroll position.
 */
function PlainMarkdownView(props: ViewProps & { app: App }) {
  const app = props.app;
  const path = () => props.leaf.viewState().file ?? '';
  const [loaded, setLoaded] = createSignal(false);
  let ta!: HTMLTextAreaElement;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let dirty = false;
  let lastSaved = '';

  const save = async () => {
    clearTimeout(timer);
    if (!dirty) return;
    dirty = false;
    lastSaved = ta.value;
    try {
      await app.vault.modify(path(), ta.value);
    } catch (err) {
      app.ui.notice(`Could not save: ${(err as Error).message}`, { kind: 'error' });
    }
  };

  onMount(async () => {
    try {
      lastSaved = await app.vault.read(path());
    } catch (err) {
      lastSaved = '';
      app.ui.notice(`Could not open ${path()}: ${(err as Error).message}`, { kind: 'error' });
    }
    ta.value = lastSaved;
    setLoaded(true);
    const scroll = Number(props.leaf.viewState().state?.scroll ?? 0);
    if (scroll) ta.scrollTop = scroll;
    if (props.leaf.active() && !app.workspace.isMobile()) ta.focus({ preventScroll: true });
  });

  const off = app.vault.on('modify', async (entry) => {
    if (entry.path !== path() || dirty) return;
    const text = await app.vault.read(entry.path);
    if (text !== lastSaved && text !== ta.value) {
      lastSaved = text;
      ta.value = text;
    }
  });

  onCleanup(() => {
    off();
    void save();
  });

  return (
    <div class="md-plain">
      <textarea
        ref={ta}
        class="md-plain-text"
        classList={{ 'is-loading': !loaded() }}
        spellcheck={app.settings.store.editor.spellcheck}
        aria-label="Note text"
        onInput={() => {
          dirty = true;
          clearTimeout(timer);
          timer = setTimeout(() => void save(), 600);
        }}
        onBlur={() => void save()}
        onScroll={() => props.leaf.patchState({ scroll: ta.scrollTop })}
      />
    </div>
  );
}

export const fallbackMarkdownFeature: Feature = {
  id: 'fallback-markdown',
  name: 'Plain text editor',
  description: 'Edits notes as plain text until the Markdown editor is available.',
  core: true,
  setup(app) {
    return app.workspace.registerView({
      type: 'markdown',
      extensions: ['md', 'markdown'],
      icon: 'file-text',
      component: (props) => <PlainMarkdownView {...props} app={app} />,
    });
  },
};
