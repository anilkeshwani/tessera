import { createMemo, createSignal, For, Match, onCleanup, onMount, Show, Switch } from 'solid-js';
import { diagramCommands } from '@/features/diagrams/commandTable';
import type { App } from '@/core/app';
import type { ResolvedBinding } from '@/core/commands';
import { categoryOf, CATEGORIES, type Category } from '@/core/keybindings/defaults';
import { addBinding, changeBindingKey, changeBindingWhen, removeBinding, removeBindings, resetCommand } from '@/core/keybindings/edits';
import { bindingsConflict } from '@/core/keybindings/conflicts';
import { KEYBINDINGS_BACKUP_FILE, KEYBINDINGS_FILE, parseKeybindingsJson } from '@/core/keybindings/file';
import { chordToString, eventToChord, sequenceLabel } from '@/core/keybindings/keys';
import { PRESETS, type KeymapPreset } from '@/core/keybindings/presetInfo';
import { parseWhen } from '@/core/keybindings/when';
import type { Leaf, MenuItem } from '@/ui/api';
import { Icon } from '@/ui/Icon';
import { KeyCombo } from '@/ui/KeyCombo';
import { Button, IconButton, Select } from '@/ui/primitives/controls';
import { fuzzy } from '@/ui/primitives/fuzzy';
import { VirtualList, type VirtualListHandle } from '@/ui/primitives/VirtualList';
import { paletteData } from '../commandPalette';
import { CheatSheet } from './CheatSheet';
import type { KeybindingsMode } from './index';
import { KeyRecorder, type RecordResult } from './KeyRecorder';
import { hasObsidianHotkeys, importObsidianHotkeys } from './obsidianHotkeys';

interface Row {
  /** Stable identity across recomputations, so the virtual list keeps row DOM. */
  rid: string;
  id: string;
  name: string;
  registered: boolean;
  binding: ResolvedBinding | null;
  category: Category;
  conflicts: ResolvedBinding[];
  userModified: boolean;
}

type SortCol = 'command' | 'key' | 'when' | 'source';

const SOURCE_LABEL: Record<ResolvedBinding['source'], string> = { default: 'Default', preset: 'Preset', extension: 'Plugin', user: 'User' };
const ROW_HEIGHT = 44;

export default function KeybindingsView(props: { app: App; leaf: Leaf }) {
  const mode = (): KeybindingsMode => ((props.leaf.viewState().state?.mode as KeybindingsMode | undefined) ?? 'table');
  const setMode = (m: KeybindingsMode) => props.leaf.patchState({ mode: m });
  return (
    <div class="kb-view" data-mode={mode()}>
      <Switch>
        <Match when={mode() === 'json'}>
          <JsonEditor app={props.app} back={() => setMode('table')} />
        </Match>
        <Match when={mode() === 'cheatsheet'}>
          <CheatSheet app={props.app} back={() => setMode('table')} />
        </Match>
        <Match when={true}>
          <KeybindingsTable app={props.app} setMode={setMode} />
        </Match>
      </Switch>
    </div>
  );
}

/** Re-reads the registry whenever bindings or commands change. */
function useRegistryVersion(app: App) {
  const [rev, setRev] = createSignal(0);
  const bump = () => setRev((n) => n + 1);
  const offs = [app.commands.on('keymap', bump), app.commands.on('changed', bump)];
  onCleanup(() => offs.forEach((o) => o()));
  return rev;
}

function KeybindingsTable(props: { app: App; setMode: (m: KeybindingsMode) => void }) {
  const app = props.app;
  const cmds = app.commands;
  const os = cmds.os;
  const rev = useRegistryVersion(app);
  const [query, setQuery] = createSignal('');
  const [recordSearch, setRecordSearch] = createSignal(false);
  const [recorded, setRecorded] = createSignal<string[]>([]);
  const [onlyUser, setOnlyUser] = createSignal(false);
  const [onlyConflicts, setOnlyConflicts] = createSignal(false);
  const [onlyUnbound, setOnlyUnbound] = createSignal(false);
  const [category, setCategory] = createSignal<'' | Category>('');
  const [sort, setSort] = createSignal<{ col: SortCol; dir: 1 | -1 } | null>(null);
  const [selected, setSelected] = createSignal(0);
  const [hasObsidian, setHasObsidian] = createSignal(false);
  const [pinned, setPinned] = createSignal(paletteData(app).pinned);
  let list: VirtualListHandle | undefined;
  let searchInput!: HTMLInputElement;
  void hasObsidianHotkeys(app).then(setHasObsidian);

  const allRows = createMemo<Row[]>(() => {
    rev();
    const bindings = cmds.resolved();
    const userIds = new Set(cmds.userRules().map((r) => r.command.replace(/^-/, '')));
    // Conflicts only arise between bindings that share a first step.
    const byFirst = new Map<string, ResolvedBinding[]>();
    for (const b of bindings) if (b.command) byFirst.set(b.chords[0], [...(byFirst.get(b.chords[0]) ?? []), b]);
    const conflictsOf = (b: ResolvedBinding) => (byFirst.get(b.chords[0]) ?? []).filter((o) => bindingsConflict(b, o, os));
    const rows: Row[] = [];
    const seen = new Set<string>();
    // Diagram commands register when the first diagram opens; until then their names come from the
    // table, also over the placeholders that stand in for bound ones.
    const pending = new Map(diagramCommands().map((c) => [c.id, c.name]));
    const nameOf = (id: string) => pending.get(id) ?? cmds.get(id)?.name ?? id;
    const counts = new Map<string, number>();
    for (const b of bindings) {
      if (!b.command) continue;
      seen.add(b.command);
      const n = counts.get(b.command) ?? 0;
      counts.set(b.command, n + 1);
      rows.push({
        rid: `${b.command}\u0000${b.key}\u0000${b.when ?? ''}\u0000${b.source}\u0000${n}`,
        id: b.command,
        name: nameOf(b.command),
        registered: !!cmds.get(b.command),
        binding: b,
        category: categoryOf(b.command),
        conflicts: conflictsOf(b),
        userModified: userIds.has(b.command),
      });
    }
    for (const [id, name] of pending) {
      if (seen.has(id) || cmds.get(id)) continue;
      seen.add(id);
      rows.push({ rid: `${id}\u0000`, id, name, registered: false, binding: null, category: categoryOf(id), conflicts: [], userModified: userIds.has(id) });
    }
    for (const c of cmds.list()) {
      if (seen.has(c.id)) continue;
      rows.push({ rid: `${c.id}\u0000`, id: c.id, name: c.name, registered: true, binding: null, category: categoryOf(c.id), conflicts: [], userModified: userIds.has(c.id) });
    }
    return rows;
  });

  // Keep row objects stable when only their content changed, so selection and DOM survive edits.
  let cache = new Map<string, Row>();
  const stable = createMemo(() => {
    const next = new Map<string, Row>();
    const out = allRows().map((r) => {
      const prev = cache.get(r.rid);
      const keep = prev && prev.name === r.name && prev.conflicts.length === r.conflicts.length && prev.userModified === r.userModified && prev.binding?.ruleIndex === r.binding?.ruleIndex ? prev : r;
      if (keep !== r) Object.assign(keep, { binding: r.binding, conflicts: r.conflicts });
      next.set(r.rid, keep);
      return keep;
    });
    cache = next;
    return out;
  });

  const parsedQuery = createMemo(() => {
    const tokens: Record<string, string> = {};
    const text = query()
      .replace(/@(source|command|keybinding|when|category):("[^"]*"|\S*)/g, (_, k: string, v: string) => {
        tokens[k] = v.replace(/^"|"$/g, '').toLowerCase();
        return '';
      })
      .trim();
    return { text, tokens };
  });

  const rows = createMemo(() => {
    let out = stable();
    const { text, tokens } = parsedQuery();
    const seq = recorded().join(' ');
    if (recordSearch() && seq) out = out.filter((r) => r.binding && (r.binding.key === seq || r.binding.key.startsWith(`${seq} `) || seq.startsWith(`${r.binding.key} `)));
    if (onlyUser()) out = out.filter((r) => r.userModified || r.binding?.source === 'user');
    if (onlyConflicts()) out = out.filter((r) => r.conflicts.length);
    if (onlyUnbound()) out = out.filter((r) => !r.binding);
    if (category()) out = out.filter((r) => r.category === category());
    if (tokens.source) out = out.filter((r) => r.binding?.source === tokens.source || (tokens.source === 'user' && r.userModified));
    if (tokens.command) out = out.filter((r) => r.id.toLowerCase().startsWith(tokens.command));
    if (tokens.when) out = out.filter((r) => (r.binding?.when ?? '').toLowerCase().includes(tokens.when));
    if (tokens.category) out = out.filter((r) => r.category.toLowerCase().startsWith(tokens.category));
    if (tokens.keybinding) {
      const k = tokens.keybinding.replace(/\s+/g, ' ');
      out = out.filter((r) => {
        if (!r.binding) return false;
        const label = cmds.label(r.binding.key).toLowerCase();
        return r.binding.key.includes(k) || label.includes(k) || sequenceLabel(k, os) === cmds.label(r.binding.key);
      });
    }
    let scored: { r: Row; s: number }[];
    if (text) {
      scored = [];
      for (const r of out) {
        const m = fuzzy(text, r.name) ?? fuzzy(text, r.id);
        if (m) scored.push({ r, s: m.score });
      }
      scored.sort((a, b) => b.s - a.s);
    } else scored = out.map((r) => ({ r, s: 0 })).sort((a, b) => a.r.name.localeCompare(b.r.name));
    const s = sort();
    let result = scored.map((x) => x.r);
    if (s) {
      const val = (r: Row) => (s.col === 'command' ? r.name : s.col === 'key' ? (r.binding ? cmds.label(r.binding.key) : '￿') : s.col === 'when' ? r.binding?.when ?? '￿' : r.binding ? SOURCE_LABEL[r.binding.source] : '￿');
      result = [...result].sort((a, b) => val(a).localeCompare(val(b)) * s.dir);
    }
    return result;
  });

  const stats = createMemo(() => {
    const all = stable();
    return {
      commands: new Set(all.map((r) => r.id)).size,
      bindings: all.filter((r) => r.binding).length,
      conflicts: all.filter((r) => r.conflicts.length).length,
      user: cmds.userRules().length,
    };
  });
  const issues = createMemo(() => (rev(), cmds.issues()));
  const issueCount = () => issues().rules.filter((i) => i.source === 'user').length + issues().file.length + (issues().error ? 1 : 0);

  const save = (fn: Parameters<typeof cmds.updateUserRules>[0]) =>
    cmds.updateUserRules(fn).catch((err) => app.ui.notice(`Could not save keybindings: ${(err as Error).message}`, { kind: 'error' }));

  const record = (row: Row, how: 'change' | 'add') => {
    const replacing = how === 'change' ? row.binding ?? undefined : undefined;
    const handle = app.ui.modal({
      title: how === 'change' && row.binding ? 'Change keybinding' : 'Add keybinding',
      class: 'modal-dialog kb-record-modal',
      content: () => (
        <KeyRecorder
          app={app}
          command={row.id}
          when={replacing?.when}
          replacing={replacing}
          onDone={(r: RecordResult | null) => {
            handle.close();
            if (!r) return;
            // Edit or append first: both keep the positions of existing user rules, which removeBindings relies on.
            void save((rules) => removeBindings(replacing ? changeBindingKey(rules, replacing, r.key, os) : addBinding(rules, row.id, r.key), r.replace, os));
          }}
        />
      ),
    });
  };

  const editWhen = async (row: Row) => {
    if (!row.binding) return;
    const v = await app.ui.prompt({ title: 'Change when expression', value: row.binding.when ?? '', placeholder: 'editorTextFocus && !modalOpen', confirmLabel: 'Save' });
    if (v === null) return;
    if (v.trim()) {
      try {
        parseWhen(v);
      } catch (err) {
        return app.ui.notice(`That expression does not parse: ${(err as Error).message}`, { kind: 'error' });
      }
    }
    const b = row.binding;
    void save((rules) => changeBindingWhen(rules, b, v, os));
  };

  const togglePin = (id: string) => {
    const next = pinned().includes(id) ? pinned().filter((x) => x !== id) : [...pinned(), id];
    setPinned(next);
    app.settings.setData('command-palette', { ...paletteData(app), pinned: next });
  };

  const menuFor = (row: Row): MenuItem[] => {
    const b = row.binding;
    return [
      { label: b ? 'Change keybinding' : 'Add keybinding', icon: 'keyboard', hotkey: '↩', onClick: () => record(row, b ? 'change' : 'add') },
      ...(b ? [{ label: 'Add another keybinding', icon: 'plus', onClick: () => record(row, 'add') }] : []),
      ...(b ? [{ label: 'Change when expression', icon: 'code', onClick: () => void editWhen(row) }] : []),
      ...(b ? [{ label: 'Remove keybinding', icon: 'trash-2', danger: true, onClick: () => void save((rules) => removeBinding(rules, b, os)) }] : []),
      { label: 'Reset keybinding', icon: 'rotate-ccw', disabled: !row.userModified, onClick: () => void save((rules) => resetCommand(rules, row.id)) },
      { type: 'separator' },
      { label: 'Copy command id', icon: 'copy', onClick: () => void navigator.clipboard?.writeText(row.id).then(() => app.ui.notice('Command id copied'), () => {}) },
      ...(b ? [{ label: 'Show same keybindings', icon: 'search', onClick: () => showSame(b.key) }] : []),
      { label: pinned().includes(row.id) ? 'Unpin from command palette' : 'Pin to command palette', icon: pinned().includes(row.id) ? 'pin-off' : 'pin', disabled: !row.registered, onClick: () => togglePin(row.id) },
    ];
  };

  const showSame = (key: string) => {
    setRecordSearch(true);
    setRecorded(key.split(' '));
    setQuery('');
  };

  // Record-keys search: keystrokes fill the search instead of running commands.
  let stopCapture: (() => void) | null = null;
  const startRecordSearch = () => {
    stopCapture?.();
    stopCapture = cmds.captureKeys((e) => {
      const plain = !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey;
      if (plain && e.key === 'Escape') return setRecordSearch(false);
      if (plain && e.key === 'Backspace') return setRecorded([]);
      const c = eventToChord(e);
      if (!c) return;
      const s = chordToString(c);
      setRecorded((prev) => (prev.length >= 2 ? [s] : [...prev, s]));
    });
  };
  const stopRecordSearch = () => {
    stopCapture?.();
    stopCapture = null;
  };
  const toggleRecordSearch = (on = !recordSearch()) => {
    setRecordSearch(on);
    setRecorded([]);
    if (on) {
      startRecordSearch();
      searchInput?.focus();
    } else stopRecordSearch();
  };
  onCleanup(stopRecordSearch);
  const onSearchFocus = () => recordSearch() && !stopCapture && startRecordSearch();
  const onSearchBlur = () => stopRecordSearch();

  const resetAll = async () => {
    const n = cmds.userRules().length;
    if (!n) return app.ui.notice('There are no custom keybindings to reset.');
    const ok = await app.ui.confirm({
      title: 'Reset all keyboard shortcuts?',
      message: `This removes ${n} rule${n === 1 ? '' : 's'} from keybindings.json and keeps a copy in ${KEYBINDINGS_BACKUP_FILE}.`,
      confirmLabel: 'Reset all',
      danger: true,
    });
    if (!ok) return;
    try {
      const text = (await app.fs.stat(KEYBINDINGS_FILE)) ? await app.fs.readText(KEYBINDINGS_FILE) : '[]';
      await app.fs.writeText(KEYBINDINGS_BACKUP_FILE, text);
    } catch (err) {
      return app.ui.notice(`Could not save a backup: ${(err as Error).message}`, { kind: 'error' });
    }
    await save(() => []);
    app.ui.notice('Keyboard shortcuts reset to the defaults');
  };

  const onListKey = (e: KeyboardEvent) => {
    const n = rows().length;
    if (!n) return;
    const move = (i: number) => {
      const next = Math.max(0, Math.min(n - 1, i));
      setSelected(next);
      list?.scrollToIndex(next);
    };
    if (e.key === 'ArrowDown') move(selected() + 1);
    else if (e.key === 'ArrowUp') move(selected() - 1);
    else if (e.key === 'Home') move(0);
    else if (e.key === 'End') move(n - 1);
    else if (e.key === 'PageDown') move(selected() + 10);
    else if (e.key === 'PageUp') move(selected() - 10);
    else if (e.key === 'Enter') record(rows()[selected()], rows()[selected()].binding ? 'change' : 'add');
    else if ((e.key === 'Delete' || e.key === 'Backspace') && rows()[selected()].binding) {
      const b = rows()[selected()].binding!;
      void save((rules) => removeBinding(rules, b, os));
    } else if (e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey)) {
      const el = list?.element.querySelector<HTMLElement>('.kb-row.is-selected');
      const r = el?.getBoundingClientRect();
      app.ui.menu(menuFor(rows()[selected()]), { x: r ? r.left + 40 : 100, y: r ? r.bottom : 100 });
    } else return;
    e.preventDefault();
  };

  onMount(() => searchInput?.focus());

  const header = (col: SortCol, label: string) => (
    <button
      type="button"
      class="kb-th"
      classList={{ 'is-sorted': sort()?.col === col }}
      onClick={() => setSort((s) => (s?.col === col ? (s.dir === 1 ? { col, dir: -1 } : null) : { col, dir: 1 }))}
    >
      {label}
      <Show when={sort()?.col === col}>
        <Icon name={sort()!.dir === 1 ? 'chevron-up' : 'chevron-down'} size={12} />
      </Show>
    </button>
  );

  const chip = (label: string, on: () => boolean, set: (v: boolean) => void, count?: () => number) => (
    <button type="button" class="kb-filter" classList={{ 'is-on': on() }} aria-pressed={on()} onClick={() => set(!on())}>
      {label}
      <Show when={count && count()}>
        <span class="kb-filter-count">{count!()}</span>
      </Show>
    </button>
  );

  return (
    <div class="kb-table-view">
      <header class="kb-head">
        <div class="kb-title-row">
          <div class="kb-title">
            <h1>Keyboard shortcuts</h1>
            <p class="kb-subtitle">
              {stats().bindings} bindings for {stats().commands} commands
              <Show when={stats().user}> · {stats().user} custom rule{stats().user === 1 ? '' : 's'}</Show>
            </p>
          </div>
          <div class="kb-actions">
            <label class="kb-preset">
              <span>Keymap</span>
              <Select<KeymapPreset>
                aria-label="Keymap preset"
                value={app.settings.store.keymapPreset}
                options={PRESETS.map((p) => ({ value: p.id, label: p.name }))}
                onChange={(v) => app.settings.set('keymapPreset', v)}
              />
            </label>
            <Button icon="file-json" onClick={() => props.setMode('json')}>
              Edit JSON
            </Button>
            <Button icon="printer" onClick={() => props.setMode('cheatsheet')}>
              Cheat sheet
            </Button>
            <Show when={hasObsidian()}>
              <Button icon="download" onClick={() => void importObsidianHotkeys(app)}>
                Import Obsidian hotkeys
              </Button>
            </Show>
            <Button icon="rotate-ccw" variant="ghost" onClick={() => void resetAll()} disabled={!stats().user}>
              Reset all
            </Button>
          </div>
        </div>
        <div class="kb-search-row">
          <div class="kb-search" classList={{ 'is-recording': recordSearch() }}>
            <Icon name="search" size={15} class="kb-search-icon" />
            <Show
              when={recordSearch()}
              fallback={
                <input
                  ref={searchInput}
                  class="kb-search-input"
                  type="search"
                  placeholder="Type to search in keybindings"
                  aria-label="Search keybindings"
                  value={query()}
                  spellcheck={false}
                  onInput={(e) => {
                    setQuery(e.currentTarget.value);
                    setSelected(0);
                  }}
                  onKeyDown={(e) => {
                    if (e.altKey && e.code === 'KeyK') {
                      e.preventDefault();
                      toggleRecordSearch(true);
                    } else if (e.key === 'ArrowDown') {
                      e.preventDefault();
                      list?.element.focus();
                    }
                  }}
                />
              }
            >
              <div
                ref={(el) => (searchInput = el as unknown as HTMLInputElement)}
                class="kb-search-input kb-search-recorded"
                tabIndex={0}
                aria-label="Recording keys to search"
                onFocus={onSearchFocus}
                onBlur={onSearchBlur}
              >
                <Show when={recorded().length} fallback={<span class="kb-muted">Press keys to find their bindings (Esc to stop)</span>}>
                  <KeyCombo commands={cmds} sequence={recorded().join(' ')} />
                </Show>
              </div>
            </Show>
            <button
              type="button"
              class="kb-record-toggle"
              classList={{ 'is-on': recordSearch() }}
              aria-pressed={recordSearch()}
              aria-label="Record keys"
              title={`Record keys (${os === 'mac' ? '⌥K' : 'Alt+K'})`}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => toggleRecordSearch()}
            >
              <Icon name="keyboard" size={15} />
            </button>
          </div>
          <div class="kb-filters" role="group" aria-label="Filters">
            {chip('Custom', onlyUser, setOnlyUser)}
            {chip('Conflicts', onlyConflicts, setOnlyConflicts, () => stats().conflicts)}
            {chip('Unbound', onlyUnbound, setOnlyUnbound)}
            <Select<'' | Category>
              aria-label="Category"
              value={category()}
              options={[{ value: '', label: 'All categories' }, ...CATEGORIES.map((c) => ({ value: c, label: c }))]}
              onChange={setCategory}
            />
          </div>
        </div>
        <Show when={issueCount()}>
          <button type="button" class="kb-banner" onClick={() => props.setMode('json')}>
            <Icon name="triangle-alert" size={15} />
            <span>
              <Show when={issues().error} fallback={`${issueCount()} rule${issueCount() === 1 ? ' in keybindings.json is' : 's in keybindings.json are'} invalid and ignored.`}>
                keybindings.json does not parse, so the last valid rules stay in effect.
              </Show>
            </span>
            <span class="kb-banner-link">Show in JSON</span>
          </button>
        </Show>
      </header>
      <div class="kb-table" role="grid" aria-rowcount={rows().length} aria-label="Keyboard shortcuts">
        <div class="kb-thead" role="row">
          {header('command', 'Command')}
          {header('key', 'Keybinding')}
          {header('when', 'When')}
          {header('source', 'Source')}
        </div>
        <Show when={rows().length} fallback={<div class="kb-empty">No keybindings match</div>}>
          <VirtualList
            items={rows()}
            rowHeight={ROW_HEIGHT}
            class="kb-body"
            tabIndex={0}
            role="rowgroup"
            aria-label="Keybindings"
            onKeyDown={onListKey}
            ref={(h) => (list = h)}
          >
            {(row, index) => (
              <div
                class="kb-row"
                role="row"
                data-command={row.id}
                classList={{ 'is-selected': selected() === index(), 'is-conflict': row.conflicts.length > 0, 'is-unregistered': !row.registered, 'is-unbound': !row.binding }}
                onClick={() => setSelected(index())}
                onDblClick={() => record(row, row.binding ? 'change' : 'add')}
                onContextMenu={(e) => {
                  e.preventDefault();
                  setSelected(index());
                  app.ui.menu(menuFor(row), e);
                }}
              >
                <div class="kb-cell kb-cmd" role="gridcell">
                  <span class="kb-cmd-name">
                    {row.name}
                    <Show when={pinned().includes(row.id)}>
                      <Icon name="pin" size={11} class="kb-pin" />
                    </Show>
                  </span>
                  <span class="kb-cmd-id">{row.id}</span>
                </div>
                <div class="kb-cell kb-key" role="gridcell">
                  <Show when={row.binding} fallback={<span class="kb-unbound">Unbound</span>}>
                    {(b) => <KeyCombo commands={cmds} sequence={b().key} />}
                  </Show>
                  <Show when={row.conflicts.length}>
                    <span
                      class="kb-conflict"
                      title={`Also on this key: ${row.conflicts.map((o) => `${cmds.get(o.command)?.name ?? o.command}${o.when ? ` [${o.when}]` : ''}`).join(', ')}`}
                    >
                      <Icon name="triangle-alert" size={13} />
                      {row.conflicts.length}
                    </span>
                  </Show>
                  <span class="kb-row-actions">
                    <IconButton icon="pencil" label={row.binding ? 'Change keybinding' : 'Add keybinding'} size={14} onClick={(e) => (e.stopPropagation(), record(row, row.binding ? 'change' : 'add'))} />
                    <IconButton icon="ellipsis" label="More actions" size={14} onClick={(e) => (e.stopPropagation(), setSelected(index()), app.ui.menu(menuFor(row), e))} />
                  </span>
                </div>
                <div class="kb-cell kb-when" role="gridcell">
                  <Show when={row.binding?.when}>
                    <code class="kb-when-chip" title={row.binding!.when}>
                      {row.binding!.when}
                    </code>
                  </Show>
                </div>
                <div class="kb-cell kb-source" role="gridcell">
                  <Show when={row.binding}>
                    {(b) => <span class={`kb-source-tag is-${b().source}`}>{SOURCE_LABEL[b().source]}</span>}
                  </Show>
                </div>
              </div>
            )}
          </VirtualList>
        </Show>
      </div>
    </div>
  );
}

function JsonEditor(props: { app: App; back: () => void }) {
  const app = props.app;
  const rev = useRegistryVersion(app);
  const [text, setText] = createSignal('');
  const [loaded, setLoaded] = createSignal(false);
  const [dirty, setDirty] = createSignal(false);
  const [parseError, setParseError] = createSignal<string | null>(null);
  let area!: HTMLTextAreaElement;

  const load = async () => {
    const t = (await app.fs.stat(KEYBINDINGS_FILE).catch(() => null)) ? await app.fs.readText(KEYBINDINGS_FILE) : '';
    setText(t || '[\n]\n');
    setDirty(false);
    setLoaded(true);
  };
  void load();
  // Picks up saves from the table or another editor while there are no unsaved edits here.
  const off = app.commands.on('keymap', () => !dirty() && void load());
  onCleanup(off);

  const check = (t: string) => {
    const r = parseKeybindingsJson(t);
    setParseError(r.ok ? null : `${r.line ? `Line ${r.line}: ` : ''}${r.error}`);
    return r;
  };

  const save = async () => {
    const t = text();
    const r = check(t);
    try {
      await app.fs.writeText(KEYBINDINGS_FILE, t);
    } catch (err) {
      return app.ui.notice(`Could not save: ${(err as Error).message}`, { kind: 'error' });
    }
    if (r.ok) app.commands.setUserRules(r.rules, r.problems);
    else app.commands.setFileError(parseError());
    setDirty(false);
    app.ui.notice(r.ok ? 'Keybindings saved' : 'Saved, but the file does not parse; the previous rules stay in effect', { kind: r.ok ? 'info' : 'error' });
  };

  const issues = createMemo(() => {
    rev();
    const is = app.commands.issues();
    const out: string[] = [];
    if (is.error) out.push(is.error);
    out.push(...is.file);
    for (const i of is.rules) if (i.source === 'user') out.push(`Rule ${i.index + 1}: ${i.message}`);
    return out;
  });

  return (
    <div class="kb-json">
      <header class="kb-head kb-json-head">
        <div class="kb-title-row">
          <div class="kb-title">
            <IconButton icon="arrow-left" label="Back to keyboard shortcuts" onClick={props.back} />
            <h1>keybindings.json</h1>
            <code class="kb-path">{KEYBINDINGS_FILE}</code>
          </div>
          <div class="kb-actions">
            <Button onClick={() => void load()} disabled={!dirty()}>
              Revert
            </Button>
            <Button variant="primary" icon="save" onClick={() => void save()} disabled={!dirty()}>
              Save
            </Button>
          </div>
        </div>
        <p class="kb-subtitle">
          Rules apply after the defaults and the last match wins. <code>"-command"</code> removes a default, <code>"mod"</code> is {app.commands.os === 'mac' ? 'Cmd' : 'Ctrl'}, and a space separates the steps of a chord.
        </p>
      </header>
      <Show when={loaded()}>
        <textarea
          ref={area}
          class="kb-json-text"
          spellcheck={false}
          aria-label="keybindings.json"
          value={text()}
          onInput={(e) => {
            setText(e.currentTarget.value);
            setDirty(true);
            check(e.currentTarget.value);
          }}
          onKeyDown={(e) => {
            if ((e.metaKey || e.ctrlKey) && e.key === 's') {
              e.preventDefault();
              void save();
            }
          }}
        />
      </Show>
      <Show when={parseError() || issues().length}>
        <div class="kb-json-issues" role="status">
          <Show when={parseError()}>
            <div class="kb-issue is-error">
              <Icon name="triangle-alert" size={14} />
              {parseError()}
            </div>
          </Show>
          <For each={parseError() ? [] : issues()}>
            {(msg) => (
              <div class="kb-issue">
                <Icon name="triangle-alert" size={14} />
                {msg}
              </div>
            )}
          </For>
        </div>
      </Show>
    </div>
  );
}
