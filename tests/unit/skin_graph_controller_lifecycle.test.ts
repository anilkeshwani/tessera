// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { App } from '@/core/app';
import { MemoryFS } from '@/core/fs/memory';
import { SettingsStore } from '@/core/settings';
import { applyLayout, defaultLayout, mergeLayout } from '@/core/skin/layout';
import { Vault } from '@/core/vault';
import { GraphController } from '@/features/graph/controller';
import type { LayoutMosaic, LayoutTick } from '@/features/graph/layoutCore';
import type { GraphModel } from '@/features/graph/model';
import type { GraphTheme, Rgba } from '@/features/graph/render/types';
import { pinGlaze, releaseFolderColors, useFolderColors } from '@/features/skin/panes/folderColorState';

const mocks = vi.hoisted(() => ({
  send: vi.fn(),
  setNodeStyle: vi.fn(),
  tick: null as ((tick: LayoutTick | LayoutMosaic) => void) | null,
}));

vi.mock('@/features/graph/layoutClient', () => ({
  createLayoutClient: async (tick: typeof mocks.tick) => {
    mocks.tick = tick;
    return { send: mocks.send, dispose: vi.fn(), inWorker: true };
  },
}));
vi.mock('@/features/graph/render/canvas2d', () => ({
  Canvas2DRenderer: class {
    kind = 'canvas2d';
    resize() {}
    setTopology() {}
    setNodeStyle = mocks.setNodeStyle;
    setLinkPalette() {}
    setFlags() {}
    setPositions() {}
    dispose() {}
  },
}));
vi.mock('@/features/graph/render/labels', () => ({ LabelLayer: class { resize() {} } }));
vi.mock('@/features/graph/render/theme', () => ({
  ColorResolver: class {
    readTheme(): GraphTheme {
      const color: Rgba = [0, 0, 0, 1];
      return {
        bg: color, line: color, lineHighlight: color, text: color, accent: color,
        note: color, unresolved: color, attachment: color, tag: color,
        linkTypes: [], glazes: Array.from({ length: 9 }, (_, i) => [i / 8, 0, 0, 1]), font: 'sans-serif', labelFont: 'sans-serif',
        nodeRadius: 0, captions: false, captionFont: '12px sans-serif', captionSpacing: 0, captionColor: color, labelThreshold: 4.2, nodeBase: 3, nodeSpread: 1.9, nodeRank: false,
      };
    }
    dispose() {}
  },
}));

let controller: GraphController;
let resize: () => void;
let width = 800;
let height = 600;
let hidden = false;
const apps: App[] = [];

beforeEach(() => {
  width = 800;
  height = 600;
  hidden = false;
  vi.spyOn(document, 'hidden', 'get').mockImplementation(() => hidden);
  vi.stubGlobal('requestAnimationFrame', vi.fn(() => 1));
  vi.stubGlobal('cancelAnimationFrame', vi.fn());
  vi.stubGlobal('ResizeObserver', class {
    constructor(callback: () => void) { resize = callback; }
    observe() {}
    disconnect() {}
  });
});

afterEach(async () => {
  controller?.dispose();
  for (const app of apps.splice(0)) {
    releaseFolderColors(app);
    app.vault.dispose();
    await app.settings.flush();
  }
  applyLayout(defaultLayout());
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

async function mount() {
  controller = new GraphController({ onOpen() {}, onMenu() {} }, { forceCanvas2D: true });
  controller.el.getBoundingClientRect = () => ({ width, height }) as DOMRect;
  document.body.append(controller.el);
  await Promise.resolve();
  controller.attach();
  const model: GraphModel = {
    ids: ['Alpha/note.md'], labels: ['note'], kinds: new Uint8Array(1), ctimes: new Float64Array(1),
    links: new Uint32Array(0), linkCount: 0, degree: new Uint32Array(1), index: new Map([['Alpha/note.md', 0]]),
  };
  controller.setModel(model, null);
  await Promise.resolve();
  mocks.tick!({ type: 'tick', version: 1, positions: new Float32Array([10, 20]), alpha: 0.8, settled: false });
}

function expectPaused(paused: boolean) {
  const pauses = mocks.send.mock.calls.map(([message]) => message).filter((message) => message.type === 'pause');
  expect(pauses.at(-1)).toEqual({ type: 'pause', paused });
}

describe('graph layout pause state', () => {
  it('keeps the simulation paused when a mosaic is resized', async () => {
    await mount();
    controller.setMosaic(true);
    mocks.send.mockClear();
    width = 700;
    resize();
    expectPaused(true);
    controller.setMosaic(false);
    expectPaused(false);
  });

  it('keeps the simulation paused when a mosaic returns to a visible tab', async () => {
    await mount();
    controller.setMosaic(true);
    hidden = true;
    document.dispatchEvent(new Event('visibilitychange'));
    expectPaused(true);
    hidden = false;
    document.dispatchEvent(new Event('visibilitychange'));
    expectPaused(true);
  });

  it('keeps a collapsed graph paused when leaving mosaic and returning to the tab', async () => {
    await mount();
    controller.setMosaic(true);
    width = 0;
    resize();
    controller.setMosaic(false);
    expectPaused(true);
    document.dispatchEvent(new Event('visibilitychange'));
    expectPaused(true);
    width = 1;
    resize();
    expectPaused(false);
  });

  it('resumes only after the animation back to Web finishes', async () => {
    await mount();
    controller.setMosaic(true);
    mocks.tick!({ type: 'mosaic', version: 1, x: new Float32Array([30]), y: new Float32Array([40]), size: new Uint8Array([1]) });
    controller.setMosaic(false);
    width = 700;
    resize();
    expectPaused(true);
    const animation = controller as unknown as { stepMosaic(now: number): boolean };
    animation.stepMosaic(performance.now() + 1000);
    expectPaused(false);
  });
});

describe('graph folder colors', () => {
  it('recolors on pin changes and releases its subscription on disposal', async () => {
    const fs = new MemoryFS('Graph colors');
    const vault = new Vault(fs);
    await vault.createFolder('Alpha');
    const app = { fs, vault, settings: new SettingsStore(fs) } as unknown as App;
    apps.push(app);
    useFolderColors(app);
    applyLayout(mergeLayout({ folderColor: 'on' }));
    await mount();
    expect([...mocks.setNodeStyle.mock.lastCall![1]]).toEqual([0, 0, 0, 255]);
    pinGlaze(app, 'Alpha', 9);
    expect([...mocks.setNodeStyle.mock.lastCall![1]]).toEqual([255, 0, 0, 255]);
    controller.dispose();
    const recolor = vi.spyOn(controller as unknown as { recolor(): void }, 'recolor');
    pinGlaze(app, 'Alpha', 2);
    expect(recolor).not.toHaveBeenCalled();
  });
});
