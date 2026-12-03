import { createMemo, createSignal, For, onCleanup, Show } from 'solid-js';
import type { App } from '@/core/app';
import { eventToHotkeyString, hotkeyLabel, hotkeyToString, parseHotkey, type Command } from '@/core/commands';
import { Icon } from '@/ui/Icon';
import { IconButton, TextInput } from '@/ui/primitives/controls';
import { fuzzy } from '@/ui/primitives/fuzzy';
import { paletteData } from '../commandPalette';

export default function HotkeysTab(props: { app: App }) {
  const app = props.app;
  const [query, setQuery] = createSignal('');
  const [recording, setRecording] = createSignal<string | null>(null);
  const [onlyCustom, setOnlyCustom] = createSignal(false);
  // Re-read the registry when overrides change.
  const [rev, setRev] = createSignal(0);
  const off = app.commands.on('changed', () => setRev((n) => n + 1));
  onCleanup(off);

  // Pinned commands sit at the top of the command palette.
  const [pinned, setPinned] = createSignal(paletteData(app).pinned);
  const togglePin = (id: string) => {
    const next = pinned().includes(id) ? pinned().filter((x) => x !== id) : [...pinned(), id];
    setPinned(next);
    app.settings.setData('command-palette', { ...paletteData(app), pinned: next });
  };

  const hotkeys = (id: string) => (rev(), app.settings.store.hotkeys[id], app.commands.hotkeysFor(id).map(hotkeyToString));
  const conflicts = createMemo(() => {
    rev();
    void JSON.stringify(app.settings.store.hotkeys);
    const map = new Map<string, string[]>();
    for (const c of app.commands.list()) {
      for (const h of app.commands.hotkeysFor(c.id)) {
        const k = hotkeyToString(h).toLowerCase();
        map.set(k, [...(map.get(k) ?? []), c.id]);
      }
    }
    return map;
  });

  const commands = createMemo(() => {
    rev();
    const q = query().trim();
    let list: Command[] = app.commands.list();
    if (onlyCustom()) list = list.filter((c) => app.settings.store.hotkeys[c.id]);
    if (!q) return list.sort((a, b) => a.name.localeCompare(b.name));
    return list
      .map((c) => ({ c, m: fuzzy(q, c.name) }))
      .filter((x) => x.m)
      .sort((a, b) => b.m!.score - a.m!.score)
      .map((x) => x.c);
  });

  const setFor = (id: string, keys: string[]) => app.settings.set('hotkeys', id, keys);
  const reset = (id: string) => app.settings.set('hotkeys', id, undefined as never);

  let stopRecording: (() => void) | null = null;
  onCleanup(() => stopRecording?.());

  const record = (id: string) => {
    stopRecording?.();
    setRecording(id);
    const onKey = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.key === 'Escape') return stop();
      const s = eventToHotkeyString(e);
      if (!s) return;
      const current = hotkeys(id);
      if (!current.some((k) => k.toLowerCase() === s.toLowerCase())) setFor(id, [...current, s]);
      stop();
    };
    const stop = () => {
      window.removeEventListener('keydown', onKey, true);
      setRecording(null);
      stopRecording = null;
    };
    stopRecording = stop;
    window.addEventListener('keydown', onKey, true);
  };

  return (
    <div class="settings-tab">
      <div class="hk-search">
        <TextInput value={query()} live onChange={setQuery} placeholder="Filter commands" type="search" />
        <label class="hk-filter">
          <input type="checkbox" checked={onlyCustom()} onChange={(e) => setOnlyCustom(e.currentTarget.checked)} />
          Customized only
        </label>
      </div>
      <div class="hk-list">
        <For each={commands()}>
          {(c) => (
            <div class="hk-row" data-command={c.id}>
              <div class="hk-name">
                <span>{c.name}</span>
                <Show when={hotkeys(c.id).some((k) => (conflicts().get(k.toLowerCase())?.length ?? 0) > 1)}>
                  <span class="hk-conflict">
                    <Icon name="info" size={13} />
                    Shared with {conflicts().get(hotkeys(c.id).find((k) => (conflicts().get(k.toLowerCase())?.length ?? 0) > 1)!.toLowerCase())!
                      .filter((id) => id !== c.id).map((id) => app.commands.get(id)?.name ?? id).join(', ')}
                  </span>
                </Show>
              </div>
              <div class="hk-keys">
                <For each={hotkeys(c.id)}>
                  {(k) => (
                    <span class="hk-chip">
                      {hotkeyLabel(parseHotkey(k))}
                      <button type="button" aria-label="Remove hotkey" onClick={() => setFor(c.id, hotkeys(c.id).filter((x) => x !== k))}>
                        <Icon name="x" size={11} />
                      </button>
                    </span>
                  )}
                </For>
                <Show when={recording() === c.id}>
                  <span class="hk-chip is-recording">Press a key...</span>
                </Show>
                <Show when={app.settings.store.hotkeys[c.id]}>
                  <IconButton icon="rotate-ccw" label="Restore default" onClick={() => reset(c.id)} />
                </Show>
                <IconButton icon="plus" label="Add hotkey" onClick={() => record(c.id)} />
                <IconButton
                  class="hk-pin"
                  icon="pin"
                  label={pinned().includes(c.id) ? 'Unpin from command palette' : 'Pin to command palette'}
                  active={pinned().includes(c.id)}
                  onClick={() => togglePin(c.id)}
                />
              </div>
            </div>
          )}
        </For>
      </div>
    </div>
  );
}
