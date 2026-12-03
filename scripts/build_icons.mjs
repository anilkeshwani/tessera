// Generates the Tessera app icon in every size the shells need. Needs macOS (`sips`, `iconutil`).
// Usage: node scripts/build_icons.mjs
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync, rmSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const out = (p) => join(root, p);

// 3x3 mosaic of tiles with one missing corner and one lit tile, on a deep indigo field.
const TILES = [
  ['#7c9cff', '#5b7cfa', '#3d5bd9'],
  ['#5b7cfa', '#f6c453', '#7c9cff'],
  ['#3d5bd9', '#7c9cff', null],
];

/** `inset` is the empty margin around the field as a fraction of the canvas; `radius` rounds the field. */
function svg({ inset, radius, bleed = false, transparent = false }) {
  const size = 1024;
  const field = size * (1 - 2 * inset);
  const x0 = size * inset;
  const pad = field * 0.17;
  const gap = field * 0.04;
  const tile = (field - 2 * pad - 2 * gap) / 3;
  const rects = [];
  TILES.forEach((row, r) =>
    row.forEach((fill, c) => {
      if (!fill) return;
      const x = x0 + pad + c * (tile + gap);
      const y = x0 + pad + r * (tile + gap);
      rects.push(`<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${tile.toFixed(1)}" height="${tile.toFixed(1)}" rx="${(tile * 0.16).toFixed(1)}" fill="${fill}"/>`);
    }),
  );
  const bg = transparent
    ? ''
    : bleed
    ? `<rect width="${size}" height="${size}" fill="#171c33"/>`
    : `<rect x="${x0}" y="${x0}" width="${field}" height="${field}" rx="${(field * radius).toFixed(1)}" fill="#171c33"/>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">${bg}${rects.join('')}</svg>\n`;
}

const sources = {
  mac: svg({ inset: 0.098, radius: 0.225 }),
  rounded: svg({ inset: 0, radius: 0.22 }),
  // Full bleed with the mark scaled into the maskable safe zone (inner 80 percent).
  maskable: svg({ inset: 0.1, radius: 0, bleed: true }),
  opaque: svg({ inset: 0, radius: 0, bleed: true }),
  // Android adaptive foreground: transparent, mark inside the 66dp safe zone of the 108dp layer.
  foreground: svg({ inset: 0.1, radius: 0, transparent: true }),
};

const tmp = mkdtempSync(join(tmpdir(), 'tessera-icons-'));
const raster = (name, size, dest) => {
  const src = join(tmp, `${name}.svg`);
  writeFileSync(src, sources[name]);
  mkdirSync(join(dest, '..'), { recursive: true });
  execFileSync('sips', ['-s', 'format', 'png', '-z', String(size), String(size), src, '--out', dest], { stdio: 'ignore' });
};

mkdirSync(out('public/icons'), { recursive: true });
mkdirSync(out('build'), { recursive: true });
writeFileSync(out('public/icons/icon.svg'), sources.rounded);
writeFileSync(out('build/icon.svg'), sources.mac);

// PWA and iOS. iOS wants an opaque square: it rounds the corners itself.
raster('rounded', 192, out('public/icons/pwa-192.png'));
raster('rounded', 512, out('public/icons/pwa-512.png'));
raster('maskable', 512, out('public/icons/pwa-maskable-512.png'));
raster('opaque', 180, out('public/icons/apple-touch-icon.png'));
raster('rounded', 32, out('public/icons/favicon-32.png'));

// Electron: 1024 PNG plus an ICNS built from an iconset.
raster('mac', 1024, out('build/icon.png'));
const iconset = join(tmp, 'Tessera.iconset');
mkdirSync(iconset);
for (const s of [16, 32, 128, 256, 512]) {
  raster('mac', s, join(iconset, `icon_${s}x${s}.png`));
  raster('mac', s * 2, join(iconset, `icon_${s}x${s}@2x.png`));
}
execFileSync('iconutil', ['-c', 'icns', iconset, '-o', out('build/icon.icns')]);

// Native projects: iOS App Store icon (opaque 1024) and Android launcher sources.
raster('opaque', 1024, out('build/ios-appicon-1024.png'));
const android = { mdpi: 48, hdpi: 72, xhdpi: 96, xxhdpi: 144, xxxhdpi: 192 };
for (const [d, s] of Object.entries(android)) {
  raster('rounded', s, out(`build/android/mipmap-${d}/ic_launcher.png`));
  raster('rounded', s, out(`build/android/mipmap-${d}/ic_launcher_round.png`));
  // Adaptive foreground is 108dp; scale by the same density factor with the mark inside the safe zone.
  raster('foreground', Math.round((s * 108) / 48), out(`build/android/mipmap-${d}/ic_launcher_foreground.png`));
}
rmSync(tmp, { recursive: true, force: true });
console.log('icons written');
