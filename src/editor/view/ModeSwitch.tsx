import { Show } from 'solid-js';
import type { App } from '@/core/app';
import type { Leaf } from '@/ui/api';
import type { MarkdownMode } from '../api';
import { Icon } from '@/ui/Icon';

const MODES: { mode: MarkdownMode; label: string; icon: string }[] = [
  { mode: 'visual', label: 'Visual', icon: 'pencil' },
  { mode: 'live', label: 'Live preview', icon: 'file-text' },
  { mode: 'source', label: 'Source', icon: 'code' },
  { mode: 'reading', label: 'Reading', icon: 'book-open' },
];

export function ModeSwitch(props: { app: App; leaf: Leaf | null }) {
  const mode = () => (props.leaf?.viewState().state?.mode ?? props.app.settings.store.editor.defaultMode) as MarkdownMode;
  const selected = () => MODES.find((m) => m.mode === mode()) ?? MODES[1];
  return <Show when={props.leaf?.viewState().type === 'markdown' || props.leaf?.viewState().type === 'encrypted-note'}>
    <button type="button" class="btn btn-ghost ed-mode-switch" aria-label={`Editing mode: ${selected().label}`} aria-haspopup="menu" onClick={(event) => {
      const rect = event.currentTarget.getBoundingClientRect();
      props.app.ui.menu(MODES.map((m) => ({ label: m.label, icon: m.icon, checked: mode() === m.mode, onClick: () => props.leaf?.patchState({ mode: m.mode }) })), { x: rect.left, y: rect.bottom });
    }}><Icon name={selected().icon} /><span>{selected().label}</span></button>
  </Show>;
}
