import { describe, expect, it, vi } from 'vitest';
import type { App } from '../../src/core/app';
import { exportDefaults, loadExportPrefs, saveExportPrefs } from '../../src/features/diagrams/exportPrefs';

function settings(initial: unknown) {
  let stored = initial;
  const setData = vi.fn((_key: string, value: unknown) => { stored = value; });
  const app = { settings: { data: () => stored, setData } } as unknown as Pick<App, 'settings'>;
  return { app, setData };
}

describe('diagram export preferences', () => {
  it('starts with no last export and the print defaults', () => {
    const { app } = settings(null);
    expect(loadExportPrefs(app)).toEqual({
      format: undefined, formats: {},
      print: { scope: 'all', fit: true, scale: 1, paper: 'setup', landscape: false, background: true, theme: 'light' },
    });
  });

  it('validates fields independently and drops unsupported formats', () => {
    const { app } = settings({
      format: 'gif',
      formats: {
        png: { scope: 'all', scale: 3, transparent: true, embed: 'false' },
        jpeg: { scope: 'selection', scale: '4', quality: 101, dark: true },
        html: { scope: 'page', quality: 60 },
        pdf: { scope: 'all', scale: 4 },
        svg: [],
        gif: { quality: 80 },
      },
      print: { scope: 'selection', fit: false, scale: Infinity, paper: 'letter', landscape: true, background: 0, theme: 'auto' },
    });
    expect(loadExportPrefs(app)).toEqual({
      format: undefined,
      formats: {
        png: { ...exportDefaults('png'), scale: 3, transparent: true },
        jpeg: { ...exportDefaults('jpeg'), scope: 'selection', dark: true },
        html: { ...exportDefaults('html'), quality: 60 },
        pdf: { ...exportDefaults('pdf'), scope: 'all', scale: 4 },
      },
      print: { scope: 'selection', fit: false, scale: 1, paper: 'letter', landscape: true, background: true, theme: 'light' },
    });
  });

  it('round-trips per-format options and print choices under one key', () => {
    const { app, setData } = settings(undefined);
    const previous = loadExportPrefs(app);
    const prefs = {
      format: 'webp' as const,
      formats: { svg: { ...exportDefaults('svg'), embed: false }, webp: { ...exportDefaults('webp'), quality: 75, transparent: true } },
      print: { ...previous.print, scale: 1.25, fit: false, theme: 'dark' as const },
    };
    saveExportPrefs(app, prefs);
    expect(setData).toHaveBeenCalledWith('diagrams:export', prefs);
    expect(loadExportPrefs(app)).toEqual(prefs);
  });
});
