import type { Page } from '@playwright/test';
import { expect, ORIGIN, test } from './harness';
import { artifactName } from './artifact_name';

// Screenshots of the explorer and every sidebar pane on a synthetic vault: deep nesting, a folder with
// 500 children, a note with 300 backlinks, 400 nested tags, a long outline and a search with thousands
// of hits. Four themes at 1440x900, written to WP3_SHOTS_DIR.
const DIR = process.env.WP3_SHOTS_DIR ?? 'test-results/wp3';

const THEMES: { name: string; scheme: 'light' | 'dark'; theme: string }[] = [
  { name: 'default-light', scheme: 'light', theme: '' },
  { name: 'default-dark', scheme: 'dark', theme: '' },
  { name: 'flexoki-light', scheme: 'light', theme: 'builtin:flexoki' },
  { name: 'github-dark', scheme: 'dark', theme: 'builtin:github' },
];

const DEEP = 'Projects/Alpha/Beta/Gamma/Delta/Epsilon/Zeta';
const LONG_NAME = 'A very long note title that keeps going and going until it has to be shortened in the middle - final draft';

async function boot(page: Page): Promise<void> {
  await page.goto(`${ORIGIN}/`);
  await page.waitForSelector('.ws-root, .start-panel', { timeout: 20_000 });
  if (await page.locator('.start-panel').count()) await page.click('[data-testid=create-demo]');
  await page.waitForSelector('.ws-root', { timeout: 20_000 });
  await page.waitForFunction(() => !!window.__tessera);
  await page.evaluate(() => window.__tessera!.metadata.ready);
}

/** Builds the synthetic vault inside the page; every note is generated from counters, never read from disk. */
async function seedVault(page: Page): Promise<void> {
  await page.evaluate(async ({ deep, longName }) => {
    const app = window.__tessera!;
    const folders = new Set<string>();
    const mk = async (path: string, text: string) => {
      const parts = path.split('/').slice(0, -1);
      for (let i = 1; i <= parts.length; i++) {
        const dir = parts.slice(0, i).join('/');
        if (!folders.has(dir) && !app.vault.exists(dir)) await app.vault.createFolder(dir);
        folders.add(dir);
      }
      if (!app.vault.exists(path)) await app.vault.create(path, text);
    };
    const pad = (n: number, w = 3) => String(n).padStart(w, '0');
    // Folder with 500 children.
    for (let i = 1; i <= 500; i++) await mk(`Big/Note ${pad(i)}.md`, `# Note ${i}\n\nAttention is the topic of note ${i} and the rest of the text.\n`);
    // Deep nesting and a long name.
    for (let d = 0; d < 4; d++) await mk(`${deep}/${'Eta/'.repeat(d)}Deep note ${d}.md`, `# Deep ${d}\n\nBottom of the tree.\n`);
    await mk(`${deep}/${longName}.md`, '# Long\n\nA note with a very long name.\n');
    for (const f of ['Alpha', 'Beta', 'Gamma']) for (let i = 1; i <= 6; i++) await mk(`Projects/${f} files/${f} ${i}.md`, `# ${f} ${i}\n`);
    // A note with 300 backlinks.
    await mk('Hub.md', '---\naliases: [Central]\ntags: [hub]\n---\n# Hub\n\nThe central note. Mentions of Hub elsewhere show as unlinked.\n');
    for (let i = 1; i <= 300; i++) {
      const extra = i % 5 === 0 ? ' See also [[Big/Note 001|the first note]] and **bold text** with `code`.' : '';
      await mk(`Links/Ref ${pad(i)}.md`, `---\ntags: [area/${i % 10}/${i % 7}]\n---\n# Ref ${i}\n\nThis line is the context: the note points to [[Hub]] and the reader follows it to the hub.${extra}\nAnother line about the hub and attention to detail.\n`);
    }
    for (let i = 1; i <= 8; i++) await mk(`Mentions/Mention ${i}.md`, `# Mention ${i}\n\nWe talked about Hub and Central in the meeting, plain text without a link.\n`);
    // 400 nested tags, used 1 to 7 times each, and junk tags.
    const pool: string[][] = Array.from({ length: 40 }, () => []);
    let t = 0;
    for (let a = 0; a < 10; a++) for (let b = 0; b < 10; b++) for (let c = 0; c < 4; c++) {
      const tag = `topic${a}/sub${b}/leaf${c}`;
      for (let k = 0; k < 1 + (t % 7); k++) pool[(t * 3 + k * 5) % 40].push(tag);
      t++;
    }
    pool[0].push('2024', 'a1b2c3', '1-5', 'fff000');
    for (let i = 0; i < 40; i++) await mk(`Tags/Tagged ${pad(i, 2)}.md`, `---\ntags: [${[...new Set(pool[i])].join(', ')}]\n---\n# Tagged ${i}\n\nBody.\n`);
    // Long outline with math in a heading.
    const lines: string[] = ['---\ntitle: Long outline\n---'];
    for (let i = 1; i <= 160; i++) {
      const level = [1, 2, 3, 3, 2, 3, 4][i % 7];
      lines.push(`${'#'.repeat(level)} ${i % 23 === 0 ? 'Gradient of $\\mathbf{x}_{i}$ and $\\alpha^2$' : i % 17 === 0 ? `Heading ${i} with a rather long title that does not fit in the sidebar at all` : `Heading ${i}`}`, '', `Paragraph text for section ${i} with the word attention in it.`, '');
    }
    await mk('Long Outline.md', lines.join('\n'));
    // Outgoing links, properties and footnotes.
    const out = ['# Index', ''];
    for (let i = 1; i <= 40; i++) out.push(`- [[Big/Note ${pad(i * 7 + 1)}]]`);
    out.push('- [[Missing note one]]', '- [[Missing note two]]', '', 'Hub and Central appear here without links; so does Mention 1.');
    await mk('Index.md', out.join('\n'));
    for (let i = 1; i <= 12; i++) {
      await mk(`People/Person ${i}.md`, `---\nauthor:\n  name: Person ${i}\n  born: ${1900 + i}\n  address:\n    city: Berlin\nstatus: ${i % 2 ? 'draft' : 'done'}\nrating: ${i % 5}\ntags: [people]\n---\n# Person ${i}\n`);
    }
    await mk('Footnotes.md', '# Footnotes\n\nOne[^1] two[^note] three[^3] and an orphan.\n\n[^1]: The first footnote has quite a long text that wraps over a few lines in the narrow sidebar pane.\n[^note]: A named footnote.\n[^3]: Third.\n[^unused]: Defined but never referenced.\n');
    await app.metadata.ready;
    await (app.metadata as unknown as { idle?: () => Promise<void> }).idle?.();
  }, { deep: DEEP, longName: LONG_NAME });
  await page.waitForTimeout(500);
}

async function setTheme(page: Page, scheme: string, theme: string): Promise<void> {
  await page.evaluate(([s, t]) => {
    const app = window.__tessera!;
    app.settings.set('appearance', 'theme', s as 'dark');
    app.settings.set('appearance', 'themeName', t);
  }, [scheme, theme]);
  await page.waitForTimeout(400);
}

const open = (page: Page, path: string) => page.evaluate((p) => window.__tessera!.workspace.openFile(p), path);
const reveal = (page: Page, id: string) => page.evaluate((p) => window.__tessera!.workspace.revealPane(p), id);

/** Screenshot of the sidebar on one side, or the whole window. */
async function shot(page: Page, theme: string, name: string, side?: 'left' | 'right'): Promise<void> {
  await page.mouse.move(700, 450);
  await page.waitForTimeout(300);
  const path = `${DIR}/${artifactName(`${theme}-${name}`)}.png`;
  if (!side) return void (await page.screenshot({ path }));
  await page.locator(`.ws-sidebar.is-${side}`).screenshot({ path });
}

test.describe('WP3 sidebar screenshots', () => {
  test.setTimeout(1_200_000);
  test.use({ viewport: { width: 1440, height: 900 } });

  test('explorer and panes in four themes', async ({ app: page, isMobile }) => {
    test.skip(isMobile, 'the phone layout has drawers, not .ws-sidebar');
    await boot(page);
    await seedVault(page);
    await page.evaluate(() => window.__tessera!.workspace.toggleSidebar?.('right'));
    for (const th of THEMES) {
      await setTheme(page, th.scheme, th.theme);

      // Explorer: deep nesting expanded, the big folder open and scrolled so the sticky stack shows.
      await open(page, `${DEEP}/Deep note 0.md`);
      await reveal(page, 'file-explorer');
      await page.waitForSelector('.fx-row');
      await page.waitForTimeout(400);
      await shot(page, th.name, '01-explorer-deep', 'left');
      await page.locator('.fx-list').evaluate((el) => (el.scrollTop = 0));
      await page.locator('.fx-row[data-path="Big"]').click();
      await page.locator('.fx-list').evaluate((el) => (el.scrollTop = 26 * 26));
      await shot(page, th.name, '02-explorer-big-sticky', 'left');
      await page.locator('.fx-list').evaluate((el) => (el.scrollTop = 0));
      await page.locator('.fx-row[data-path="Big"]').first().click();

      // Search.
      await reveal(page, 'search');
      const input = page.locator('.sr-input-field');
      await input.click();
      await shot(page, th.name, '10-search-focus-empty', 'left');
      await input.fill('the');
      await expect(page.locator('.sr-file').first()).toBeVisible({ timeout: 15_000 });
      await expect(page.locator('.sr-more-files')).toBeVisible({ timeout: 15_000 });
      await page.locator('.sr-list').focus();
      await shot(page, th.name, '11-search-the-paged', 'left');
      await input.fill('attention');
      await expect(page.locator('.sr-match mark').first()).toBeVisible({ timeout: 15_000 });
      await page.waitForTimeout(500);
      await shot(page, th.name, '12-search-attention', 'left');
      await page.locator('.sr button[aria-label="Show more context"]').click();
      await page.waitForTimeout(300);
      await shot(page, th.name, '13-search-context', 'left');
      await page.locator('.sr button[aria-label="Show more context"]').click();
      await input.fill('/(unclosed/');
      await page.waitForTimeout(400);
      await shot(page, th.name, '14-search-error', 'left');
      await input.fill('zzzqqqxxx');
      await expect(page.locator('.ps-empty')).toBeVisible({ timeout: 10_000 });
      await shot(page, th.name, '15-search-none', 'left');
      await input.fill('[author.name:person]');
      await expect(page.locator('.sr-file').first()).toBeVisible({ timeout: 10_000 });
      await input.fill('ta');
      await shot(page, th.name, '16-search-operators', 'left');
      await input.fill('');

      // Backlinks of the note with 300 links, then unlinked mentions.
      await open(page, 'Hub.md');
      await reveal(page, 'backlinks');
      await expect(page.locator('.bl .bl-file').first()).toBeVisible({ timeout: 15_000 });
      await page.waitForTimeout(500);
      await shot(page, th.name, '20-backlinks', 'right');
      await page.locator('.bl .ps-section-toggle', { hasText: /^Unlinked/ }).click();
      await expect(page.locator('.bl-unlinked').first()).toBeVisible({ timeout: 15_000 });
      await page.locator('.bl .ps-section-toggle', { hasText: /^Linked mentions/ }).click();
      await page.locator('.bl .ps-scroll').hover();
      await shot(page, th.name, '21-backlinks-unlinked', 'right');
      await page.locator('.bl .ps-section-toggle', { hasText: /^Linked mentions/ }).click();
      await page.locator('.bl .ps-section-toggle', { hasText: /^Unlinked/ }).click();
      await page.locator('.bl button[aria-label="Show more context"]').click();
      await shot(page, th.name, '22-backlinks-context', 'right');
      await page.locator('.bl button[aria-label="Show more context"]').click();

      // Outgoing links.
      await open(page, 'Index.md');
      await reveal(page, 'outgoing-links');
      await page.waitForTimeout(500);
      await shot(page, th.name, '30-outgoing', 'right');

      // Outline.
      await open(page, 'Long Outline.md');
      await reveal(page, 'outline');
      await expect(page.locator('.ou-row').first()).toBeVisible();
      await page.waitForTimeout(400);
      await shot(page, th.name, '40-outline', 'right');

      // Tags.
      await reveal(page, 'tags');
      await expect(page.locator('.tg-row').first()).toBeVisible();
      if (await page.locator('.tg button[aria-label="Expand all"]').count()) await page.locator('.tg button[aria-label="Expand all"]').click();
      await page.waitForTimeout(300);
      await shot(page, th.name, '50-tags', 'right');

      // Properties.
      await reveal(page, 'all-properties');
      await expect(page.locator('.pr-all-row').first()).toBeVisible();
      await shot(page, th.name, '60-all-properties', 'right');
      await open(page, 'People/Person 3.md');
      await reveal(page, 'file-properties');
      await page.waitForTimeout(400);
      await shot(page, th.name, '61-file-properties', 'right');

      // Footnotes and bookmarks.
      await open(page, 'Footnotes.md');
      await reveal(page, 'footnotes');
      await page.waitForTimeout(400);
      await shot(page, th.name, '70-footnotes', 'right');
      await page.evaluate(async () => {
        const app = window.__tessera!;
        await app.workspace.openFile('Hub.md');
        app.commands.execute('bookmarks:bookmark-current-file');
        await app.workspace.openFile('Long Outline.md');
        app.commands.execute('bookmarks:bookmark-current-file');
      });
      await reveal(page, 'bookmarks');
      await page.waitForTimeout(400);
      await shot(page, th.name, '71-bookmarks', 'left');

      await open(page, 'Hub.md');
      await reveal(page, 'file-explorer');
      await reveal(page, 'backlinks');
      await shot(page, th.name, '90-window');
    }
  });
});
