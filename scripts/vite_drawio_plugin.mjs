// Vite plugin for the diagram editor. It builds the frame that hosts the vendored draw.io engine:
// `diagrams/frame.html`, its boot and bridge scripts (classic IIFE scripts, because the frame has an
// opaque origin and cannot load module scripts without CORS) and copies the vendored engine to
// `drawio/<version>/`. None of it goes through Rollup, so the app's chunks never include it.
import { build } from 'esbuild';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { FRAME_CSP, FRAME_HEADER_CSP, FRAME_PAGE } from './drawio_frame_policy.mjs';
import { fetchDrawio, spec, vendorDir } from './fetch_drawio.mjs';

export { FRAME_CSP };

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const FRAME_DIR = join(ROOT, 'src/features/diagrams/frame');

const NOTICES_DIR = join(ROOT, 'scripts/drawio_notices');
/**
 * License text and source pointers the release archive lacks for code inside `extensions.min.js`,
 * copied beside it (docs/THIRD_PARTY_DIAGRAMS.md). Keys are in `scripts/drawio_notices/`, values
 * are relative to `drawio/<version>/`.
 */
export const EXTENSION_NOTICES = { 'extensions-NOTICE.txt': 'js/extensions.NOTICE.txt', 'elk-LICENSE.md': 'js/elk/LICENSE.md' };

/** The engine files the frame loads, in order, relative to `drawio/<version>/`. */
export const ENGINE_SCRIPTS = ['js/app.min.js', 'js/stencils.min.js', 'js/shapes-14-6-5.min.js'];


async function compile(entry, minify) {
  const out = await build({
    entryPoints: [join(FRAME_DIR, entry)],
    bundle: true,
    write: false,
    format: 'iife',
    target: 'es2020',
    minify,
    legalComments: 'none',
    alias: { '@': join(ROOT, 'src') },
    logLevel: 'silent',
  });
  return out.outputFiles[0].text;
}

const hash = (text) => createHash('sha256').update(text).digest('hex').slice(0, 10);

/** Builds the frame files. Returns a map of path (relative to the output root) to contents. */
export async function buildFrame({ minify = true } = {}) {
  const boot = await compile('boot.ts', minify);
  const bridge = await compile('bridge.ts', minify);
  const css = readFileSync(join(FRAME_DIR, 'frame.css'), 'utf8');
  const files = {
    [`diagrams/boot-${hash(boot)}.js`]: boot,
    [`diagrams/bridge-${hash(bridge)}.js`]: bridge,
    [`diagrams/frame-${hash(css)}.css`]: css,
  };
  const [bootFile, bridgeFile, cssFile] = Object.keys(files).map((f) => f.slice('diagrams/'.length));
  const engine = `../drawio/${spec.version}`;
  files['diagrams/frame.html'] = [
    '<!DOCTYPE html>',
    '<html lang="en"><head><meta charset="utf-8">',
    `<meta http-equiv="Content-Security-Policy" content="${FRAME_CSP}">`,
    '<meta name="referrer" content="no-referrer">',
    `<link rel="stylesheet" href="${engine}/styles/grapheditor.css">`,
    // Stock mxClient adds this sheet itself; boot.ts turns that off, so the frame links it. Without
    // it the label editor is not positioned and scrolling it into view jumps the canvas.
    `<link rel="stylesheet" href="${engine}/mxgraph/css/common.css">`,
    `<link rel="stylesheet" href="${cssFile}">`,
    `<script src="${bootFile}"></script>`,
    ...ENGINE_SCRIPTS.map((s) => `<script src="${engine}/${s}"></script>`),
    '</head><body class="geEditor dg-frame">',
    `<script src="${bridgeFile}"></script>`,
    '</body></html>',
    '',
  ].join('\n');
  return files;
}

export function drawioPlugin() {
  let outDir = 'dist';
  let root = ROOT;
  return {
    name: 'tessera-drawio',
    configResolved(config) {
      root = config.root;
      outDir = config.build.outDir;
    },
    async buildStart() {
      await fetchDrawio();
    },
    async generateBundle() {
      for (const [fileName, source] of Object.entries(await buildFrame())) this.emitFile({ type: 'asset', fileName, source });
    },
    writeBundle() {
      // Static hosts that read a _headers file (Netlify, Cloudflare Pages) send the frame's policy as a header.
      const headersFile = join(root, outDir, '_headers');
      const rule = `/${FRAME_PAGE}\n  Content-Security-Policy: ${FRAME_HEADER_CSP}\n`;
      const prev = existsSync(headersFile) ? readFileSync(headersFile, 'utf8') : '';
      if (!prev.includes(`/${FRAME_PAGE}`)) writeFileSync(headersFile, prev + (prev && !prev.endsWith('\n') ? '\n' : '') + rule);
      const target = join(root, outDir, 'drawio', spec.version);
      cpSync(vendorDir, target, { recursive: true, filter: (src) => !src.endsWith('.complete') });
      if (spec.extensions) for (const [from, to] of Object.entries(EXTENSION_NOTICES)) cpSync(join(NOTICES_DIR, from), join(target, to));
    },
    configureServer(server) {
      let frame = null;
      server.watcher.add(FRAME_DIR);
      server.watcher.on('change', (file) => {
        if (file.startsWith(FRAME_DIR)) frame = null;
      });
      server.middlewares.use(async (req, res, next) => {
        const url = (req.url ?? '').split('?')[0];
        try {
          if (url.startsWith('/diagrams/')) {
            frame ??= await buildFrame({ minify: false });
            const body = frame[url.slice(1)];
            if (body === undefined) return next();
            res.setHeader('Content-Type', url.endsWith('.html') ? 'text/html' : url.endsWith('.css') ? 'text/css' : 'text/javascript');
            if (url === `/${FRAME_PAGE}`) res.setHeader('Content-Security-Policy', FRAME_HEADER_CSP);
            return res.end(body);
          }
          const prefix = `/drawio/${spec.version}/`;
          if (url.startsWith(prefix)) {
            await fetchDrawio();
            const file = join(vendorDir, decodeURIComponent(url.slice(prefix.length)));
            if (!file.startsWith(vendorDir) || !existsSync(file) || !statSync(file).isFile()) return next();
            return res.end(readFileSync(file));
          }
        } catch (err) {
          return next(err);
        }
        next();
      });
    },
  };
}
