import { boot, expect, seed, test } from './panes_harness';

test.describe('obsidian:// links in notes', () => {
  test.skip(({ isMobile }) => !!isMobile, 'desktop only');

  test('clicking a link to the open vault opens the note in the app', async ({ app: page }) => {
    await boot(page);
    const vault = await page.evaluate(() => window.__tessera!.vault.name);
    const href = `obsidian://open?vault=${encodeURIComponent(vault)}&file=Uri%20target`;
    await seed(page, {
      'Uri target.md': '# Uri target\n\nArrived.\n',
      'Uri source.md': `# Uri source\n\n[Go there](${href}) and [escape](obsidian://open?vault=${encodeURIComponent(vault)}&file=..%2Fsecret)\n`,
    });
    const popups: string[] = [];
    page.on('popup', (p) => popups.push(p.url()));
    await page.evaluate(() => window.__tessera!.workspace.openFile('Uri source.md', { state: { mode: 'reading' } }));
    const link = page.locator('.md-reading:visible a', { hasText: 'Go there' });
    await expect(link).toBeVisible({ timeout: 10_000 });
    await link.click();
    await expect.poll(() => page.evaluate(() => window.__tessera!.workspace.activeFile())).toBe('Uri target.md');

    await page.evaluate(() => window.__tessera!.workspace.openFile('Uri source.md', { state: { mode: 'reading' } }));
    await page.locator('.md-reading:visible a', { hasText: 'escape' }).click();
    await expect(page.getByText('This link is not supported.')).toBeVisible();
    expect(await page.evaluate(() => window.__tessera!.workspace.activeFile())).toBe('Uri source.md');
    expect(popups).toEqual([]);
  });
});
