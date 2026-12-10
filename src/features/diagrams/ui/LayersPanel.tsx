import { For } from 'solid-js';
import type { App } from '@/core/app';
import type { DiagramSession } from '../session';
import { DgIcon } from './icons';

/** Layers of the current page, topmost first, as in most design tools. */
export function LayersPanel(props: { app: App; session: DiagramSession; onClose: () => void }) {
  const s = props.session;
  const op = (o: 'select' | 'add' | 'rename' | 'remove' | 'visible' | 'lock' | 'move' | 'moveSelection', id: string, v?: string | number | boolean) =>
    void s.engine.call('layer', o, id, v);
  const list = () => [...s.layers().list].reverse();
  const rename = async (id: string, name: string) => {
    const next = await props.app.ui.prompt({ title: 'Rename layer', value: name });
    if (next?.trim()) op('rename', id, next.trim());
  };
  return (
    <aside class="dg-panel dg-layers dg-float" aria-label="Layers">
      <div class="dg-panel-head">
        <span class="dg-panel-title">Layers</span>
        <button type="button" class="dg-icon-btn" aria-label="Add layer" data-tip="Add layer" onClick={() => op('add', '')}>
          <DgIcon name="plus" size={16} />
        </button>
        <button type="button" class="dg-icon-btn" aria-label="Close layers" onClick={() => props.onClose()}>
          <DgIcon name="close" size={16} />
        </button>
      </div>
      <div class="dg-panel-body" role="listbox" aria-label="Layers">
        <For each={list()}>
          {(l) => (
            <div
              class="dg-layer"
              role="option"
              aria-selected={l.id === s.layers().current}
              classList={{ 'is-hidden': !l.visible }}
              onClick={() => op('select', l.id)}
              onDblClick={() => void rename(l.id, l.name)}
              onContextMenu={(e) => {
                e.preventDefault();
                props.app.ui.menu(
                  [
                    { label: 'Rename', icon: 'pencil', onClick: () => void rename(l.id, l.name) },
                    { label: 'Move selection here', icon: 'arrow-right-to-line', disabled: !s.selection().count, onClick: () => op('moveSelection', l.id) },
                    { label: 'Move up', icon: 'arrow-up', onClick: () => op('move', l.id, 1) },
                    { label: 'Move down', icon: 'arrow-down', onClick: () => op('move', l.id, -1) },
                    { type: 'separator' },
                    { label: 'Delete layer', icon: 'trash-2', danger: true, disabled: s.layers().list.length < 2, onClick: () => op('remove', l.id) },
                  ],
                  e,
                );
              }}
            >
              <span class="dg-layer-name">{l.name}</span>
              <button type="button" class="dg-icon-btn" aria-label={l.visible ? `Hide ${l.name}` : `Show ${l.name}`} onClick={(e) => { e.stopPropagation(); op('visible', l.id, !l.visible); }}>
                <DgIcon name={l.visible ? 'eye' : 'eyeOff'} size={15} />
              </button>
              <button type="button" class="dg-icon-btn" aria-label={l.locked ? `Unlock ${l.name}` : `Lock ${l.name}`} onClick={(e) => { e.stopPropagation(); op('lock', l.id, !l.locked); }}>
                <DgIcon name={l.locked ? 'lock' : 'unlock'} size={15} />
              </button>
            </div>
          )}
        </For>
      </div>
    </aside>
  );
}
