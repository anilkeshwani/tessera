import type { Page } from '@playwright/test';
import { ORIGIN } from './harness';
export { expect, ORIGIN, test } from './harness';

export async function boot(page: Page): Promise<void> {
  await page.goto(`${ORIGIN}/`);
  await page.waitForSelector('.ws-root, .start-panel', { timeout: 20_000 });
  if (await page.locator('.start-panel').count()) await page.click('[data-testid=create-demo]');
  await page.waitForSelector('.ws-root', { timeout: 20_000 });
  await page.waitForFunction(() => !!window.__tessera);
}

export async function seed(page: Page, files: Record<string, string>): Promise<void> {
  await page.evaluate(async (f) => {
    const app = window.__tessera!;
    for (const [p, t] of Object.entries(f)) if (!app.vault.exists(p)) await app.vault.create(p, t);
  }, files);
  // Wait for the index to see the files before panes read it.
  await page.evaluate(async () => {
    const app = window.__tessera!;
    await app.metadata.ready;
    await (app.metadata as unknown as { idle?: () => Promise<void> }).idle?.();
  });
}

export async function reveal(page: Page, pane: string): Promise<void> {
  await page.evaluate((id) => window.__tessera!.workspace.revealPane(id), pane);
}

export async function setTheme(page: Page, theme: 'light' | 'dark'): Promise<void> {
  await page.evaluate((t) => window.__tessera!.settings.set('appearance', 'theme', t), theme);
  await page.waitForTimeout(80);
}

export async function shot(page: Page, name: string): Promise<void> {
  await page.waitForTimeout(250);
  await page.screenshot({ path: `${process.env.PANES_SCREENS_DIR ?? 'test-results/panes'}/${name}.png` });
}

export const NOTES: Record<string, string> = {
  'Atlas.md': '---\naliases: [World map]\ntags: [reference]\nstatus: draft\n---\n# Atlas\n\nAn atlas of places.\n\n## Regions\n\nNorth and south.\n\n## Cities\n\nSee [[Paris]].[^1]\n\n[^1]: Footnote about cities.\n',
  'Paris.md': '# Paris\n\nCapital of France, #travel/europe. The Atlas lists it.\n',
  'Journal/2024-01-05.md': '# Day\n\nWent through the atlas again and linked [[Atlas#Cities]].\n\nTodo: plan #travel trip.\n',
  'Ideas.md': '---\ntags: [travel/asia]\nrating: 4\ndone: false\ndate: 2024-02-01\n---\nSome ideas about Paris and maps.\n',
};
