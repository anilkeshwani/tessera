// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { DEFAULT_KEYBINDINGS } from '@/core/keybindings/defaults';
import { dispatch, indexByFirstChord, resolveRules } from '@/core/keybindings/engine';
import { chordToString, eventToChord } from '@/core/keybindings/keys';
import { createContext } from '@/core/keybindings/context';

const idx = indexByFirstChord(resolveRules([{ source: 'default', rules: [...DEFAULT_KEYBINDINGS] }], 'mac').bindings);

function leaf(type: string) {
  const content = document.createElement('div');
  content.className = 'ws-leaf-content';
  content.dataset.type = type;
  const viewport = content.appendChild(document.createElement('div'));
  viewport.tabIndex = 0;
  const textarea = content.appendChild(document.createElement('textarea'));
  return { viewport, textarea };
}

function commandsFor(target: Element, e: { key: string; code: string; shiftKey?: boolean; metaKey?: boolean }, activeViewType?: string): string[] {
  const c = eventToChord({ ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, ...e });
  const r = dispatch(idx, chordToString(c!), null, createContext('mac', target, { activeViewType: () => activeViewType ?? null }));
  return r.kind === 'run' ? r.bindings.map((b) => b.command) : [];
}

describe('canvas keys', () => {
  const canvas = leaf('canvas');
  const note = leaf('markdown');

  it('fire only while a canvas has focus', () => {
    expect(commandsFor(canvas.viewport, { key: 'z', code: 'KeyZ', metaKey: true })).toEqual(['canvas:undo']);
    expect(commandsFor(note.viewport, { key: 'z', code: 'KeyZ', metaKey: true })).toEqual([]);
    expect(commandsFor(canvas.viewport, { key: 'Escape', code: 'Escape' })).toContain('canvas:clear-selection');
    expect(commandsFor(note.viewport, { key: 'Escape', code: 'Escape' })).not.toContain('canvas:clear-selection');
  });

  it('leave text inside a canvas card alone', () => {
    expect(commandsFor(canvas.textarea, { key: 'a', code: 'KeyA', metaKey: true })).toEqual([]);
    expect(commandsFor(canvas.textarea, { key: 'Backspace', code: 'Backspace' })).toEqual([]);
  });

  it('keep the former default keys', () => {
    const v = canvas.viewport;
    expect(commandsFor(v, { key: 'z', code: 'KeyZ', metaKey: true, shiftKey: true })).toEqual(['canvas:redo']);
    expect(commandsFor(v, { key: 'y', code: 'KeyY', metaKey: true })).toEqual(['canvas:redo']);
    expect(commandsFor(v, { key: 'a', code: 'KeyA', metaKey: true })).toEqual(['canvas:select-all']);
    expect(commandsFor(v, { key: 'd', code: 'KeyD', metaKey: true })).toEqual(['canvas:duplicate']);
    expect(commandsFor(v, { key: 'g', code: 'KeyG', metaKey: true })).toEqual(['canvas:group']);
    expect(commandsFor(v, { key: 'Delete', code: 'Delete' })).toEqual(['canvas:delete']);
    expect(commandsFor(v, { key: 'Backspace', code: 'Backspace' })).toEqual(['canvas:delete']);
    expect(commandsFor(v, { key: '!', code: 'Digit1', shiftKey: true })).toEqual(['canvas:zoom-to-fit']);
    expect(commandsFor(v, { key: '@', code: 'Digit2', shiftKey: true })).toEqual(['canvas:zoom-to-selection']);
    expect(commandsFor(v, { key: '=', code: 'Equal' })).toEqual(['canvas:zoom-in']);
    expect(commandsFor(v, { key: '+', code: 'Equal', shiftKey: true })).toEqual(['canvas:zoom-in']);
    expect(commandsFor(v, { key: '-', code: 'Minus' })).toEqual(['canvas:zoom-out']);
  });

  it('group in a focused canvas whose split is not the active leaf', () => {
    const g = { key: 'g', code: 'KeyG', metaKey: true };
    expect(commandsFor(canvas.viewport, g, 'markdown')).toEqual(['canvas:group']);
    expect(commandsFor(note.viewport, g, 'markdown')).toEqual(['editor:find-next']);
  });
});
