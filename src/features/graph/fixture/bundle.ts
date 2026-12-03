/**
 * Node-side helper for the graph e2e specs: bundles the fixture page and the layout worker with
 * esbuild (Solid JSX through babel-preset-solid) and serves them through Playwright routing.
 */
import type { BrowserContext } from '@playwright/test';
import { transformAsync } from '@babel/core';
import { build, type Plugin } from 'esbuild';
import { readFile } from 'node:fs/promises';

export const ORIGIN = 'http://localhost:4173';

const solidPlugin: Plugin = {
  name: 'solid-jsx',
  setup(b) {
    b.onLoad({ filter: /\.tsx$/ }, async (args) => {
      const src = await readFile(args.path, 'utf8');
      const { transform } = await import('esbuild');
      const ts = await transform(src, { loader: 'tsx', jsx: 'preserve', format: 'esm', target: 'es2022', sourcefile: args.path });
      const out = await transformAsync(ts.code, { filename: args.path.replace(/\.tsx$/, '.jsx'), presets: [['babel-preset-solid', { generate: 'dom' }]], babelrc: false, configFile: false });
      return { contents: out?.code ?? '', loader: 'js' };
    });
  },
};

export interface FixtureBundle {
  js: string;
  css: string;
  worker: string;
}

export async function bundleGraphFixture(root: string): Promise<FixtureBundle> {
  const common = {
    absWorkingDir: root,
    bundle: true,
    write: false,
    format: 'esm' as const,
    target: 'es2022',
    alias: { '@': './src' },
    define: { __SHELL__: '"web"' },
    logLevel: 'error' as const,
  };
  const [page, worker] = await Promise.all([
    build({ ...common, entryPoints: { fixture: 'src/features/graph/fixture/graph_fixture_entry.tsx' }, outdir: 'out', plugins: [solidPlugin], conditions: ['browser'], mainFields: ['browser', 'module', 'main'] }),
    build({ ...common, entryPoints: ['src/features/graph/layout.worker.ts'] }),
  ]);
  const js = page.outputFiles!.find((f) => f.path.endsWith('.js'))!.text;
  const css = page.outputFiles!.find((f) => f.path.endsWith('.css'))?.text ?? '';
  return { js, css, worker: worker.outputFiles![0].text };
}

export async function routeGraphFixture(context: BrowserContext, b: FixtureBundle): Promise<void> {
  await context.route(`${ORIGIN}/**`, async (route) => {
    const { pathname } = new URL(route.request().url());
    if (pathname === '/') {
      return route.fulfill({
        contentType: 'text/html',
        body: '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>graph</title><link rel="stylesheet" href="/fixture.css"></head><body><script type="module" src="/fixture.js"></script></body></html>',
      });
    }
    if (pathname === '/fixture.js') return route.fulfill({ contentType: 'text/javascript', body: b.js });
    if (pathname === '/fixture.css') return route.fulfill({ contentType: 'text/css', body: b.css });
    if (pathname.endsWith('layout.worker.ts')) return route.fulfill({ contentType: 'text/javascript', body: b.worker });
    return route.fulfill({ status: 404, body: 'not found' });
  });
}
