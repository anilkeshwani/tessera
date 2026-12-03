import { expect, test } from '@playwright/test';
import { build } from 'esbuild';

// The sanitizer relies on the browser's CSS parser, so it is tested in Chromium.
test('sanitizeCss removes every external reference and keeps ordinary CSS', async ({ page }) => {
  const out = await build({
    stdin: { contents: "import { sanitizeCss } from './src/features/customize/cssSanitize'; window.sanitizeCss = sanitizeCss;", resolveDir: process.cwd(), loader: 'ts' },
    bundle: true, write: false, format: 'iife',
  });
  await page.route('http://localhost:4173/**', (r) => r.fulfill({ contentType: 'text/html', body: '<body></body>' }));
  await page.goto('http://localhost:4173/');
  await page.addScriptTag({ content: out.outputFiles[0].text });
  const run = (css: string) => page.evaluate((c) => (window as any).sanitizeCss(c) as { css: string; removed: string[] }, css);
  const refs = /https?:|\/\/x\.test|x\.test|@import|@namespace|image-set|blob:|rel\/a/i;

  const hostile: Record<string, string> = {
    'plain @import': '@import url("https://x.test/a.css");\na { color: red }',
    'string @import': "@import 'https://x.test/a.css' screen;\na { color: red }",
    'escaped @import': '@\\69mport url(https://x.test/a.css);\na { color: red }',
    'escaped with trailing space': '@\\000069mport "https://x.test/a.css";\na { color: red }',
    'comment inside the rule': '@import /* c */ url(/**/https://x.test/a.css);\na { color: red }',
    'background url': 'a { background: url(https://x.test/a.png); color: red }',
    'protocol-relative url': 'a { background: url(//x.test/a.png); color: red }',
    'relative url': 'a { background: url(rel/a.png); color: red }',
    'blob url': 'a { background: url(blob:http://localhost/abc); color: red }',
    'escaped url function': 'a { background: u\\72l(https://x.test/a.png); color: red }',
    'font-face src': '@font-face { font-family: F; src: url(https://x.test/f.woff2) format("woff2"); }\na { color: red }',
    'image-set': 'a { background-image: image-set("https://x.test/a.png" 1x); color: red }',
    '-webkit-image-set': 'a { background-image: -webkit-image-set(url(https://x.test/a.png) 1x); color: red }',
    'namespace': '@namespace url(http://x.test/ns);\na { color: red }',
    'nested @media': '@media (min-width: 1px) { a { background: url(https://x.test/a.png); color: red } }',
    'nested @supports in @layer': '@layer l { @supports (display: grid) { a { cursor: url(https://x.test/c.cur), auto; color: red } } }',
    '@container': '@container (min-width: 1px) { a { list-style-image: url(https://x.test/a.png); color: red } }',
    '@keyframes': '@keyframes k { from { background: url(https://x.test/a.png); opacity: 0 } to { opacity: 1 } }',
    'custom property': ':root { --u: url(https://x.test/a.png); --keep: 1 }',
    'custom property with escape': ':root { --u: u\\72l(https://x.test/a.png); --keep: 1 }',
  };
  for (const [name, css] of Object.entries(hostile)) {
    const r = await run(css);
    expect(r.css, name).not.toMatch(refs);
    expect(r.removed.length, `${name} is reported`).toBeGreaterThan(0);
  }

  // A string in a custom property fetches nothing, but a function that could consume it is removed.
  const built = await run(':root { --s: "https://x.test/a.png" } a { background: image-set(var(--s) 1x); color: red }');
  expect(built.css).not.toMatch(/image-set/);
  expect(built.css).toContain('color: red');
  expect(built.removed.length).toBeGreaterThan(0);

  // Ordinary rules still apply after the declarations around the removed one.
  expect((await run(hostile['background url'])).css).toContain('color: red');
  expect((await run(hostile['nested @media'])).css).toMatch(/@media[^{]*\{[^}]*color: red/);
  expect((await run(hostile['custom property'])).css).toContain('--keep: 1');

  // data: URLs survive in url() and @font-face. image-set() is always dropped: the check fails closed.
  const data = await run('a { background: url("data:image/png;base64,iVBORw0KGgo="); } @font-face { font-family: F; src: url(data:font/woff2;base64,AAAA) format("woff2"); }');
  expect(data.removed).toEqual([]);
  expect(data.css).toContain('data:image/png;base64,iVBORw0KGgo=');
  expect(data.css).toContain('data:font/woff2;base64,AAAA');
  const set = await run('b { color: red; background-image: image-set("data:image/png;base64,AAAA" 1x); } c { background: url("data:x") , url("https://x.test/a.png"); }');
  expect(set.css).not.toMatch(/image-set|x\.test/);
  expect(set.css).toContain('color: red');

  // Ordinary CSS and custom properties round-trip: the rule text is equivalent after re-parsing.
  const plain = '.theme-light { --bg-primary: #fbf6ec; --text-accent: hsl(var(--accent-h) 60% 25%); --font: "Iowan Old Style", serif; }\n.theme-dark { --bg-primary: #211c16; }\n@media (min-width: 700px) { .a .b > c:hover { margin: 0 auto; color: color-mix(in srgb, red 50%, blue); } }\n@layer base { p { color: var(--text-normal); } }';
  const r = await run(plain);
  expect(r.removed).toEqual([]);
  const again = await run(r.css);
  expect(again.css).toBe(r.css);
  for (const piece of ['--bg-primary: #fbf6ec', 'hsl(var(--accent-h) 60% 25%)', '"Iowan Old Style", serif', '@layer base', 'color-mix(in srgb, red, blue)', '.a .b > c:hover']) expect(r.css).toContain(piece);

  // The sanitized text really loads nothing: no request leaves the page for the hostile samples.
  const requests: string[] = [];
  page.on('request', (q) => requests.push(q.url()));
  await page.evaluate(async (css) => {
    const s = document.createElement('style');
    s.textContent = css;
    document.head.append(s);
    document.body.innerHTML = '<a>x</a>';
    await new Promise((res) => setTimeout(res, 300));
  }, (await run(hostile['background url'])).css + (await run(hostile['font-face src'])).css);
  expect(requests.filter((u) => u.includes('x.test'))).toEqual([]);
});
