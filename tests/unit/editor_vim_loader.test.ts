import { describe, expect, it, vi } from 'vitest';
import { createVimLoader, formatVimStatus, vimAppliesTo, type VimBackend } from '../../src/editor/vim/vimLoader';
import { DEFAULT_SETTINGS } from '../../src/core/settings';

describe('vim loader', () => {
  it('is off by default', () => {
    expect(DEFAULT_SETTINGS.editor.vimMode).toBe(false);
  });

  it('imports nothing until load is called, then imports once', async () => {
    const backend: VimBackend = { extension: () => [] };
    const importer = vi.fn(async () => backend);
    const loader = createVimLoader(importer);
    expect(importer).not.toHaveBeenCalled();
    expect(loader.loaded()).toBe(false);
    const [a, b] = await Promise.all([loader.load(), loader.load()]);
    expect(importer).toHaveBeenCalledTimes(1);
    expect(a).toEqual({ status: 'ready', backend });
    expect(b).toBe(a);
  });

  it('reports the bundled backend as unavailable', async () => {
    const r = await createVimLoader().load();
    expect(r.status).toBe('unavailable');
    if (r.status === 'unavailable') expect(r.reason).toMatch(/not installed/);
  });

  it('applies to note editors only', () => {
    expect(['live', 'source', 'embed'].every((s) => vimAppliesTo(s as never))).toBe(true);
    expect(['visual', 'table-cell', 'single-line'].some((s) => vimAppliesTo(s as never))).toBe(false);
  });

  it('formats the status bar mode', () => {
    expect(formatVimStatus({ mode: 'normal' })).toBe('NORMAL');
    expect(formatVimStatus({ mode: 'insert' })).toBe('INSERT');
    expect(formatVimStatus({ mode: 'visual', subMode: 'linewise' })).toBe('VISUAL LINE');
    expect(formatVimStatus({ mode: 'visual', subMode: 'blockwise' })).toBe('VISUAL BLOCK');
    expect(formatVimStatus({ mode: 'normal' }, ' d2 ')).toBe('NORMAL d2');
  });
});
