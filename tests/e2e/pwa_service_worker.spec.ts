import { expect, ORIGIN, test } from './harness';

test.use({ serviceWorkers: 'allow' });

// The web shell registers the service worker after load; the install precaches the core only.
test('registers the service worker with a light precache', async ({ app: page }, info) => {
  test.skip(info.project.name !== 'desktop', 'one browser is enough');
  await page.goto(`${ORIGIN}/`);
  await page.waitForSelector('.ws-root, .start-panel', { timeout: 20_000 });
  const urls = await page.evaluate(async () => {
    const reg = await navigator.serviceWorker.ready;
    if (!reg.active) throw new Error('no active service worker');
    const out: string[] = [];
    for (const name of await caches.keys()) {
      for (const req of await (await caches.open(name)).keys()) out.push(new URL(req.url).pathname);
    }
    return out;
  });
  expect(urls.some((u) => u === '/index.html')).toBe(true);
  expect(urls.some((u) => /^\/assets\/index-.*\.js$/.test(u))).toBe(true);
  expect(urls.filter((u) => u.startsWith('/assets/lazy/') || u.includes('KaTeX_'))).toEqual([]);
  // Features stay available offline; optional theme palettes join libraries in the runtime cache.
  expect(urls.some((u) => /\/assets\/(?:theme|manifest|flexoki|github|catppuccin|bearded|border)-/.test(u))).toBe(false);
  // 242 entries: menus, the vault picker and each lazy feature are their own chunks, which offline use needs.
  expect(urls.length).toBeLessThan(250);
});
