import { describe, expect, it, vi } from 'vitest';
import type { App } from '@/core/app';
import { loadViewSettings, saveViewSettings } from '@/features/diagrams/viewSettings';

function fakeApp(initial?: unknown) {
  const data = new Map<string, unknown>();
  if (initial !== undefined) data.set('diagrams:view', initial);
  const setData = vi.fn((key: string, value: unknown) => data.set(key, value));
  const app = { settings: { data: (key: string, fallback: unknown) => data.get(key) ?? fallback, setData } };
  return { app: app as unknown as Pick<App, 'settings'>, setData };
}

describe('diagram view settings', () => {
  it('uses editor defaults for missing settings', () => {
    const { app, setData } = fakeApp();
    expect(loadViewSettings(app)).toEqual({
      units: 'px',
      zoomWheel: false,
      animations: true,
      guides: true,
      connectionArrows: true,
      connectionPoints: true,
      tooltips: true,
      ruler: false,
      gridColor: null,
    });
    expect(setData).not.toHaveBeenCalled();
  });

  it('recovers valid fields from a hand-edited settings file', () => {
    const { app } = fakeApp({ units: 'yards', guides: false, ruler: 1, animations: 'false', gridColor: 'url(https://example.com)', extra: true });
    const settings = loadViewSettings(app);
    expect(settings).toMatchObject({ units: 'px', guides: false, ruler: false, animations: true, gridColor: null });
    expect(settings).not.toHaveProperty('extra');
  });

  it('ignores a value from an older file with the wrong shape', () => {
    const { app } = fakeApp('off');
    expect(loadViewSettings(app)).toEqual(loadViewSettings(fakeApp().app));
  });

  it('validates and merges updates before saving them', () => {
    const { app, setData } = fakeApp({ units: 'mm', tooltips: false });
    const patch = { guides: false, gridColor: 'light-dark(#abc, #123456)' };
    const saved = saveViewSettings(app, patch);
    expect(saved).toMatchObject({ ...patch, units: 'mm', tooltips: false });
    expect(setData).toHaveBeenCalledWith('diagrams:view', saved);
    expect(loadViewSettings(app)).toEqual(saved);
    expect(saveViewSettings(app, { gridColor: '#123456;' })).toEqual(saved);
    expect(saveViewSettings(app, { gridColor: null }).gridColor).toBeNull();
  });
});
