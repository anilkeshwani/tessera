import { For, onCleanup, onMount, type JSX } from 'solid-js';
import type { EditorView } from '@codemirror/view';
import { redo, undo } from '@codemirror/commands';
import { indentLess, indentMore } from '@codemirror/commands';
import { Icon } from '@/ui/Icon';
import type { App } from '@/core/app';
import type { MenuItem } from '@/ui/api';
import { cycleHeading, insertMarkdownLink, insertText, insertWikilink, toggleList, toggleWrap } from '../cm/formatting';
import { indentListItems, outdentListItems } from '../cm/lists';
import { saveFilesAsEmbeds } from '../cm/paste';

interface ToolbarButton {
  id: string;
  icon: string;
  label: string;
  run: (view: EditorView, ev: MouseEvent) => void;
}

const sc = (cmd: (t: { state: EditorView['state']; dispatch: EditorView['dispatch'] }) => boolean) => (v: EditorView) => void cmd({ state: v.state, dispatch: v.dispatch });

function pickFiles(view: EditorView): void {
  const input = document.createElement('input');
  input.type = 'file';
  input.multiple = true;
  input.addEventListener('change', () => {
    const files = [...(input.files ?? [])];
    if (!files.length) return;
    void saveFilesAsEmbeds(view, files).then((text) => text && view.dispatch(view.state.replaceSelection(text), { userEvent: 'input.paste' }));
  });
  input.click();
}

/**
 * Formatting toolbar above the on-screen keyboard. Buttons keep focus in the editor (mousedown is
 * prevented) so the keyboard stays open between taps.
 */
export function MobileToolbar(props: { view: EditorView; app: App; floating: boolean }): JSX.Element {
  let el!: HTMLDivElement;
  const buttons: ToolbarButton[] = [
    { id: 'undo', icon: 'undo-2', label: 'Undo', run: (v) => undo(v) },
    { id: 'redo', icon: 'redo-2', label: 'Redo', run: (v) => redo(v) },
    { id: 'link', icon: 'link', label: 'Markdown link', run: sc(insertMarkdownLink) },
    { id: 'wikilink', icon: 'brackets', label: 'Internal link', run: sc(insertWikilink) },
    { id: 'tag', icon: 'hash', label: 'Tag', run: sc(insertText('#')) },
    { id: 'heading', icon: 'heading', label: 'Heading', run: sc(cycleHeading) },
    { id: 'bold', icon: 'bold', label: 'Bold', run: sc(toggleWrap('**')) },
    { id: 'italic', icon: 'italic', label: 'Italic', run: (v) => sc(toggleWrap(props.app.settings.store.editor.italicMarker))(v) },
    { id: 'list', icon: 'list', label: 'Bullet list', run: sc(toggleList('bullet')) },
    { id: 'checklist', icon: 'list-checks', label: 'Checklist', run: sc(toggleList('task')) },
    { id: 'indent', icon: 'indent', label: 'Indent', run: (v) => void (indentListItems(v) || indentMore(v)) },
    { id: 'outdent', icon: 'outdent', label: 'Outdent', run: (v) => void (outdentListItems(v) || indentLess(v)) },
    { id: 'attach', icon: 'paperclip', label: 'Attach file', run: (v) => pickFiles(v) },
    { id: 'hide', icon: 'keyboard-off', label: 'Hide keyboard', run: (v) => v.contentDOM.blur() },
    {
      id: 'more',
      icon: 'ellipsis',
      label: 'More',
      run: (v, ev) => {
        const items: MenuItem[] = [
          { label: 'Command palette', icon: 'terminal', onClick: () => props.app.commands.execute('command-palette:open') },
          { label: 'Strikethrough', icon: 'strikethrough', onClick: () => sc(toggleWrap('~~'))(v) },
          { label: 'Highlight', icon: 'highlighter', onClick: () => sc(toggleWrap('=='))(v) },
          { label: 'Inline code', icon: 'code', onClick: () => sc(toggleWrap('`'))(v) },
          { label: 'Numbered list', icon: 'list-ordered', onClick: () => sc(toggleList('ordered'))(v) },
          { label: 'Insert table', icon: 'table', onClick: () => props.app.commands.execute('editor:insert-table') },
          { label: 'Insert callout', icon: 'message-square-quote', onClick: () => props.app.commands.execute('editor:insert-callout') },
          { label: 'Add property', icon: 'list-plus', onClick: () => props.app.commands.execute('editor:add-property') },
          { label: 'Reading view', icon: 'book-open', onClick: () => props.app.commands.execute('editor:toggle-reading') },
        ];
        props.app.ui.menu(items, ev);
      },
    },
  ];

  onMount(() => {
    if (!props.floating) return;
    // Without a shell slot, sit on top of the keyboard using the visual viewport.
    const vv = window.visualViewport;
    const place = () => {
      if (!vv) return;
      const bottom = window.innerHeight - (vv.offsetTop + vv.height);
      el.style.transform = `translateY(${-Math.max(0, bottom)}px)`;
    };
    place();
    vv?.addEventListener('resize', place);
    vv?.addEventListener('scroll', place);
    onCleanup(() => {
      vv?.removeEventListener('resize', place);
      vv?.removeEventListener('scroll', place);
    });
  });

  return (
    <div ref={el} class={`mt-toolbar${props.floating ? ' is-floating' : ''}`} role="toolbar" aria-label="Formatting">
      <div class="mt-scroll">
        <For each={buttons}>
          {(b) => (
            <button
              type="button"
              class="mt-button"
              title={b.label}
              aria-label={b.label}
              data-id={b.id}
              onPointerDown={(e) => e.preventDefault()}
              onMouseDown={(e) => e.preventDefault()}
              onClick={(e) => {
                b.run(props.view, e);
                if (b.id !== 'hide' && b.id !== 'more' && b.id !== 'attach') props.view.focus();
              }}
            >
              <Icon name={b.icon} size={20} />
            </button>
          )}
        </For>
      </div>
    </div>
  );
}
