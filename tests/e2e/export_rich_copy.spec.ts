import { test, expect, ORIGIN } from './harness';
import { boot } from './skin_acceptance_support';

const PATH = 'Fieldwork/Copy sample.md';
const TEXT = '# Copy sample\n\n- [x] Done task\n\n| A | B |\n| --- | --- |\n| 1 | 2 |\n\nSee [[Other note]].\n';

test.use({ permissions: ['clipboard-read', 'clipboard-write'] });

test('copy as rich text puts styled HTML and plain text on the clipboard', async ({ app: page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: ORIGIN });
  await boot(page, 'light');
  await page.evaluate(async ({ path, text }) => {
    const app = window.__tessera!;
    await app.vault.create(path, text);
    await app.workspace.openFile(path, { state: { mode: 'live', cursor: 0, scroll: 0 } });
  }, { path: PATH, text: TEXT });
  await expect(page.locator('.is-live-preview')).toBeVisible();
  await page.evaluate(() => window.__tessera!.commands.execute('export:copy-rich-text'));
  const read = () => page.evaluate(async () => {
    const [item] = await navigator.clipboard.read();
    if (!item?.types.includes('text/html')) return { html: '', plain: '' };
    return { html: await (await item.getType('text/html')).text(), plain: await (await item.getType('text/plain')).text() };
  });
  await expect.poll(async () => (await read()).html, { timeout: 10_000 }).toContain('Copy sample');
  const { html, plain } = await read();
  expect(html).toContain('id="copy-sample"');
  expect(html).toMatch(/<td style="border:1px solid/);
  expect(html).toContain('☑');
  expect(html).not.toContain('<input');
  expect(html).not.toContain('internal-link');
  expect(plain).toContain('Done task');
});
