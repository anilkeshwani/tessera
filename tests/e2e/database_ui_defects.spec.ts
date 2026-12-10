import type { Locator, Page } from '@playwright/test';
import { expect, test } from './harness';
import { addImage, boot, openFile, PROJECTS_BASE, seed, seedProjects, setTheme } from './databases_helpers';
import { settle } from './skin_acceptance_support';

const themes = ['', 'builtin:editorial', 'builtin:instrument', 'builtin:mosaic'];
const shots = process.env.DB_UI_SHOTS;
const peek = (page: Page) => page.locator('.db-peek');

async function setup(page: Page) {
  await boot(page);
  await seedProjects(page);
  await addImage(page, 'Tracker/garden.png');
  await openFile(page, 'Tracker/Tracker.base');
  await expect(page.locator('.db-tbody .db-tr')).toHaveCount(7);
}

async function settleLayout(page: Page) {
  await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
}

async function selectView(page: Page, name: string) {
  await settleLayout(page);
  const tab = page.getByRole('tab', { name, exact: true });
  if (await tab.isVisible()) {
    if (await tab.getAttribute('aria-selected') !== 'true') await tab.click();
  }
  else {
    const compact = page.getByRole('button', { name: /^Switch view:/ });
    await (await compact.isVisible() ? compact : page.getByRole('button', { name: 'More views', exact: true })).click();
    await page.locator('.menu-item, .sheet-row', { hasText: name }).click();
  }
}

// Board lanes render only near the viewport, so a narrow screen must scroll before a far lane's card exists.
async function reveal(page: Page, item: Locator, scroll: string) {
  await expect.poll(async () => {
    if (await item.count()) return true;
    await page.locator(scroll).evaluate((el) => el.scrollBy(el.scrollWidth > el.clientWidth ? { left: el.clientWidth } : { top: el.clientHeight }));
    return false;
  }, { timeout: 10_000 }).toBe(true);
}

async function screenshot(page: Page, name: string) {
  if (shots) await page.screenshot({ path: `${shots}/${test.info().project.name}-${name}.png`, animations: 'disabled' });
}

async function contained(item: Locator, container: Locator) {
  await expect.poll(async () => {
    const [a, b] = await Promise.all([item.boundingBox(), container.boundingBox()]);
    return !!a && !!b && a.x >= b.x - 1 && a.x + a.width <= b.x + b.width + 1 && a.y >= b.y - 1 && a.y + a.height <= b.y + b.height + 1;
  }).toBe(true);
}

async function readableText(item: Locator) {
  await expect.poll(() => item.evaluate((el) => {
    const canvas = document.createElement('canvas').getContext('2d')!;
    const color = (value: string) => {
      canvas.clearRect(0, 0, 1, 1);
      canvas.fillStyle = value;
      canvas.fillRect(0, 0, 1, 1);
      return [...canvas.getImageData(0, 0, 1, 1).data];
    };
    const luminance = (c: number[]) => c.slice(0, 3).map((v) => v / 255).map((v) => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4).reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
    const foreground = luminance(color(getComputedStyle(el).color));
    for (let parent: Element | null = el; parent; parent = parent.parentElement) {
      const bg = color(getComputedStyle(parent).backgroundColor);
      if (bg[3] !== 255) continue;
      const background = luminance(bg);
      return (Math.max(foreground, background) + 0.05) / (Math.min(foreground, background) + 0.05);
    }
    return 0;
  })).toBeGreaterThanOrEqual(4.5);
}

for (const theme of themes) for (const scheme of ['light', 'dark'] as const) {
  const tag = `${theme.replace('builtin:', '') || 'default'}-${scheme}`;
  test(`${tag}: every layout keeps its peeked item visible and renders one matching title`, async ({ app: page }, info) => {
    test.setTimeout(90_000);
    if (info.project.name === 'desktop') await page.setViewportSize({ width: 1440, height: 900 });
    await setup(page);
    await setTheme(page, theme, scheme);
    await settle(page);
    if (info.project.name === 'desktop') await page.evaluate(() => window.__tessera!.workspace.toggleSidebar('right', true));
    for (const [view, selector, scroll] of [
      ['All projects', '.db-tr[data-path="Tracker/Tool library.md"] .bs-filename', '.db-scroll'],
      ['Board', '.db-card[aria-label="Tool library"]', '.db-board'],
      ['Gallery', '.db-card[aria-label="Tool library"]', '.db-gallery-scroll'],
      ['List', '.db-list-row[data-path="Tracker/Tool library.md"]', '.db-list'],
    ]) {
      await selectView(page, view);
      const item = page.locator(selector);
      await reveal(page, item, scroll);
      await item.click();
      await expect(peek(page)).toHaveAttribute('data-path', 'Tracker/Tool library.md');
      await expect(peek(page).locator('.db-peek-breadcrumb')).toHaveText('Tracker/Tool library.md');
      await readableText(peek(page).locator('.db-peek-breadcrumb'));
      await expect(peek(page).locator('.db-peek-title')).toHaveCount(0);
      await expect(peek(page).locator('.db-peek-body h1, .db-peek-body h2').filter({ hasText: /^Tool library$/ })).toHaveCount(1);
      const root = page.locator('.db-frame > .db-root');
      const rootBox = (await root.boundingBox())!;
      const peekBox = (await peek(page).boundingBox())!;
      expect(rootBox.x + rootBox.width).toBeLessThanOrEqual(peekBox.x + 1);
      if (rootBox.width > 1) {
        await contained(item, page.locator(scroll));
        if (view === 'Board') await contained(page.locator('.db-lane').filter({ has: item }).locator('.db-lane-head'), page.locator(scroll));
      } else expect(info.project.name).toBe('mobile');
      await screenshot(page, `${tag}-${view.replaceAll(' ', '-')}-peek`);
      if (info.project.name === 'mobile') await peek(page).getByRole('button', { name: 'Close side peek' }).tap();
      else await page.keyboard.press('Escape');
      await expect(peek(page)).toHaveCount(0);
      await settleLayout(page);
      if (view === 'All projects') {
        await page.locator('.db-tr[data-path="Tracker/Tool library.md"] .db-td[data-col="status"]').click();
        await page.keyboard.press('Shift+Enter');
      } else {
        await item.press('Enter');
      }
      await expect(peek(page)).toBeVisible();
      if (rootBox.width > 1) await contained(item, page.locator(scroll));
      if (info.project.name === 'mobile') await peek(page).getByRole('button', { name: 'Close side peek' }).tap();
      else await page.keyboard.press('Escape');
      await settleLayout(page);
      await expect(view === 'All projects' ? page.locator('.db-scroll') : item).toBeFocused();
    }
    await seed(page, { 'Tracker/Tool library.md': '---\nstatus: Planned\n---\n# Lending tools\n\nAn invented project.\n' });
    await page.locator('.db-list-row[data-path="Tracker/Tool library.md"]').click();
    await expect(peek(page).locator('.db-peek-title')).toHaveText('Tool library');
    await expect(peek(page).locator('.db-peek-body h1').filter({ hasText: 'Lending tools' })).toHaveCount(1);
    await seed(page, { 'Tracker/Tool library.md': '---\nstatus: Planned\n---\n## **Tool library**\n\nAn invented project.\n' });
    await expect(peek(page).locator('.db-peek-breadcrumb')).toHaveText('Tracker/Tool library.md');
    await expect(peek(page).locator('.db-peek-body h1, .db-peek-body h2').filter({ hasText: /^Tool library$/ })).toHaveCount(1);
  });

  test(`${tag}: tabs, empty covers and shortcut hints stay accessible`, async ({ app: page }, info) => {
    test.setTimeout(90_000);
    await page.addInitScript(() => Object.defineProperty(navigator, 'platform', { get: () => 'MacIntel' }));
    if (info.project.name === 'desktop') await page.setViewportSize({ width: 1440, height: 900 });
    await setup(page);
    await setTheme(page, theme, scheme);
    await settle(page);
    const frame = page.locator('.db-frame');
    for (const width of [280, 360, 480, 720, 800]) {
      await frame.evaluate((el, w) => { el.style.width = `${w}px`; el.style.maxWidth = '100%'; }, width);
      const compact = width <= 760 || info.project.name === 'mobile';
      const more = page.getByRole('button', { name: compact ? /^Switch view:/ : 'More views', exact: !compact });
      await expect(more).toBeVisible();
      await contained(more, frame);
      await contained(page.locator('.db-header').getByRole('button', { name: 'New page', exact: true }), frame);
      if (!compact) await contained(page.getByRole('button', { name: 'Add a view', exact: true }), frame);
      if (info.project.name === 'mobile') {
        const sizes = await page.locator('.db-bar button').evaluateAll((buttons) => buttons.map((el) => el.getBoundingClientRect()).filter((r) => r.width > 0).map((r) => Math.min(r.width, r.height)));
        for (const size of sizes) expect(size).toBeGreaterThanOrEqual(40);
      }
      await more.focus();
      await page.keyboard.press('Enter');
      await expect(page.locator('.menu-item[role="menuitemcheckbox"], .sheet-row[aria-pressed]')).toHaveText([/All projects/, /Board/, /Gallery/, /List/]);
      if (compact) await expect(page.locator('.menu-item, .sheet-row').filter({ hasText: /^Add a view$/ })).toBeVisible();
      await expect(page.locator('.menu-item[aria-checked="true"], .sheet-row[aria-pressed="true"]')).toHaveCount(1);
      if (info.project.name === 'desktop') for (let i = 0; i < 4; i++) await page.keyboard.press('ArrowDown');
      else await page.locator('.sheet-row', { hasText: 'List' }).focus();
      await page.keyboard.press('Enter');
      if (compact) {
        await expect(more).toHaveAttribute('aria-label', 'Switch view: List');
        await expect(more).toBeFocused();
        await page.keyboard.press('Enter');
        if (info.project.name === 'desktop') await page.keyboard.press('ArrowDown');
        else await page.locator('.sheet-row', { hasText: 'All projects' }).focus();
        await page.keyboard.press('Enter');
        await expect(more).toHaveAttribute('aria-label', 'Switch view: All projects');
      } else {
        await expect(page.getByRole('tab', { name: 'List', exact: true })).toHaveAttribute('aria-selected', 'true');
        await page.getByRole('tab', { name: 'List', exact: true }).focus();
        await page.keyboard.press('Home');
        await expect(page.getByRole('tab', { name: 'All projects', exact: true })).toBeFocused();
        expect(await page.getByRole('tab', { name: 'All projects' }).locator('span').evaluate((el) => getComputedStyle(el).textOverflow)).toBe('ellipsis');
      }
      await screenshot(page, `${tag}-tabs-${width}`);
    }
    await frame.evaluate((el) => { el.style.width = ''; el.style.maxWidth = ''; });
    const longName = 'A view with a deliberately long name';
    await seed(page, { 'Tracker/Tracker.base': PROJECTS_BASE + [longName, 'Reading', 'Review', 'Archive'].map((name) => `  - type: list\n    name: ${name}\n    order: [file.name]\n`).join('') });
    await selectView(page, longName);
    if (info.project.name === 'mobile') {
      // Phones show the active view's name in the view switch instead of a tab row.
      const viewSwitch = page.getByRole('button', { name: `Switch view: ${longName}`, exact: true });
      await contained(viewSwitch, frame);
      // The label wraps; it must not run past the button.
      await expect(viewSwitch.locator('span')).toHaveText(longName);
      expect(await viewSwitch.locator('span').evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    } else {
      const longTab = page.getByRole('tab', { name: longName, exact: true });
      await expect(longTab).toHaveAttribute('title', longName);
      expect(await longTab.locator('span').evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);
    }
    await expect(page.locator('.db-tool[aria-label="Filter"] .db-tool-label')).toBeHidden();
    await seed(page, { 'Tracker/Tracker.base': PROJECTS_BASE });
    await selectView(page, 'Gallery');
    const emptyCover = page.locator('.db-card[aria-label="Library kiosk"] .db-card-cover');
    await expect(emptyCover).toHaveClass(/is-empty/);
    await expect(emptyCover.locator('.db-card-cover-icon')).toBeVisible();
    await readableText(emptyCover);
    await expect.poll(async () => (await emptyCover.boundingBox())?.height ?? Infinity).toBeLessThan(100);
    await expect(page.locator('.db-card[aria-label="Rooftop garden"] .db-card-img')).toBeVisible();
    await screenshot(page, `${tag}-gallery-covers`);
    await seed(page, { 'Tracker/Rooftop garden.md': '---\nstatus: In progress\n---\n# Rooftop garden\n' });
    await expect(page.locator('.db-card-cover')).toHaveCount(0);
    await seed(page, { 'Tracker/Tracker.base': PROJECTS_BASE.replace('name: Gallery', 'name: Gallery\n    image: cover') });
    await expect(page.locator('.db-card-cover.is-empty')).toHaveCount(7);
    await selectView(page, 'All projects');
    await page.locator('.db-tr[data-path="Tracker/Library kiosk.md"]').click({ button: 'right' });
    if (info.project.name === 'desktop') {
      await expect(page.locator('.menu-item', { hasText: 'Open in new tab' })).toContainText('⌘↩');
      await readableText(page.locator('.menu-item', { hasText: 'Open in new tab' }).locator('.menu-item-hotkey'));
    }
    else await expect(page.locator('.sheet-row', { hasText: 'Open in new tab' })).toBeVisible();
    await screenshot(page, `${tag}-row-shortcuts`);
    await page.keyboard.press('Escape');
    await page.evaluate(() => window.__tessera!.commands.execute('switcher:open'));
    await expect(page.locator('.suggest-hints')).toContainText('⌘↩');
    await expect(page.locator('.suggest-hints')).not.toContainText('Ctrl');
    await readableText(page.locator('.suggest-hint').first());
    await screenshot(page, `${tag}-switcher-shortcuts`);
  });
}

test('only the hovered or keyboard-focused table row reveals Peek', async ({ app: page }, info) => {
  test.skip(info.project.name === 'mobile', 'Touch input has no persistent hover; the mobile flow opens rows by tapping their names.');
  await page.setViewportSize({ width: 1440, height: 900 });
  await setup(page);
  const visibleChips = () => page.locator('.db-open-btn').evaluateAll((buttons) => buttons.filter((b) => Number(getComputedStyle(b).opacity) > 0).length);
  await page.mouse.move(0, 0);
  await expect.poll(visibleChips).toBe(0);
  await expect(page.locator('.db-td.is-focused')).toHaveCount(0);
  for (const theme of ['', 'builtin:editorial']) for (const scheme of ['light', 'dark'] as const) {
    await setTheme(page, theme, scheme);
    const first = page.locator('.db-tr[data-path="Tracker/Library kiosk.md"]');
    const second = page.locator('.db-tr[data-path="Tracker/Mural.md"]');
    await first.locator('.db-td[data-col="status"]').click();
    await first.click({ button: 'right' });
    await page.keyboard.press('Escape');
    const frames = page.evaluate(async () => {
      const counts: number[] = [];
      for (let i = 0; i < 12; i++) {
        await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
        counts.push([...document.querySelectorAll('.db-open-btn')].filter((b) => Number(getComputedStyle(b).opacity) > 0).length);
      }
      return counts;
    });
    await second.hover();
    expect(Math.max(...await frames)).toBeLessThanOrEqual(1);
    await expect.poll(visibleChips).toBe(1);
    await expect(second.locator('.db-open-btn')).toHaveCSS('opacity', '1');
    await screenshot(page, `${theme || 'default'}-${scheme}-single-chip`);
    await page.mouse.move(0, 0);
    await page.locator('.db-scroll').focus();
    await page.keyboard.press('ArrowDown');
    await expect.poll(visibleChips).toBe(1);
    await expect(page.locator('.db-scroll')).toBeFocused();
  }
});
