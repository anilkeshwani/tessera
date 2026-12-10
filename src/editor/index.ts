import { createComponent, createEffect, createSignal } from 'solid-js';
import type { Feature } from '@/core/app';
import { DocRegistry } from './doc/registry';
import { setEditorContext, setOpenDocs } from './doc/openDocs';
import { MarkdownView } from './view/MarkdownView';
import { editorCommands } from './commands';
import { WordCount } from './status/WordCount';
import type { EditorFeatureContext, EditorStats } from './view/context';
import { stem } from '@/core/path';
import { FolderNoteHeader } from './view/FolderNoteHeader';
import { ModeSwitch } from './view/ModeSwitch';
import './editor-styles';
import { installTableViews } from './live/tableViews';
import { tableCommands } from './live/tableCommands';

export { renderMarkdown, markdownToHtml } from './render/render';
export { renderEmbed } from './render/embed';
export { installHoverPreview, showHoverPreview } from './render/hover';
export { registerCodeBlockProcessor, registerPostProcessor } from './render/registry';
export type { RenderOptions, RenderHandle, CodeBlockProcessor, PostProcessor, PostProcessorContext } from './render/types';
export type { EditorHandle, EditorPosition, MarkdownMode, MarkdownViewState } from './api';

/** Markdown editing and reading: the "markdown" view, editor commands and the word count. */
export const markdownFeature: Feature = {
  id: 'markdown',
  name: 'Markdown editor',
  description: 'Visual editing, live preview, source and reading modes for Markdown notes.',
  core: true,
  setup(app) {
    createEffect(() => {
      const titles = app.titles?.get();
      const path = titles && app.workspace.activeFile();
      document.title = `${titles && path ? titles.displayTitle(path) + ' - ' : ''}${app.vault.name} - Tessera`;
    });
    const [stats, setStats] = createSignal<EditorStats | null>(null);
    const fx: EditorFeatureContext = { app, docs: new DocRegistry(app), stats, setStats };
    const offs: (() => void)[] = [];
    let titleLoad: Promise<unknown> | undefined;
    let disposed = false;
    const loadTitles = () => {
      const source = app.settings.store.files.displayTitleSource;
      if (app.titles && source && source !== 'filename') titleLoad ??= import('@/core/displayTitles').then((m) => {
        if (!disposed) offs.push(m.installDisplayTitles(app, app.titles!.set));
      });
    };
    offs.push(app.settings.onChange(loadTitles), () => { disposed = true; });
    loadTitles();
    setOpenDocs(app, fx.docs);
    setEditorContext(app, fx);

    offs.push(
      app.workspace.registerHeaderItem({
        id: 'folder-note',
        component: (props) => createComponent(FolderNoteHeader, { app, leaf: props.leaf }),
      }),
      app.workspace.registerView({
        type: 'markdown',
        extensions: ['md', 'markdown'],
        icon: 'file-text',
        title: (s) => (s.file ? app.titles?.get()?.displayTitle(s.file) ?? stem(s.file) : 'Untitled'),
        component: (props) => createComponent(MarkdownView, { ...props, fx }),
      }),
    );
    offs.push(installTableViews(app));
    for (const cmd of [...editorCommands(app, fx), ...tableCommands(app)]) offs.push(app.commands.register(cmd));
    offs.push(app.workspace.registerHeaderItem({ id: 'editor:mode', order: 90, component: ({ leaf }) => createComponent(ModeSwitch, { app, leaf }) }));
    offs.push(app.workspace.registerStatusBarItem({ id: 'editor:mode', order: 45, component: () => createComponent(ModeSwitch, { app, get leaf() { return app.workspace.activeLeaf(); } }) }));
    offs.push(
      app.workspace.registerStatusBarItem({
        id: 'editor:word-count',
        order: 50,
        component: () => createComponent(WordCount, { fx }),
      }),
    );
    const onUnload = () => void fx.docs.flushAll();
    window.addEventListener('beforeunload', onUnload);
    offs.push(() => window.removeEventListener('beforeunload', onUnload));
    const onFlushRequest = (e: Event) => (e as CustomEvent<Promise<unknown>[]>).detail.push(fx.docs.flushAll());
    window.addEventListener('tessera:flush', onFlushRequest);
    offs.push(() => window.removeEventListener('tessera:flush', onFlushRequest));

    return () => {
      for (const off of offs.reverse()) off();
      fx.docs.dispose();
      setOpenDocs(app, null);
      setEditorContext(app, null);
    };
  },
};
