import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import { BUNDLE_NAME, defaultBundlePath } from '../../electron/remote/bootstrap';

const RES = '/Applications/Tessera.app/Contents/Resources';

describe('defaultBundlePath', () => {
  it('points a packaged app at the copy electron-builder unpacks beside the asar', () => {
    // Electron main runs from <resources>/app.asar/dist-electron/main.cjs, so __dirname is its folder.
    expect(defaultBundlePath(`${RES}/app.asar/dist-electron`)).toBe(`${RES}/app.asar.unpacked/dist-electron/${BUNDLE_NAME}`);
  });

  it('points an unpackaged build at the bundle beside main', () => {
    expect(defaultBundlePath('/opt/src/tessera/dist-electron')).toBe(`/opt/src/tessera/dist-electron/${BUNDLE_NAME}`);
  });

  it('rewrites only a path segment named app.asar', () => {
    expect(defaultBundlePath('/opt/myapp.asar/dist-electron')).toBe(`/opt/myapp.asar/dist-electron/${BUNDLE_NAME}`);
    expect(defaultBundlePath(`${RES}/app.asar.unpacked/dist-electron`)).toBe(`${RES}/app.asar.unpacked/dist-electron/${BUNDLE_NAME}`);
  });

  it('matches the asarUnpack entry in electron-builder.yml', () => {
    const yml = fs.readFileSync(new URL('../../electron-builder.yml', import.meta.url), 'utf8');
    expect(yml).toMatch(new RegExp(`asarUnpack:\\s*\\n\\s*-\\s*dist-electron/${BUNDLE_NAME.replace('.', '\\.')}`));
  });
});
