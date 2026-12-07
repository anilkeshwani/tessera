// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import { CommandRegistry } from '@/core/commands';
import { DEFAULT_KEYBINDINGS, categoryOf } from '@/core/keybindings/defaults';
import { bindingsConflict, canOverlap } from '@/core/keybindings/conflicts';
import { dispatch, indexByFirstChord, resolveRules, type KeybindingRule } from '@/core/keybindings/engine';
import { legacyHotkeysToRules, parseKeybindingsJson, serializeKeybindings, stripJsonc } from '@/core/keybindings/file';
import {
  eventToChord, normalizeSequence, parseChord, sequenceLabel, sequenceToPortable, type OS,
} from '@/core/keybindings/keys';
import { codeMirrorKeyToChord, toElectronAccelerator } from '@/core/keybindings/keyFormats';
import { obsidianPresetRules } from '@/core/keybindings/presets';
import { evaluateWhen, parseWhen } from '@/core/keybindings/when';
import { createContext } from '@/core/keybindings/context';
import { menuKeymap } from '@/platform/menuKeymap';
import type { App } from '@/core/app';

type Ev = { key: string; code: string; ctrlKey?: boolean; shiftKey?: boolean; altKey?: boolean; metaKey?: boolean; isComposing?: boolean; keyCode?: number };
const ev = (e: Ev) => ({ ctrlKey: false, shiftKey: false, altKey: false, metaKey: false, ...e });

it('reads visual mode only when a binding requests its context', () => {
  const editor = document.createElement('div');
  editor.className = 'cm-editor';
  const content = editor.appendChild(document.createElement('div'));
  content.className = 'cm-content';
  content.contentEditable = 'true';
  const dataset = vi.spyOn(content, 'dataset', 'get');
  const closest = vi.spyOn(content, 'closest');
  const context = createContext('mac', content);
  expect(context('editorTextFocus')).toBe(true);
  context('editorFocus');
  context('inputFocus');
  expect(dataset).not.toHaveBeenCalled();
  expect(closest).not.toHaveBeenCalledWith('.cm-content');
  expect(context('visualEditorTextFocus')).toBe(false);
  editor.classList.add('is-visual-mode');
  content.dataset.visual = 'true';
  expect(createContext('mac', content)('visualEditorTextFocus')).toBe(true);
});

describe('key parsing and normalization', () => {
  it('maps mod to the platform modifier', () => {
    expect(normalizeSequence('mod+shift+p', 'mac')).toBe('shift+meta+p');
    expect(normalizeSequence('mod+shift+p', 'windows')).toBe('ctrl+shift+p');
    expect(normalizeSequence('Cmd+Option+[', 'windows')).toBe('alt+meta+[');
  });
  it('accepts legacy and shifted spellings', () => {
    expect(normalizeSequence('Mod+Shift+{', 'mac')).toBe('shift+meta+[');
    expect(normalizeSequence('Mod+Shift++', 'mac')).toBe('shift+meta+=');
    expect(normalizeSequence('Mod+Shift+|', 'mac')).toBe('shift+meta+\\');
    expect(normalizeSequence('Alt+ArrowUp', 'mac')).toBe('alt+up');
    expect(normalizeSequence('ctrl+Shift+Period', 'linux')).toBe('ctrl+shift+.');
    expect(normalizeSequence('F2', 'mac')).toBe('f2');
    expect(normalizeSequence('shift+1', 'mac')).toBe('shift+1');
  });
  it('parses two-step chords and rejects junk', () => {
    expect(normalizeSequence('mod+k  mod+s', 'mac')).toBe('meta+k meta+s');
    expect(normalizeSequence('mod+k z', 'windows')).toBe('ctrl+k z');
    expect(normalizeSequence('mod+k mod+s mod+x', 'mac')).toBeNull();
    expect(normalizeSequence('hyper+x', 'mac')).toBeNull();
    expect(normalizeSequence('mod+', 'mac')).toBeNull();
    expect(normalizeSequence('mod+notakey', 'mac')).toBeNull();
    expect(parseChord('', 'mac')).toBeNull();
  });
  it('writes portable keys with mod', () => {
    expect(sequenceToPortable('meta+k meta+s', 'mac')).toBe('mod+k mod+s');
    expect(sequenceToPortable('ctrl+shift+-', 'mac')).toBe('ctrl+shift+-');
    expect(sequenceToPortable('ctrl+shift+-', 'windows')).toBe('mod+shift+-');
  });
  it('labels keys with platform glyphs', () => {
    expect(sequenceLabel('shift+meta+p', 'mac')).toBe('⇧⌘P');
    expect(sequenceLabel('meta+k meta+s', 'mac')).toBe('⌘K ⌘S');
    expect(sequenceLabel('ctrl+alt+shift+meta+up', 'mac')).toBe('⌃⌥⇧⌘↑');
    expect(sequenceLabel('ctrl+shift+p', 'windows')).toBe('Ctrl+Shift+P');
    expect(sequenceLabel('ctrl+k ctrl+s', 'linux')).toBe('Ctrl+K Ctrl+S');
    // A layout map renders the printed glyph for punctuation.
    expect(sequenceLabel('meta+[', 'mac', new Map([['BracketLeft', 'ü']]))).toBe('⌘Ü');
  });
  it('converts single chords to Electron accelerators and refuses chords', () => {
    expect(toElectronAccelerator('shift+meta+p', 'mac')).toBe('Shift+Cmd+P');
    expect(toElectronAccelerator('meta+,', 'mac')).toBe('Cmd+,');
    expect(toElectronAccelerator('ctrl+shift+-', 'mac')).toBe('Ctrl+Shift+-');
    expect(toElectronAccelerator('meta+\\', 'mac')).toBe('Cmd+\\');
    expect(toElectronAccelerator('ctrl+tab', 'mac')).toBe('Ctrl+Tab');
    expect(toElectronAccelerator('alt+meta+enter', 'mac')).toBe('Alt+Cmd+Return');
    expect(toElectronAccelerator('f12', 'mac')).toBe('F12');
    expect(toElectronAccelerator('meta+k meta+s', 'mac')).toBeNull();
    expect(toElectronAccelerator('meta+contextmenu', 'mac')).toBeNull();
  });
  it('reads CodeMirror key names', () => {
    expect(codeMirrorKeyToChord('Mod-Shift-k', 'mac')).toBe('shift+meta+k');
    expect(codeMirrorKeyToChord('Shift-Mod-\\', 'mac')).toBe('shift+meta+\\');
    expect(codeMirrorKeyToChord('Alt-ArrowUp', 'windows')).toBe('alt+up');
    expect(codeMirrorKeyToChord('Mod--', 'mac')).toBe('meta+-');
    expect(codeMirrorKeyToChord('Ctrl-Space', 'mac')).toBe('ctrl+space');
  });
});

describe('key capture from events', () => {
  const s = (e: Ev) => {
    const c = eventToChord(ev(e));
    return c && normalizeSequence(`${[c.ctrl && 'ctrl', c.shift && 'shift', c.alt && 'alt', c.meta && 'meta', c.key].filter(Boolean).join('+')}`, 'mac');
  };
  it('uses the physical key for punctuation with modifiers', () => {
    // macOS reports composed characters with Option held.
    expect(s({ key: '“', code: 'BracketLeft', metaKey: true, altKey: true })).toBe('alt+meta+[');
    expect(s({ key: '_', code: 'Minus', ctrlKey: true, shiftKey: true })).toBe('ctrl+shift+-');
    expect(s({ key: '>', code: 'Period', metaKey: true, shiftKey: true })).toBe('shift+meta+.');
    expect(s({ key: '|', code: 'Backslash', metaKey: true, shiftKey: true })).toBe('shift+meta+\\');
    expect(s({ key: '*', code: 'Digit8', metaKey: true, shiftKey: true })).toBe('shift+meta+8');
    expect(s({ key: '¡', code: 'Digit1', metaKey: true, altKey: true })).toBe('alt+meta+1');
  });
  it('takes letters from the printed key on other layouts and from the code otherwise', () => {
    // AZERTY: the key labeled A sits where QWERTY has Q.
    expect(s({ key: 'a', code: 'KeyQ', metaKey: true })).toBe('meta+a');
    expect(s({ key: 'π', code: 'KeyP', altKey: true })).toBe('alt+p');
    expect(s({ key: 'з', code: 'KeyP', metaKey: true })).toBe('meta+p');
    expect(s({ key: 'P', code: 'KeyP', metaKey: true, shiftKey: true })).toBe('shift+meta+p');
  });
  it('ignores modifier-only presses, IME composition and unidentified keys', () => {
    for (const key of ['Meta', 'Shift', 'Control', 'Alt', 'AltGraph', 'CapsLock']) expect(eventToChord(ev({ key, code: '' }))).toBeNull();
    expect(eventToChord(ev({ key: 'a', code: 'KeyA', isComposing: true }))).toBeNull();
    expect(eventToChord(ev({ key: 'Process', code: 'KeyA' }))).toBeNull();
    expect(eventToChord(ev({ key: 'a', code: 'KeyA', keyCode: 229 }))).toBeNull();
  });
  it('reads a dead key by its code', () => {
    expect(s({ key: 'Dead', code: 'KeyE', altKey: true })).toBe('alt+e');
    expect(eventToChord(ev({ key: 'Dead', code: '' }))).toBeNull();
  });
  it('names arrows, space and F-keys', () => {
    expect(s({ key: 'ArrowUp', code: 'ArrowUp', altKey: true })).toBe('alt+up');
    expect(s({ key: ' ', code: 'Space', ctrlKey: true })).toBe('ctrl+space');
    expect(s({ key: 'F12', code: 'F12' })).toBe('f12');
  });
});

describe('when clauses', () => {
  const get = (ctx: Record<string, unknown>) => (k: string) => ctx[k];
  it('parses and evaluates the operators', () => {
    const e = parseWhen("editorTextFocus && !modalOpen || activeViewType == 'canvas'");
    expect(evaluateWhen(e, get({ editorTextFocus: true }))).toBe(true);
    expect(evaluateWhen(e, get({ editorTextFocus: true, modalOpen: true }))).toBe(false);
    expect(evaluateWhen(e, get({ activeViewType: 'canvas' }))).toBe(true);
    expect(evaluateWhen(parseWhen('activeViewType != markdown'), get({ activeViewType: 'graph' }))).toBe(true);
    expect(evaluateWhen(parseWhen('!(a || b)'), get({ b: true }))).toBe(false);
    expect(evaluateWhen(parseWhen('true'), get({}))).toBe(true);
  });
  it('reports syntax errors with a column', () => {
    expect(() => parseWhen('a &&')).toThrow(/at the end/);
    expect(() => parseWhen('a b')).toThrow(/column 3/);
    expect(() => parseWhen("a == 'x")).toThrow(/unterminated/);
    expect(() => parseWhen('(a')).toThrow(/\)/);
    expect(() => parseWhen('')).toThrow();
  });
  it('treats focus contexts as mutually exclusive', () => {
    const p = parseWhen;
    expect(canOverlap(p('editorTextFocus'), p('!editorTextFocus'))).toBe(false);
    expect(canOverlap(p('editorTextFocus'), p('canvasFocus'))).toBe(false);
    expect(canOverlap(p('editorFocus'), p('searchPanelFocus'))).toBe(true);
    expect(canOverlap(p('editorFocus'), p('explorerFocus'))).toBe(false);
    expect(canOverlap(p('editorTextFocus'), undefined)).toBe(true);
    expect(canOverlap(p("activeViewType == 'markdown'"), p("activeViewType == 'canvas'"))).toBe(false);
    expect(canOverlap(p("activeViewType == 'markdown'"), p('editorTextFocus'))).toBe(true);
    expect(canOverlap(p('isMac'), undefined, { isMac: false })).toBe(false);
  });
});

describe('rule resolution', () => {
  const os: OS = 'mac';
  const res = (...layers: KeybindingRule[][]) => resolveRules(layers.map((rules, i) => ({ source: (['default', 'preset', 'user'] as const)[i] ?? 'user', rules })), os);
  it('removes a default with -command, optionally limited to a key or when', () => {
    const d: KeybindingRule[] = [{ key: 'mod+p', command: 'a' }, { key: 'mod+shift+p', command: 'a' }, { key: 'mod+b', command: 'b', when: 'x' }, { key: 'mod+b', command: 'b' }];
    expect(res(d, [], [{ key: 'mod+p', command: '-a' }]).bindings.map((b) => b.key)).toEqual(['shift+meta+p', 'meta+b', 'meta+b']);
    expect(res(d, [], [{ command: '-a' }]).bindings.map((b) => b.command)).toEqual(['b', 'b']);
    expect(res(d, [], [{ key: 'mod+b', command: '-b', when: 'x' }]).bindings.filter((b) => b.command === 'b').map((b) => b.when)).toEqual([undefined]);
  });
  it('applies platform-specific keys and skips rules for other platforms', () => {
    const d: KeybindingRule[] = [{ mac: 'ctrl+-', win: 'alt+left', command: 'back' }, { win: 'ctrl+h', command: 'replace' }];
    expect(resolveRules([{ source: 'default', rules: d }], 'mac').bindings.map((b) => b.key)).toEqual(['ctrl+-']);
    expect(resolveRules([{ source: 'default', rules: d }], 'windows').bindings.map((b) => b.key)).toEqual(['alt+left', 'ctrl+h']);
    expect(resolveRules([{ source: 'default', rules: d }], 'linux').bindings.map((b) => b.key)).toEqual(['alt+left', 'ctrl+h']);
    const removal = resolveRules([{ source: 'default', rules: d }, { source: 'user', rules: [{ win: 'alt+left', command: '-back' }] }], 'mac');
    expect(removal.bindings.map((b) => b.command)).toEqual(['back']);
  });
  it('reports invalid rules without throwing', () => {
    const r = res([], [], [{ key: 'mod+nope', command: 'x' }, { key: 'mod+x', command: 'x', when: 'a &&' }, { command: 'x' } as KeybindingRule, { key: 'mod+y', command: 7 } as unknown as KeybindingRule]);
    expect(r.bindings).toEqual([]);
    expect(r.issues.map((i) => i.index)).toEqual([0, 1, 2, 3]);
    expect(r.issues[0].message).toMatch(/not a key combination/);
  });
});

describe('dispatch', () => {
  const os: OS = 'mac';
  const bindings = (rules: KeybindingRule[]) => indexByFirstChord(resolveRules([{ source: 'default', rules }], os).bindings);
  const ctx = (c: Record<string, unknown>) => (k: string) => c[k];
  it('picks the last matching binding first and honors when', () => {
    const idx = bindings([{ key: 'mod+b', command: 'bold', when: 'editorTextFocus' }, { key: 'mod+b', command: 'sidebar', when: '!editorTextFocus' }, { key: 'mod+b', command: 'user-b' }]);
    const r1 = dispatch(idx, 'meta+b', null, ctx({ editorTextFocus: true }));
    expect(r1.kind === 'run' && r1.bindings.map((b) => b.command)).toEqual(['user-b', 'bold']);
    const r2 = dispatch(idx, 'meta+b', null, ctx({}));
    expect(r2.kind === 'run' && r2.bindings.map((b) => b.command)).toEqual(['user-b', 'sidebar']);
  });
  it('enters a chord when a key starts a two-step binding and completes it', () => {
    const idx = bindings([{ key: 'mod+k', command: 'link' }, { key: 'mod+k mod+s', command: 'keys' }, { key: 'mod+k z', command: 'zen' }]);
    expect(dispatch(idx, 'meta+k', null, ctx({}))).toEqual({ kind: 'pending', prefix: 'meta+k' });
    const done = dispatch(idx, 'z', 'meta+k', ctx({}));
    expect(done.kind === 'run' && done.bindings[0].command).toBe('zen');
    expect(dispatch(idx, 'x', 'meta+k', ctx({}))).toEqual({ kind: 'unmatched-chord', sequence: 'meta+k x' });
  });
  it('does not enter a chord whose bindings are all out of context', () => {
    const idx = bindings([{ key: 'mod+k', command: 'link', when: 'editorTextFocus' }, { key: 'mod+k mod+s', command: 'keys', when: 'canvasFocus' }]);
    const r = dispatch(idx, 'meta+k', null, ctx({ editorTextFocus: true }));
    expect(r.kind === 'run' && r.bindings[0].command).toBe('link');
  });
  it('opens a link with Cmd+K in visual text and preserves chords elsewhere', () => {
    const idx = bindings([...DEFAULT_KEYBINDINGS]);
    const editor = document.createElement('div');
    editor.className = 'cm-editor is-visual-mode';
    const content = editor.appendChild(document.createElement('div'));
    content.className = 'cm-content';
    content.contentEditable = 'true';
    content.dataset.visual = 'true';
    const visual = dispatch(idx, 'meta+k', null, createContext('mac', content));
    expect(visual.kind === 'run' && visual.bindings[0].command).toBe('editor:insert-link');
    editor.classList.remove('is-visual-mode');
    delete content.dataset.visual;
    expect(dispatch(idx, 'meta+k', null, createContext('mac', content))).toEqual({ kind: 'pending', prefix: 'meta+k' });
    editor.classList.add('is-visual-mode');
    content.dataset.visual = 'true';
    expect(dispatch(idx, 'meta+k', null, createContext('mac', document.body))).toEqual({ kind: 'pending', prefix: 'meta+k' });
  });
  it('treats an empty command as disabling the key', () => {
    const idx = bindings([{ key: 'mod+p', command: 'palette' }, { key: 'mod+p', command: '' }]);
    expect(dispatch(idx, 'meta+p', null, ctx({}))).toEqual({ kind: 'disabled' });
  });
});

describe('conflict detection', () => {
  const resolve = (rules: KeybindingRule[], os: OS = 'mac') => resolveRules([{ source: 'default', rules }], os).bindings;
  it('respects when and flags chord prefixes', () => {
    const [bold, sidebar, palette, link, chord] = resolve([
      { key: 'mod+b', command: 'bold', when: 'editorTextFocus' },
      { key: 'mod+b', command: 'sidebar', when: '!editorTextFocus' },
      { key: 'mod+b', command: 'palette' },
      { key: 'mod+k', command: 'link', when: 'editorTextFocus' },
      { key: 'mod+k mod+s', command: 'keys' },
    ]);
    expect(bindingsConflict(bold, sidebar, 'mac')).toBe(false);
    expect(bindingsConflict(bold, palette, 'mac')).toBe(true);
    expect(bindingsConflict(link, chord, 'mac')).toBe(true);
  });
  it('finds no conflicts in the default keymap on any platform', () => {
    for (const os of ['mac', 'windows', 'linux'] as OS[]) {
      const all = resolve([...DEFAULT_KEYBINDINGS], os);
      const pairs = all.flatMap((a) => all.filter((b) => a !== b && bindingsConflict(a, b, os)).map((b) => `${a.key}: ${a.command} / ${b.command}`));
      expect(pairs, os).toEqual([]);
    }
  });
  it('finds no conflicts in the Obsidian preset', () => {
    for (const os of ['mac', 'windows'] as OS[]) {
      const all = resolveRules([{ source: 'default', rules: DEFAULT_KEYBINDINGS }, { source: 'preset', rules: obsidianPresetRules() }], os).bindings;
      const pairs = all.flatMap((a) => all.filter((b) => a !== b && bindingsConflict(a, b, os)).map((b) => `${a.key}: ${a.command} / ${b.command}`));
      expect(pairs, os).toEqual([]);
      expect(all.some((b) => b.chords.length > 1 && b.chords[0] === (os === 'mac' ? 'meta+k' : 'ctrl+k'))).toBe(false);
      const key = (id: string) => all.filter((b) => b.command === id).map((b) => b.key);
      expect(key('command-palette:open')).toEqual([os === 'mac' ? 'meta+p' : 'ctrl+p']);
      expect(key('switcher:open')).toEqual([os === 'mac' ? 'meta+o' : 'ctrl+o']);
      expect(key('app:switch-vault')).toEqual([]);
      expect(key('editor:insert-link')).toEqual([os === 'mac' ? 'meta+k' : 'ctrl+k']);
      expect(key('graph:open')).toEqual([os === 'mac' ? 'meta+g' : 'ctrl+g']);
    }
  });
  it('binds no macOS-reserved key by default', () => {
    const keys = resolve([...DEFAULT_KEYBINDINGS], 'mac').map((b) => b.key);
    for (const k of ['meta+tab', 'shift+meta+tab', 'meta+h', 'alt+meta+h', 'meta+m', 'meta+q', 'meta+space']) expect(keys).not.toContain(k);
  });
});

describe('the default table', () => {
  it('parses every rule on every platform', () => {
    for (const os of ['mac', 'windows', 'linux'] as OS[]) expect(resolveRules([{ source: 'default', rules: DEFAULT_KEYBINDINGS }], os).issues).toEqual([]);
  });
  it('has the headline VS Code keys', () => {
    const mac = resolveRules([{ source: 'default', rules: DEFAULT_KEYBINDINGS }], 'mac').bindings;
    const key = (id: string) => mac.filter((b) => b.command === id).map((b) => b.key);
    expect(key('command-palette:open')).toEqual(['shift+meta+p', 'f1']);
    expect(key('switcher:open')).toEqual(['meta+o', 'meta+p']);
    expect(key('app:switch-vault')).toEqual(['meta+k meta+o']);
    expect(key('app:open-hotkeys')).toEqual(['meta+k meta+s']);
    expect(key('app:toggle-left-sidebar')).toEqual(['meta+b', 'meta+k meta+b']);
    expect(key('workspace:next-tab')).toEqual(['ctrl+tab', 'alt+meta+right']);
  });
  it('binds find-next and find-previous in reading view, where no CodeMirror editor has focus', () => {
    const find = (os: OS, cmd: string) => resolveRules([{ source: 'default', rules: DEFAULT_KEYBINDINGS }], os).bindings.filter((b) => b.command === cmd);
    const get = (c: Record<string, unknown>) => (k: string) => c[k];
    for (const [os, next, prev] of [['mac', 'meta+g', 'shift+meta+g'], ['windows', 'f3', 'shift+f3'], ['linux', 'f3', 'shift+f3']] as [OS, string, string][]) {
      for (const [cmd, key] of [['editor:find-next', next], ['editor:find-previous', prev]]) {
        const [b] = find(os, cmd);
        expect(b.key).toBe(key);
        const when = parseWhen(b.when!);
        expect(evaluateWhen(when, get({ activeViewType: 'markdown' }))).toBe(true);
        expect(evaluateWhen(when, get({ editorFocus: true, activeViewType: 'canvas' }))).toBe(true);
        expect(evaluateWhen(when, get({ activeViewType: 'graph' }))).toBe(false);
      }
    }
  });
  it('assigns categories', () => {
    expect(categoryOf('editor:find-next')).toBe('Search');
    expect(categoryOf('editor:toggle-bold')).toBe('Editor');
    expect(categoryOf('workspace:close')).toBe('Tabs and panes');
    expect(categoryOf('daily-notes:open-today')).toBe('Notes workflow');
    expect(categoryOf('my-plugin:do')).toBe('Plugins');
  });
});

describe('keybindings.json', () => {
  it('accepts comments and trailing commas', () => {
    const text = `// header\n[\n  { "key": "mod+k mod+k", "command": "editor:insert-link", /* inline */ "when": "editorTextFocus", },\n  // removal\n  { "key": "mod+p", "command": "-command-palette:open" },\n]\n`;
    const r = parseKeybindingsJson(text);
    expect(r.ok && r.rules).toEqual([
      { key: 'mod+k mod+k', command: 'editor:insert-link', when: 'editorTextFocus' },
      { key: 'mod+p', command: '-command-palette:open' },
    ]);
    expect(stripJsonc('["a//b", "c,]"]')).toBe('["a//b", "c,]"]');
  });
  it('reports a parse error with its line and keeps going on bad entries', () => {
    const bad = parseKeybindingsJson('[\n  { "key": "mod+p" "command": "x" }\n]');
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.line).toBe(2);
    const partial = parseKeybindingsJson('[1, { "key": 2, "command": "x" }, { "key": "mod+p", "command": "x" }]');
    expect(partial.ok && partial.rules.length).toBe(1);
    expect(partial.ok && partial.problems.length).toBe(2);
    expect(parseKeybindingsJson('{}').ok).toBe(false);
    expect(parseKeybindingsJson('').ok).toBe(true);
  });
  it('round-trips through the serializer', () => {
    const rules: KeybindingRule[] = [{ key: 'mod+,', command: 'a', when: "x == 'y'" }, { command: '-b' }, { key: 'mod+shift+\\', command: 'c' }];
    const r = parseKeybindingsJson(serializeKeybindings(rules));
    expect(r.ok && r.rules).toEqual(rules);
  });
  it('migrates settings.hotkeys', () => {
    expect(legacyHotkeysToRules({ 'editor:toggle-bold': ['Mod+Shift+B', 'Ctrl+Alt+B'], 'switcher:open': [] }, 'mac')).toEqual([
      { command: '-editor:toggle-bold' },
      { key: 'mod+shift+b', command: 'editor:toggle-bold' },
      { key: 'ctrl+alt+b', command: 'editor:toggle-bold' },
      { command: '-switcher:open' },
    ]);
  });
});

describe('CommandRegistry keydown handling', () => {
  const key = (init: KeyboardEventInit & { key: string; code: string }, target: EventTarget = document.body) => {
    const e = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init });
    Object.defineProperty(e, 'target', { value: target });
    return e;
  };
  const setup = (rules: KeybindingRule[]) => {
    const reg = new CommandRegistry({ os: 'mac', defaults: rules });
    const ran: string[] = [];
    for (const id of new Set(rules.map((r) => r.command))) reg.register({ id, name: id, run: () => void ran.push(id) });
    return { reg, ran };
  };
  it('runs a two-step chord, shows the pending state and cancels on Escape', () => {
    const { reg, ran } = setup([{ key: 'mod+k mod+s', command: 'keys' }, { key: 'mod+k z', command: 'zen' }]);
    const states: unknown[] = [];
    reg.on('chord', (s) => states.push(s));
    const first = key({ key: 'k', code: 'KeyK', metaKey: true });
    expect(reg.handleKeydown(first)).toBe(true);
    expect(first.defaultPrevented).toBe(true);
    expect(reg.pendingChord()).toBe('meta+k');
    // The Meta keydown between the two steps is ignored.
    expect(reg.handleKeydown(key({ key: 'Meta', code: 'MetaLeft', metaKey: true }))).toBe(false);
    expect(reg.handleKeydown(key({ key: 's', code: 'KeyS', metaKey: true }))).toBe(true);
    expect(ran).toEqual(['keys']);
    expect(reg.handleKeydown(key({ key: 'k', code: 'KeyK', metaKey: true }))).toBe(true);
    expect(reg.handleKeydown(key({ key: 'Escape', code: 'Escape' }))).toBe(true);
    expect(reg.pendingChord()).toBeNull();
    expect(ran).toEqual(['keys']);
    expect((states[0] as { message: string }).message).toContain('⌘K');
  });
  it('takes the second step of a chord inside a text field', () => {
    const { reg, ran } = setup([{ key: 'mod+k z', command: 'zen' }]);
    const input = document.createElement('textarea');
    document.body.appendChild(input);
    reg.handleKeydown(key({ key: 'k', code: 'KeyK', metaKey: true }, input));
    const z = key({ key: 'z', code: 'KeyZ' }, input);
    expect(reg.handleKeydown(z)).toBe(true);
    expect(z.defaultPrevented).toBe(true);
    expect(ran).toEqual(['zen']);
    input.remove();
  });
  it('reports a chord that matches nothing and swallows its second key', () => {
    const { reg, ran } = setup([{ key: 'mod+k z', command: 'zen' }]);
    const states: ({ failed?: boolean } | null)[] = [];
    reg.on('chord', (s) => states.push(s));
    reg.handleKeydown(key({ key: 'k', code: 'KeyK', metaKey: true }));
    const x = key({ key: 'x', code: 'KeyX' });
    expect(reg.handleKeydown(x)).toBe(true);
    expect(x.defaultPrevented).toBe(true);
    expect(ran).toEqual([]);
    expect(states.at(-1)?.failed).toBe(true);
  });
  it('times a pending chord out', () => {
    vi.useFakeTimers();
    const { reg } = setup([{ key: 'mod+k z', command: 'zen' }]);
    reg.handleKeydown(key({ key: 'k', code: 'KeyK', metaKey: true }));
    vi.advanceTimersByTime(6000);
    expect(reg.pendingChord()).toBeNull();
    vi.useRealTimers();
  });
  it('leaves plain typing in text fields alone, for every printable key', () => {
    const { reg } = setup([
      { key: '=', command: 'zoom' }, { key: 'shift+1', command: 'fit' }, { key: 'a', command: 'a' }, { key: 'enter', command: 'edit' },
    ]);
    const input = document.createElement('input');
    document.body.appendChild(input);
    const printable = 'abcdefghijklmnopqrstuvwxyz0123456789`-=[]\\;\',./';
    const codes: Record<string, string> = { '`': 'Backquote', '-': 'Minus', '=': 'Equal', '[': 'BracketLeft', ']': 'BracketRight', '\\': 'Backslash', ';': 'Semicolon', "'": 'Quote', ',': 'Comma', '.': 'Period', '/': 'Slash' };
    for (const ch of printable) {
      const code = /[a-z]/.test(ch) ? `Key${ch.toUpperCase()}` : /\d/.test(ch) ? `Digit${ch}` : codes[ch];
      for (const shiftKey of [false, true]) {
        const e = key({ key: ch, code, shiftKey }, input);
        expect(reg.handleKeydown(e), `${ch} shift=${shiftKey}`).toBe(false);
        expect(e.defaultPrevented).toBe(false);
      }
    }
    // A dead key and an AltGr character stay with the field too.
    expect(reg.handleKeydown(key({ key: 'Dead', code: 'BracketLeft' }, input))).toBe(false);
    input.remove();
  });
  it('runs modifier-free bindings outside text fields', () => {
    const { reg, ran } = setup([{ key: 'shift+1', command: 'fit' }]);
    expect(reg.handleKeydown(key({ key: '!', code: 'Digit1', shiftKey: true }))).toBe(true);
    expect(ran).toEqual(['fit']);
  });
  it('falls back to an earlier binding when the winning command declines', () => {
    const reg = new CommandRegistry({ os: 'mac', defaults: [{ key: 'f2', command: 'a' }, { key: 'f2', command: 'b' }] });
    const ran: string[] = [];
    reg.register({ id: 'a', name: 'a', run: () => void ran.push('a') });
    reg.register({ id: 'b', name: 'b', check: () => false });
    expect(reg.handleKeydown(key({ key: 'F2', code: 'F2' }))).toBe(true);
    expect(ran).toEqual(['a']);
  });
  it('lets user rules override defaults and removes them with -command', () => {
    const { reg, ran } = setup([{ key: 'mod+p', command: 'palette' }, { key: 'mod+o', command: 'switcher' }]);
    reg.setUserRules([{ key: 'mod+p', command: 'switcher' }, { key: 'mod+o', command: '-switcher' }]);
    reg.handleKeydown(key({ key: 'p', code: 'KeyP', metaKey: true }));
    expect(ran).toEqual(['switcher']);
    expect(reg.handleKeydown(key({ key: 'o', code: 'KeyO', metaKey: true }))).toBe(false);
    expect(reg.keybindingsFor('switcher').map((b) => [b.key, b.source])).toEqual([['meta+p', 'user']]);
  });
  it('dispatches both note shortcuts and the vault chord from the default keymap', () => {
    const { reg, ran } = setup([...DEFAULT_KEYBINDINGS]);
    let visual = false;
    reg.setContextProvider(() => (name) => name === 'visualEditorTextFocus' && visual);
    const press = (letter: string) => reg.handleKeydown(key({ key: letter, code: `Key${letter.toUpperCase()}`, metaKey: true }));
    expect(reg.keybindingsFor('switcher:open').map((b) => reg.label(b.key))).toEqual(['⌘O', '⌘P']);
    expect(reg.keyLabel('app:switch-vault')).toBe('⌘K ⌘O');
    press('o');
    press('p');
    press('k');
    expect(reg.pendingChord()).toBe('meta+k');
    press('o');
    expect(reg.pendingChord()).toBeNull();
    visual = true;
    press('k');
    expect(reg.pendingChord()).toBeNull();
    press('o');
    expect(ran).toEqual(['switcher:open', 'switcher:open', 'app:switch-vault', 'editor:insert-link', 'switcher:open']);
  });
  it('preserves saved user bindings and the scope of saved removals', () => {
    const { reg, ran } = setup([...DEFAULT_KEYBINDINGS]);
    const app = { commands: reg } as App;
    expect(menuKeymap(app)).toMatchObject({ 'switcher:open': 'Cmd+O', 'app:switch-vault': null });
    const saved = parseKeybindingsJson(`[
      { "key": "mod+o", "command": "-app:switch-vault" },
      { "key": "mod+o", "command": "app:switch-vault" },
      { "command": "-switcher:open" },
      { "key": "mod+j", "command": "switcher:open" }
    ]`);
    if (!saved.ok) throw new Error(saved.error);
    reg.setUserRules(saved.rules);
    expect(reg.keybindingsFor('app:switch-vault').map((b) => [b.key, b.source])).toEqual([
      ['meta+k meta+o', 'default'],
      ['meta+o', 'user'],
    ]);
    expect(reg.keybindingsFor('switcher:open').map((b) => [b.key, b.source])).toEqual([['meta+j', 'user']]);
    expect(menuKeymap(app)).toMatchObject({ 'switcher:open': 'Cmd+J', 'app:switch-vault': 'Cmd+O' });
    reg.setUserRules([{ key: 'mod+o', command: 'app:switch-vault' }, { key: 'mod+p', command: '-switcher:open' }]);
    expect(reg.keybindingsFor('switcher:open').map((b) => b.key)).toEqual(['meta+o']);
    expect(reg.handleKeydown(key({ key: 'o', code: 'KeyO', metaKey: true }))).toBe(true);
    expect(ran).toEqual(['app:switch-vault']);
  });
  it('only runs bindings that mention modalOpen while a modal is open', () => {
    const reg = new CommandRegistry({ os: 'mac', defaults: [{ key: 'mod+p', command: 'a' }, { key: 'mod+j', command: 'b', when: 'modalOpen' }] });
    const ran: string[] = [];
    reg.register({ id: 'a', name: 'a', run: () => void ran.push('a') });
    reg.register({ id: 'b', name: 'b', run: () => void ran.push('b') });
    reg.setContextProvider(() => (k) => k === 'modalOpen');
    expect(reg.handleKeydown(key({ key: 'p', code: 'KeyP', metaKey: true }))).toBe(false);
    expect(reg.handleKeydown(key({ key: 'j', code: 'KeyJ', metaKey: true }))).toBe(true);
    expect(ran).toEqual(['b']);
  });
  it('routes keys to a capture handler before any binding', () => {
    const { reg, ran } = setup([{ key: 'mod+w', command: 'close' }]);
    const seen: string[] = [];
    const stop = reg.captureKeys((e) => void seen.push(e.key));
    const e = key({ key: 'w', code: 'KeyW', metaKey: true });
    expect(reg.handleKeydown(e)).toBe(true);
    expect(e.defaultPrevented).toBe(true);
    stop();
    reg.handleKeydown(key({ key: 'w', code: 'KeyW', metaKey: true }));
    expect(seen).toEqual(['w']);
    expect(ran).toEqual(['close']);
  });
  it('uses registration hotkeys only for plugin commands', () => {
    const reg = new CommandRegistry({ os: 'mac', defaults: [] });
    reg.register({ id: 'editor:toggle-bold', name: 'b', hotkeys: [{ modifiers: ['Mod'], key: 'b' }] });
    reg.register({ id: 'my-plugin:go', name: 'go', hotkeys: [{ modifiers: ['Mod', 'Shift'], key: 'g' }] });
    expect(reg.resolved().map((b) => [b.command, b.key, b.source])).toEqual([['my-plugin:go', 'shift+meta+g', 'extension']]);
    expect(reg.keyLabel('my-plugin:go')).toBe('⇧⌘G');
    expect(reg.hotkeysFor('my-plugin:go')).toEqual([{ modifiers: ['Mod', 'Shift'], key: 'G' }]);
  });
  it('lets a command keep the default action of its key', () => {
    const reg = new CommandRegistry({ os: 'mac', defaults: [{ key: 'mod+alt+shift+v', command: 'paste' }] });
    reg.register({ id: 'paste', name: 'paste', allowDefault: true, run: () => {} });
    const e = key({ key: 'v', code: 'KeyV', metaKey: true, altKey: true, shiftKey: true });
    expect(reg.handleKeydown(e)).toBe(true);
    expect(e.defaultPrevented).toBe(false);
  });
});
