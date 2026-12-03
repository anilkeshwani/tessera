import { For } from 'solid-js';
import type { CommandRegistry } from '@/core/commands';
import { chordParts, parseSequence, type OS } from '@/core/keybindings/keys';

/**
 * A key sequence as keycaps: one cap per modifier and key, with a gap between the two steps of a
 * chord. `sequence` is canonical ("shift+meta+p", "meta+k meta+s").
 */
export function KeyCombo(props: { commands: CommandRegistry; sequence: string; os?: OS; class?: string; size?: 's' | 'm' }) {
  const chords = () => {
    const os = props.os ?? props.commands.os;
    return (parseSequence(props.sequence, os) ?? []).map((c) => chordParts(c, os, props.commands.layoutMap()));
  };
  return (
    <span class={`kc-seq ${props.size === 'm' ? 'kc-m' : ''} ${props.class ?? ''}`} aria-label={props.commands.label(props.sequence)}>
      <For each={chords()}>
        {(parts) => (
          <span class="kc-chord">
            <For each={parts}>{(p) => <kbd class="kc">{p}</kbd>}</For>
          </span>
        )}
      </For>
    </span>
  );
}
