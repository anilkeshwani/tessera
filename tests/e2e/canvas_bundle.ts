import { transformAsync } from '@babel/core';
import { build, transform, type Plugin } from 'esbuild';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { BrowserContext } from '@playwright/test';

const ROOT = process.cwd();
export const ORIGIN = 'http://localhost:4173';

/** Compiles Solid JSX the way vite-plugin-solid does: TypeScript off with esbuild, JSX through babel-preset-solid. */
const solidPlugin: Plugin = {
  name: 'solid',
  setup(b) {
    b.onLoad({ filter: /\.tsx$/ }, async (args) => {
      const src = await readFile(args.path, 'utf8');
      const ts = await transform(src, { loader: 'tsx', jsx: 'preserve', sourcefile: args.path });
      const out = await transformAsync(ts.code, { filename: args.path, presets: [['babel-preset-solid', { generate: 'dom' }]], babelrc: false, configFile: false });
      return { contents: out!.code!, loader: 'js' };
    });
  },
};

export interface FixtureBundle {
  js: string;
  css: string;
}

export async function bundleCanvasFixture(): Promise<FixtureBundle> {
  const res = await build({
    absWorkingDir: ROOT,
    entryPoints: ['src/features/canvas/fixture/canvas_fixture_entry.tsx'],
    bundle: true,
    write: false,
    format: 'esm',
    target: 'es2022',
    outdir: join(ROOT, '.cache/canvas-fixture'),
    alias: { '@': './src' },
    define: { __SHELL__: '"web"', 'process.env.NODE_ENV': '"development"' },
    loader: { '.woff2': 'empty', '.woff': 'empty', '.ttf': 'empty', '.svg': 'dataurl', '.png': 'dataurl' },
    splitting: false,
    plugins: [solidPlugin],
    logLevel: 'error',
  });
  const js = res.outputFiles!.find((f) => f.path.endsWith('.js'))!.text;
  const css = res.outputFiles!.find((f) => f.path.endsWith('.css'))?.text ?? '';
  return { js, css };
}

const PAGE = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>canvas</title><link rel="stylesheet" href="/fixture.css">
<style>html,body{margin:0;height:100%;overflow:hidden;background:var(--bg-secondary)}#root{height:100%}.fixture-frame{position:absolute;inset:0}</style>
</head><body><div id="root"></div><script type="module" src="/fixture.js"></script></body></html>`;

export async function routeCanvasFixture(context: BrowserContext, bundle: FixtureBundle): Promise<void> {
  await context.route(`${ORIGIN}/**`, async (route) => {
    const { pathname } = new URL(route.request().url());
    if (pathname === '/') return route.fulfill({ contentType: 'text/html', body: PAGE });
    if (pathname === '/fixture.js') return route.fulfill({ contentType: 'text/javascript', body: bundle.js });
    if (pathname === '/fixture.css') return route.fulfill({ contentType: 'text/css', body: bundle.css });
    return route.fulfill({ status: 404, body: 'not found' });
  });
  await context.route('https://example.com/**', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: '<!doctype html><body style="font:15px system-ui;margin:0;padding:28px;background:#fdfcf8;color:#333"><h2 style="margin:0 0 8px">Example Domain</h2><p>A page shown inside a web card.</p><p style="color:#2f80ed">More information...</p></body>',
    }),
  );
}
