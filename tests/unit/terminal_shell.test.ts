// @vitest-environment happy-dom
import { describe, expect, test } from 'vitest';
import { resolveShell, type ShellInputs } from '../../electron/terminal/shell';
import { CommandRegistry } from '@/core/commands';
import { DEFAULT_KEYBINDINGS } from '@/core/keybindings/defaults';
import { macLineKey } from '@/features/terminal/keys';

const inputs = (over: Partial<ShellInputs> = {}): ShellInputs => ({
  platform: 'darwin', env: { SHELL: '/opt/homebrew/bin/fish', PATH: '/usr/bin' }, home: '/Users/me', vaultRoot: '/Users/me/notes',
  isDirectory: () => true, locale: 'en-GB', version: '1.2.3', ...over,
});

describe('resolveShell', () => {
  test('runs the login shell in the vault with a terminal environment', () => {
    const s = resolveShell(inputs());
    expect(s).toMatchObject({ file: '/opt/homebrew/bin/fish', args: ['-l'], cwd: '/Users/me/notes' });
    expect(s.env).toMatchObject({ PATH: '/usr/bin', TERM: 'xterm-256color', COLORTERM: 'truecolor', TERM_PROGRAM: 'Tessera', TERM_PROGRAM_VERSION: '1.2.3', LANG: 'en_GB.UTF-8' });
  });

  test('falls back to the account shell, then to zsh', () => {
    expect(resolveShell(inputs({ env: {}, userShell: '/bin/bash' })).file).toBe('/bin/bash');
    expect(resolveShell(inputs({ env: { SHELL: 'relative' }, userShell: null })).file).toBe('/bin/zsh');
  });

  test('starts in the home folder for a remote or missing vault folder', () => {
    expect(resolveShell(inputs({ vaultRoot: null })).cwd).toBe('/Users/me');
    expect(resolveShell(inputs({ isDirectory: () => false })).cwd).toBe('/Users/me');
  });

  test('keeps the locale the user set and drops Electron switches', () => {
    const { env } = resolveShell(inputs({ env: { LC_ALL: 'de_DE.UTF-8', ELECTRON_RUN_AS_NODE: '1', ELECTRON_MIRROR: 'x' } }));
    expect(env.LANG).toBeUndefined();
    expect(env.ELECTRON_RUN_AS_NODE).toBeUndefined();
    expect(env.ELECTRON_MIRROR).toBe('x');
  });
});

test('macLineKey maps line movement and leaves other keys alone', () => {
  const key = (key: string, mods: object = {}) => macLineKey({ key, metaKey: false, altKey: false, ctrlKey: false, shiftKey: false, ...mods });
  expect(key('ArrowLeft', { metaKey: true })).toBe('\x01');
  expect(key('Backspace', { metaKey: true })).toBe('\x15');
  expect(key('ArrowRight', { altKey: true })).toBe('\x1bf');
  expect(key('ArrowLeft')).toBeNull();
});

describe('keys while the terminal has focus', () => {
  const run = (event: Partial<KeyboardEvent>, terminalFocus = true) => {
    const commands = new CommandRegistry({ os: 'mac', defaults: DEFAULT_KEYBINDINGS });
    const ran: string[] = [];
    for (const id of new Set(DEFAULT_KEYBINDINGS.map((b) => b.command))) commands.register({ id, name: id, run: () => void ran.push(id) });
    commands.setContextProvider(() => (k) => (k === 'terminalFocus' ? terminalFocus : k === 'activeViewType' ? 'markdown' : false));
    const e = { key: '', code: '', ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, target: null, preventDefault() {}, stopPropagation() {}, ...event };
    commands.handleKeydown(e as unknown as KeyboardEvent);
    commands.cancelChord();
    return ran;
  };
  const g = { key: 'g', code: 'KeyG', ctrlKey: true };

  test('Ctrl keys reach the shell', () => {
    expect(run(g)).toEqual([]);
    expect(run(g, false)).toEqual(['editor:go-to-line']);
  });
  test('Ctrl+` toggles from anywhere', () => {
    const tick = { key: '`', code: 'Backquote', ctrlKey: true };
    expect(run(tick)).toEqual(['terminal:toggle']);
    expect(run(tick, false)).toEqual(['terminal:toggle']);
  });
  test('Cmd+K clears, Cmd+W kills and other Cmd keys still run', () => {
    expect(run({ key: 'k', code: 'KeyK', metaKey: true })).toEqual(['terminal:clear']);
    expect(run({ key: 'w', code: 'KeyW', metaKey: true })).toEqual(['terminal:kill']);
    expect(run({ key: 'p', code: 'KeyP', metaKey: true })).toEqual(['switcher:open']);
  });
});
