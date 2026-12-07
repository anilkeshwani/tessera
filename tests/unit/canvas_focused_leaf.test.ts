// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';

const captured: { ctx?: { controllers: Map<string, unknown> } } = {};
vi.mock('solid-js', async (orig) => ({
  ...(await orig<typeof import('solid-js')>()),
  createComponent: (_c: unknown, props: { ctx: { controllers: Map<string, unknown> } }) => {
    captured.ctx = props.ctx;
    return null;
  },
}));

const { canvasFeature } = await import('@/features/canvas/index');

describe('canvas key commands', () => {
  it('act on the canvas that has focus, not the active leaf', () => {
    const commands = new Map<string, { check: (checking: boolean) => boolean }>();
    let view: { component: (p: { leaf: unknown }) => unknown } | undefined;
    const app = {
      workspace: {
        activeLeaf: () => ({ id: 'a', viewState: () => ({ type: 'canvas' }) }),
        registerView: (v: typeof view) => ((view = v), () => {}),
      },
      commands: { register: (c: { id: string; check: (checking: boolean) => boolean }) => (commands.set(c.id, c), () => {}) },
    };
    canvasFeature.setup(app as never);
    view!.component({ leaf: {} });
    const a = { deleteSelection: vi.fn() };
    const b = { deleteSelection: vi.fn() };
    captured.ctx!.controllers.set('a', a);
    captured.ctx!.controllers.set('b', b);

    const host = document.body.appendChild(document.createElement('div'));
    host.className = 'ws-leaf-content';
    host.dataset.type = 'canvas';
    host.dataset.leaf = 'b';
    const viewport = host.appendChild(document.createElement('div'));
    viewport.tabIndex = 0;
    viewport.focus();

    commands.get('canvas:delete')!.check(false);
    expect(b.deleteSelection).toHaveBeenCalledOnce();
    expect(a.deleteSelection).not.toHaveBeenCalled();
  });
});
