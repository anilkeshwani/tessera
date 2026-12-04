// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { App } from '@/core/app';
import { MemoryFS } from '@/core/fs/memory';
import { SettingsStore } from '@/core/settings';
import { applyLayout, defaultLayout, mergeLayout } from '@/core/skin/layout';
import { Vault } from '@/core/vault';
import { installPanesSkin } from '@/features/skin/panes';
import { glazeAssignments, glazePins, PINS_KEY, releaseFolderColors, useFolderColors } from '@/features/skin/panes/folderColorState';

const mocks = vi.hoisted(() => ({ enable: vi.fn(() => vi.fn()) }));
vi.mock('@/features/skin/panes/folderColor', () => ({ enableFolderColor: mocks.enable }));

let app: App;
let dispose: (() => void) | undefined;

afterEach(async () => {
  dispose?.();
  dispose = undefined;
  releaseFolderColors(app);
  app.vault.dispose();
  await app.settings.flush();
  applyLayout(defaultLayout());
  vi.clearAllMocks();
});

async function makeApp() {
  const fs = new MemoryFS('Pane lifecycle');
  const vault = new Vault(fs);
  await vault.createFolder('Alpha');
  app = { fs, vault, settings: new SettingsStore(fs) } as unknown as App;
}

describe('pane skin lifetime', () => {
  it('does not install folder colors when disposed before the import resolves', async () => {
    await makeApp();
    applyLayout(mergeLayout({ folderColor: 'on' }));
    dispose = installPanesSkin(app);
    dispose();
    await vi.dynamicImportSettled();
    expect(mocks.enable).not.toHaveBeenCalled();
  });

  it('releases app state and subscriptions when another layout option installed the panes', async () => {
    await makeApp();
    applyLayout(mergeLayout({ graphNodes: 'square' }));
    dispose = installPanesSkin(app);
    app.settings.setData(PINS_KEY, { Alpha: 9 });
    expect(glazeAssignments()).toEqual({ Alpha: 9 });
    dispose();
    expect(glazeAssignments()).toEqual({});
    expect(glazePins()).toEqual({});
    app.settings.setData(PINS_KEY, { Alpha: 5 });
    await app.vault.createFolder('Beta');
    expect(glazeAssignments()).toEqual({});
    expect(glazePins()).toEqual({});
    useFolderColors(app);
    expect(glazeAssignments()).toEqual({ Alpha: 5, Beta: 1 });
  });
});
