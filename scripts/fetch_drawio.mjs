#!/usr/bin/env node
// Fetches the pinned draw.io release into vendor/drawio/<version>/ for the diagram editor.
// The archive is checked against the SHA-256 in drawio_vendor.json before anything is extracted.
// The build runs this when the folder is missing; the installed app never downloads code.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync, cpSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
export const spec = JSON.parse(readFileSync(join(ROOT, 'scripts/drawio_vendor.json'), 'utf8'));
export const vendorDir = join(ROOT, 'vendor/drawio', spec.version);
const STAMP = join(vendorDir, '.complete');

/**
 * Files to extract. `extensions` adds the optional importers, layouts and router
 * (`js/extensions.min.js` and its neighbors); set it to false to ship without them. `templates`
 * adds the diagram templates (CC BY 4.0) of the listed folders, as XML only.
 */
const templatePaths = () => (spec.templates ? ['LICENSE', 'index.xml', ...(spec.templateFolders ?? [])].map((p) => `src/main/webapp/templates/${p}`) : []);
export const vendorFiles = () => [...spec.include, ...(spec.extensions ? spec.extensionFiles ?? [] : []), ...templatePaths()];
const stampValue = () => `${spec.sha256}${spec.extensions ? ' extensions' : ''}${spec.templates ? ` templates:${(spec.templateFolders ?? []).join(',')}` : ''}`;

/** `templates/index.json`: the templates present, with readable titles, for the app's template chooser. */
function writeTemplateIndex(dir) {
  const index = join(dir, 'templates/index.xml');
  if (!existsSync(index)) return;
  const strings = new Map();
  const res = join(dir, 'resources/dia.txt');
  if (existsSync(res)) for (const line of readFileSync(res, 'utf8').split('\n')) {
    const i = line.indexOf('=');
    if (i > 0) strings.set(line.slice(0, i).trim(), line.slice(i + 1).trim());
  }
  const attr = (tag, name) => new RegExp(`\\s${name}="([^"]*)"`).exec(tag)?.[1] ?? '';
  const templates = [];
  for (const [tag] of readFileSync(index, 'utf8').matchAll(/<template\s[^>]*>/g)) {
    const file = attr(tag, 'url');
    if (!/^[a-z0-9_]+\/[a-z0-9_]+\.xml$/.test(file) || !existsSync(join(dir, 'templates', file))) continue;
    const title = attr(tag, 'name') || strings.get(attr(tag, 'title')) || attr(tag, 'title') || file;
    templates.push({ category: file.split('/')[0], title, file, tags: attr(tag, 'tags').split(';').filter(Boolean).join(' ') });
  }
  writeFileSync(join(dir, 'templates/index.json'), JSON.stringify({ license: 'CC-BY-4.0', source: 'draw.io templates', templates }) + '\n');
}

export function isVendored() {
  return existsSync(STAMP) && readFileSync(STAMP, 'utf8').trim() === stampValue();
}

const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');

async function download() {
  const cache = join(ROOT, 'vendor/.cache');
  const file = join(cache, `${spec.name}-${spec.version}.tar.gz`);
  if (existsSync(file) && sha256(readFileSync(file)) === spec.sha256) return file;
  mkdirSync(cache, { recursive: true });
  console.log(`[drawio] downloading ${spec.url}`);
  const res = await fetch(spec.url, { redirect: 'follow' });
  if (!res.ok) throw new Error(`download failed: HTTP ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  const got = sha256(buf);
  if (got !== spec.sha256) throw new Error(`SHA-256 mismatch for ${spec.url}: expected ${spec.sha256}, got ${got}`);
  writeFileSync(file, buf);
  return file;
}

export async function fetchDrawio() {
  if (isVendored()) return vendorDir;
  const archive = await download();
  const tmp = join(ROOT, 'vendor/.tmp-drawio');
  rmSync(tmp, { recursive: true, force: true });
  mkdirSync(tmp, { recursive: true });
  execFileSync('tar', ['-xzf', archive, '-C', tmp, ...vendorFiles().map((p) => `${spec.root}/${p}`)], { stdio: 'inherit' });
  rmSync(vendorDir, { recursive: true, force: true });
  mkdirSync(dirname(vendorDir), { recursive: true });
  const src = join(tmp, spec.root);
  // Webapp files are served from the version folder's root; the license files sit beside them.
  // Template previews are rendered by the engine, so their PNG and SVG thumbnails are left out.
  cpSync(join(src, 'src/main/webapp'), vendorDir, { recursive: true, filter: (f) => !/[\\/]templates[\\/].*\.(png|svg)$/.test(f) });
  writeTemplateIndex(vendorDir);
  for (const f of ['LICENSE', 'README.md', 'VERSION']) cpSync(join(src, f), join(vendorDir, f === 'LICENSE' ? 'LICENSE.txt' : f));
  rmSync(tmp, { recursive: true, force: true });
  writeFileSync(STAMP, stampValue() + '\n');
  console.log(`[drawio] ${spec.version} vendored in ${vendorDir}`);
  return vendorDir;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  fetchDrawio().catch((err) => {
    console.error(`[drawio] ${err.message}`);
    process.exit(1);
  });
}
