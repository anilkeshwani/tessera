import mosaic from '../../../docs/skins/mosaic/manifest.json';
import type { SkinLayout } from './layout';

export const MOSAIC_ID = 'mosaic';
export const MOSAIC_THEME = 'builtin:mosaic';
export const VANILLA_NAME = 'Vanilla';
export const MOSAIC_LAYOUT = mosaic.tessera.layout as Partial<SkinLayout>;

// Match the chrome tokens before the renderer stylesheet is available.
export const MOSAIC_CHROME = { light: '#dfe4df', dark: '#0f1416' };

export function syncThemeColor(): void {
  const root = document.documentElement;
  const dark = root.classList.contains('theme-dark');
  const color = root.hasAttribute('data-theme-mosaic')
    ? MOSAIC_CHROME[dark ? 'dark' : 'light']
    : dark ? '#17181b' : '#f4f4f2';
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', color);
}

export function setMosaicPalette(enabled: boolean): void {
  document.documentElement.toggleAttribute('data-theme-mosaic', enabled);
  syncThemeColor();
}
