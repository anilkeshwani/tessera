import { createMemo, createSignal, For, onCleanup, onMount, Show } from 'solid-js';
import type { App } from '@/core/app';
import type { ResolvedBinding } from '@/core/commands';
import { MAC_RESERVED } from '@/core/keybindings/edits';
import { conflictsWith } from '@/core/keybindings/conflicts';
import { chordToString, eventToChord, sequenceToPortable } from '@/core/keybindings/keys';
import { parseWhen } from '@/core/keybindings/when';
import { KeyCombo } from '@/ui/KeyCombo';
import { Button } from '@/ui/primitives/controls';
import { Icon } from '@/ui/Icon';

export interface RecordResult {
  /** Portable key ("mod+k mod+s"). */
  key: string;
  /** Bindings to remove so the new one takes the key alone. Empty for "Keep both". */
  replace: ResolvedBinding[];
}

/**
 * Captures a key sequence through the registry's capture mode, so no command runs while
 * recording. One or two chords; Enter saves, Escape cancels, a third chord starts over.
 */
export function KeyRecorder(props: { app: App; command: string; when?: string; replacing?: ResolvedBinding; onDone: (r: RecordResult | null) => void }) {
  const commands = props.app.commands;
  const os = commands.os;
  const [chords, setChords] = createSignal<string[]>([]);
  const sequence = () => chords().join(' ');
  const name = (id: string) => commands.get(id)?.name ?? id;

  const reserved = createMemo(() => (os === 'mac' && chords().length ? MAC_RESERVED[chords()[0]] : undefined));
  const conflicts = createMemo(() => {
    const seq = sequence();
    if (!seq) return [];
    let whenExpr;
    try {
      whenExpr = props.when ? parseWhen(props.when) : undefined;
    } catch {
      whenExpr = undefined;
    }
    const candidate: ResolvedBinding = { key: seq, chords: chords(), command: props.command, when: props.when, whenExpr, source: 'user', ruleIndex: -1 };
    return conflictsWith(candidate, commands.resolved().filter((b) => b !== props.replacing), os);
  });

  const commit = (replace: boolean) => {
    if (!chords().length || reserved()) return;
    props.onDone({ key: sequenceToPortable(sequence(), os), replace: replace ? conflicts() : [] });
  };

  onMount(() => {
    const stop = commands.captureKeys((e) => {
      const plain = !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey;
      if (plain && e.key === 'Escape') return props.onDone(null);
      if (plain && e.key === 'Enter' && chords().length) return commit(false);
      const c = eventToChord(e);
      if (!c) return;
      const s = chordToString(c);
      setChords((prev) => (prev.length >= 2 ? [s] : [...prev, s]));
    });
    onCleanup(stop);
  });

  return (
    <div class="kb-recorder">
      <div class="kb-recorder-for">
        <span class="kb-muted">Keybinding for</span> <strong>{name(props.command)}</strong>
        <Show when={props.when}>
          <code class="kb-when-chip">{props.when}</code>
        </Show>
      </div>
      <div class="kb-recorder-keys" classList={{ 'is-empty': !chords().length }} aria-live="polite">
        <Show when={chords().length} fallback={<span class="kb-recorder-hint">Press the keys you want</span>}>
          <KeyCombo commands={commands} sequence={sequence()} size="m" />
          <Show when={chords().length === 1}>
            <span class="kb-recorder-more">press another key for a chord, or Enter</span>
          </Show>
        </Show>
      </div>
      <Show when={reserved()}>
        <p class="kb-recorder-warn is-error">
          <Icon name="ban" size={14} /> macOS keeps this key for itself: it {reserved()}.
        </p>
      </Show>
      <Show when={!reserved() && conflicts().length}>
        <div class="kb-recorder-warn" role="alert">
          <Icon name="triangle-alert" size={14} />
          <div>
            <div>Also bound to:</div>
            <ul class="kb-conflict-list">
              <For each={conflicts()}>
                {(b) => (
                  <li>
                    {name(b.command)}
                    <Show when={b.key !== sequence()}>
                      {' '}
                      <span class="kb-muted">on</span> <KeyCombo commands={commands} sequence={b.key} />
                    </Show>
                    <Show when={b.when}>
                      {' '}
                      <code class="kb-when-chip">{b.when}</code>
                    </Show>
                  </li>
                )}
              </For>
            </ul>
          </div>
        </div>
      </Show>
      <div class="dialog-actions">
        <span class="kb-recorder-help">
          <kbd class="kc">↩</kbd> save <kbd class="kc">esc</kbd> cancel
        </span>
        <Button onClick={() => props.onDone(null)}>Cancel</Button>
        <Show
          when={!reserved() && conflicts().length}
          fallback={
            <Button variant="primary" disabled={!chords().length || !!reserved()} onClick={() => commit(false)}>
              Save
            </Button>
          }
        >
          <Button onClick={() => commit(false)}>Keep both</Button>
          <Button variant="primary" onClick={() => commit(true)}>
            Replace
          </Button>
        </Show>
      </div>
    </div>
  );
}
