import { Show } from 'solid-js';
import type { App } from '@/core/app';
import { folderForNote } from '@/core/folderNotes';
import type { Leaf } from '@/ui/api';
import { Icon } from '@/ui/Icon';

export function FolderNoteHeader(props: { app: App; leaf: Leaf }) {
  const folder = () => {
    const path = props.leaf.viewState().file;
    return path ? folderForNote(props.app.vault, props.app.settings.store.files, path) : null;
  };
  return <Show when={folder()}>{(path) => <span class="fn-header" role="img" title={`Folder note: ${path()}`} aria-label={`Folder note: ${path()}`}><Icon name="folder" /></span>}</Show>;
}
