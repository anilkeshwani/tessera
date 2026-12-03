import { expect, test } from '@playwright/test';
import { build } from 'esbuild';

// DOMPurify needs a real browser DOM, so this runs in Chromium instead of a unit test.
test('html() output is sanitized', async ({ page }) => {
  const out = await build({
    stdin: { contents: "import { sanitizeHtml } from './src/features/bases/sanitize'; window.sanitizeHtml = sanitizeHtml;", resolveDir: process.cwd() },
    bundle: true, write: false, format: 'iife',
  });
  await page.route('http://localhost:4173/**', (r) => r.fulfill({ contentType: 'text/html', body: '<body></body>' }));
  await page.goto('http://localhost:4173/');
  await page.addScriptTag({ content: out.outputFiles[0].text });
  const clean = await page.evaluate(() => {
    const dirty = '<b onclick="x()">hi</b><img src=x onerror=alert(1)><a href="java\tscript:alert(1)">l</a><svg><script>1</script></svg><iframe srcdoc="<script>1</script>"></iframe><form><input></form><p style="position:fixed">p</p>';
    return (window as any).sanitizeHtml(dirty);
  });
  expect(clean).toContain('<b>hi</b>');
  expect(clean).not.toMatch(/onclick|onerror|script|iframe|srcdoc|<form|<input|style=/i);
});
