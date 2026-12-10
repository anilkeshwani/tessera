import { Show, type JSX } from 'solid-js';
import type { EditorFeatureContext } from '../view/context';

const fmt = new Intl.NumberFormat();

/** Word and character count of the active note, or of the selection when there is one. */
export function WordCount(props: { fx: EditorFeatureContext }): JSX.Element {
  const visible = () => {
    const leaf = props.fx.app.workspace.activeLeaf();
    return !!leaf && (leaf.viewState().type === 'markdown' || leaf.viewState().type === 'encrypted-note') && props.fx.stats() !== null;
  };
  return (
    <Show when={visible()}>
      <span class="ed-word-count" title={props.fx.stats()!.selection ? 'Selection' : 'Note'}>
        {fmt.format(props.fx.stats()!.words)} {props.fx.stats()!.words === 1 ? 'word' : 'words'} · {fmt.format(props.fx.stats()!.chars)} {props.fx.stats()!.chars === 1 ? 'character' : 'characters'}
      </span>
    </Show>
  );
}
