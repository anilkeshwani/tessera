import { For, Show } from 'solid-js';
import type { App } from '@/core/app';
import type { DiagramSession } from '../session';
import { DgIcon } from './icons';

export interface RailTool {
  id: string;
  label: string;
  icon: string;
  command: string;
  run: () => void;
  active?: () => boolean;
}

/**
 * The floating tool rail. Each button names its command so its tooltip shows the key the user
 * bound in the shortcut editor.
 */
export function ToolRail(props: { app: App; session: DiagramSession; tools: RailTool[]; groups: number[] }) {
  const keyFor = (command: string) => props.app.commands.keyLabel(command);
  const isBreak = (i: number) => props.groups.includes(i);
  return (
    <div class="dg-rail dg-float" role="toolbar" aria-label="Diagram tools" aria-orientation="vertical">
      <For each={props.tools}>
        {(t, i) => (
          <>
            <Show when={isBreak(i())}>
              <div class="dg-rail-sep" role="separator" />
            </Show>
            <button
              type="button"
              class="dg-rail-btn"
              classList={{ 'is-active': !!t.active?.() }}
              aria-pressed={t.active ? !!t.active() : undefined}
              aria-label={t.label}
              data-tool={t.id}
              data-tip={keyFor(t.command) ? `${t.label}  ${keyFor(t.command)}` : t.label}
              onClick={() => t.run()}
            >
              <DgIcon name={t.icon} size={19} />
            </button>
          </>
        )}
      </For>
    </div>
  );
}
