import { describe, expect, it, vi } from 'vitest';
import type { App } from '@/core/app';
import { loadPaneState } from '@/features/graph/settings';
import { GraphSettingsHub, type GraphSurfaceHandle } from '@/features/graph/settingsHub';

function fakeApp(mobile = false) {
  let data: unknown = {};
  const reveal = vi.fn();
  const app = {
    settings: { data: () => data, setData: (_k: string, v: unknown) => (data = v) },
    workspace: { revealPane: reveal, isMobile: () => mobile },
  } as unknown as App;
  return { app, reveal };
}

const handle = (id: string, mode: 'global' | 'local' = 'global') => ({ id, mode, label: () => id }) as unknown as GraphSurfaceHandle;

describe('GraphSettingsHub', () => {
  it('follows the surface activated last and falls back when it closes', () => {
    const hub = new GraphSettingsHub(fakeApp().app);
    const a = handle('a');
    const b = handle('b', 'local');
    const offA = hub.register(a);
    const offB = hub.register(b);
    expect(hub.current()?.id).toBe('b');
    hub.activate('a');
    expect(hub.current()?.id).toBe('a');
    offA();
    expect(hub.current()?.id).toBe('b');
    offB();
    expect(hub.current()).toBeNull();
  });

  it('reveals the pane on the first graph only, and never on phones', () => {
    const { app, reveal } = fakeApp();
    const hub = new GraphSettingsHub(app);
    hub.noteGraphOpened();
    hub.noteGraphOpened();
    expect(reveal).toHaveBeenCalledTimes(1);
    expect(loadPaneState(app).revealed).toBe(true);
    const phone = fakeApp(true);
    new GraphSettingsHub(phone.app).noteGraphOpened();
    expect(phone.reveal).not.toHaveBeenCalled();
  });

  it('remembers collapsed sections', () => {
    const { app } = fakeApp();
    const hub = new GraphSettingsHub(app);
    expect(hub.isCollapsed('groups')).toBe(true);
    hub.toggleSection('groups');
    expect(hub.isCollapsed('groups')).toBe(false);
    hub.dispose();
    expect(loadPaneState(app).collapsed.groups).toBe(false);
  });
});
