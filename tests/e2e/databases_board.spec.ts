import type { Locator, Page } from '@playwright/test';
import { addImage, boot, openFile, read, seed, seedProjects, setTheme } from './databases_helpers';
import { expect, test } from './harness';

const path = 'Tracker/Tracker.base';
const lane = (page: Page, name: string) => page.locator('.db-lane').filter({ has: page.getByRole('button', { name: new RegExp(`^(Collapse|Expand) ${name}$`) }) });
const card = (page: Page, name: string) => page.locator(`.db-card[aria-label="${name}"]`);
const laneCards = (page: Page, name: string) => lane(page, name).locator('.db-card .bs-filename');
const laneOptions = (page: Page, name: string) => lane(page, name).getByRole('button', { name: `Options for ${name}`, exact: true });
const menu = (page: Page, name: string) => page.locator('.menu-item').filter({ hasText: name }).last();

async function board(page: Page) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await boot(page);
  await seedProjects(page);
  await openFile(page, path);
  await showBoard(page);
}

// A narrow screen replaces the view tabs with a single view switch.
async function showBoard(page: Page) {
  const tab = page.locator('.db-tab').filter({ hasText: 'Board' });
  const compact = page.getByRole('button', { name: /^Switch view:/ });
  await expect(tab.or(compact).first()).toBeVisible();
  if (await tab.isVisible()) await tab.click();
  else {
    await compact.click();
    await page.locator('.menu-item, .sheet-row', { hasText: 'Board' }).click();
  }
  await expect(page.getByRole('region', { name: 'Board groups' })).toBeVisible();
}

async function drag(page: Page, from: Locator, to: Locator, position: { x: number; y: number }, during?: () => Promise<void>) {
  await from.scrollIntoViewIfNeeded();
  await to.scrollIntoViewIfNeeded();
  const source = (await from.boundingBox())!;
  const target = (await to.boundingBox())!;
  await page.mouse.move(source.x + source.width / 2, source.y + source.height / 2);
  await page.mouse.down();
  await page.mouse.move(target.x + target.width * position.x, target.y + target.height * position.y, { steps: 10 });
  await during?.();
  await page.mouse.up();
}

async function reloadBoard(page: Page) {
  await page.reload();
  await page.waitForSelector('.ws-root');
  await page.waitForFunction(() => !!window.__tessera);
  await page.evaluate(() => window.__tessera!.metadata.ready);
  await expect(page.locator('.db-board')).toBeVisible();
}

test('reorders cards with a pointer and reloads the manual order', async ({ app: page }) => {
  await board(page);
  const note = await read(page, 'Tracker/Bike repair day.md');
  await drag(page, card(page, 'Bike repair day').locator('.db-card-title'), card(page, 'Mural'), { x: 0.5, y: 0.9 }, async () => {
    await expect(lane(page, 'Done').locator('.db-lane-insertion')).toBeVisible();
    await expect(page.locator('.db-board-ghost')).toContainText('Bike repair day');
  });
  await expect(laneCards(page, 'Done')).toHaveText(['Mural', 'Bike repair day']);
  expect(await read(page, 'Tracker/Bike repair day.md')).toBe(note);
  await expect.poll(() => read(page, path)).toContain('cardOrder:');
  await reloadBoard(page);
  await expect(laneCards(page, 'Done')).toHaveText(['Mural', 'Bike repair day']);
  await page.getByRole('button', { name: 'Board options' }).click();
  await menu(page, 'View sort').click();
  await expect(laneCards(page, 'Done')).toHaveText(['Bike repair day', 'Mural']);
});

test('follows ordered paths across rename, move and deletion', async ({ app: page }) => {
  await board(page);
  await drag(page, card(page, 'Bike repair day').locator('.db-card-title'), card(page, 'Mural'), { x: 0.5, y: 0.9 });
  await expect(laneCards(page, 'Done')).toHaveText(['Mural', 'Bike repair day']);
  await expect.poll(() => read(page, path)).toContain('cardOrder:');
  const original = await read(page, path);
  await openFile(page, 'Tracker/Seed swap.md');
  await page.evaluate(() => window.__tessera!.files.rename('Tracker/Mural.md', 'Tracker/Archive/Zine.md'));
  await openFile(page, path);
  await page.locator('.db-tab').filter({ hasText: 'Board' }).click();
  await expect(laneCards(page, 'Done')).toHaveText(['Zine', 'Bike repair day']);
  await page.waitForTimeout(450);
  expect(await read(page, path)).toBe(original);
  await lane(page, 'Done').getByRole('button', { name: 'Collapse Done' }).click();
  await expect.poll(() => read(page, path)).toContain('Tracker/Archive/Zine.md');
  await lane(page, 'Done').getByRole('button', { name: 'Expand Done' }).click();
  await expect.poll(() => read(page, path)).toContain('collapsed: []');
  await page.evaluate(() => window.__tessera!.vault.delete('Tracker/Archive/Zine.md', 'permanent'));
  await expect(laneCards(page, 'Done')).toHaveText(['Bike repair day']);
  await expect.poll(() => read(page, path)).toContain('Tracker/Archive/Zine.md');
  await lane(page, 'Done').getByRole('button', { name: 'Collapse Done' }).click();
  await expect.poll(() => read(page, path)).not.toContain('Tracker/Archive/Zine.md');
});

test('adds a lane inline and drops a card using the touch grip', async ({ app: page, context }) => {
  await board(page);
  await page.locator('.db-board').focus();
  await page.keyboard.press('End');
  await page.getByRole('button', { name: 'Add lane' }).click();
  await page.getByRole('textbox', { name: 'Lane name' }).fill('Review');
  await page.getByRole('textbox', { name: 'Lane name' }).press('Enter');
  await expect(lane(page, 'Review')).toContainText('No cards yet');
  await page.locator('.db-board').focus();
  await page.keyboard.press('Home');
  const grip = card(page, 'Bike repair day').getByRole('button', { name: 'Move Bike repair day' });
  const from = (await grip.boundingBox())!;
  const to = (await card(page, 'Mural').boundingBox())!;
  const cdp = await context.newCDPSession(page);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: from.x + from.width / 2, y: from.y + from.height / 2 }] });
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: to.x + to.width / 2, y: to.y + to.height * 0.9 }] });
  await expect(lane(page, 'Done').locator('.db-lane-insertion')).toBeVisible();
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await expect(laneCards(page, 'Done')).toHaveText(['Mural', 'Bike repair day']);
});

test('moves a selected block across lanes and records one undo and redo', async ({ app: page }) => {
  await board(page);
  await card(page, 'Bike repair day').locator('.db-card-title .bs-filename').click({ modifiers: ['ControlOrMeta'] });
  await card(page, 'Mural').locator('.db-card-title .bs-filename').click({ modifiers: ['Shift'] });
  await expect(page.getByRole('button', { name: '2 selected' })).toBeVisible();
  await drag(page, card(page, 'Bike repair day').locator('.db-card-title'), card(page, 'Seed swap'), { x: 0.5, y: 0.12 });
  await expect(laneCards(page, 'Blocked')).toHaveText(['Bike repair day', 'Mural', 'Seed swap']);
  for (const note of ['Bike repair day', 'Mural']) expect(await read(page, `Tracker/${note}.md`)).toContain('status: Blocked');
  await card(page, 'Seed swap').focus();
  await page.keyboard.press('ControlOrMeta+z');
  await expect(laneCards(page, 'Done')).toHaveText(['Bike repair day', 'Mural']);
  await expect(laneCards(page, 'Blocked')).toHaveText(['Seed swap']);
  await page.keyboard.press('ControlOrMeta+Shift+Z');
  await expect(laneCards(page, 'Blocked')).toHaveText(['Bike repair day', 'Mural', 'Seed swap']);
});

test('picks up, cancels and drops a card with the keyboard', async ({ app: page }) => {
  await board(page);
  await card(page, 'Mural').focus();
  await page.keyboard.press('Space');
  await page.keyboard.press('ArrowUp');
  await expect(page.locator('.db-board-sr[role=status]')).toHaveText('Done, position 1');
  await page.keyboard.press('Escape');
  await expect(card(page, 'Mural')).toBeFocused();
  await expect(laneCards(page, 'Done')).toHaveText(['Bike repair day', 'Mural']);
  await page.keyboard.press('Space');
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('Enter');
  await expect(laneCards(page, 'Done')).toHaveText(['Mural', 'Bike repair day']);
  await expect(card(page, 'Mural')).toBeFocused();
  await page.keyboard.press('Space');
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('Enter');
  await expect(laneCards(page, 'Blocked')).toHaveText(['Mural', 'Seed swap']);
});

test('reorders, collapses and hides lanes and restores them from Board options', async ({ app: page }) => {
  await board(page);
  await drag(page, lane(page, 'Done').locator('.db-lane-grip'), lane(page, 'Blocked').locator('.db-lane-head'), { x: 0.1, y: 0.5 });
  await expect(page.locator('.db-lane').first()).toHaveAttribute('data-lane', 'value:Done');
  await laneOptions(page, 'Done').click();
  await menu(page, 'Move lane right').click();
  await expect(page.locator('.db-lane').first()).toHaveAttribute('data-lane', 'value:Blocked');
  await lane(page, 'Done').getByRole('button', { name: 'Collapse Done' }).click();
  await expect(lane(page, 'Done')).toHaveClass(/is-collapsed/);
  await drag(page, card(page, 'Seed swap').locator('.db-card-title'), lane(page, 'Done'), { x: 0.5, y: 0.5 });
  await expect.poll(() => read(page, 'Tracker/Seed swap.md')).toContain('status: Done');
  await expect.poll(() => read(page, path)).toContain('collapsed:');
  await reloadBoard(page);
  await expect(lane(page, 'Done').getByRole('button', { name: 'Expand Done' })).toBeVisible();
  await laneOptions(page, 'Done').click();
  await menu(page, 'Hide lane').click();
  await expect(lane(page, 'Done')).toHaveCount(0);
  await page.getByRole('button', { name: 'Board options' }).click();
  await menu(page, 'Show hidden lanes').hover();
  await menu(page, 'Done').click();
  await expect(lane(page, 'Done').getByRole('button', { name: 'Expand Done' })).toBeVisible();
});

test('filters by title and properties, then clears the temporary filters', async ({ app: page }) => {
  await board(page);
  const before = await read(page, path);
  await page.getByRole('button', { name: 'Quick filter' }).click();
  const panel = page.getByRole('dialog', { name: 'Quick filter' });
  await panel.getByRole('textbox', { name: 'Card title' }).fill('garden');
  await expect(laneCards(page, 'In progress')).toHaveText(['Rooftop garden']);
  await panel.getByRole('combobox', { name: 'Quick filter property 1' }).selectOption('note.impact');
  await panel.getByRole('textbox', { name: 'Quick filter value 1' }).fill('medium');
  await expect(laneCards(page, 'In progress')).toHaveCount(0);
  await panel.getByRole('textbox', { name: 'Card title' }).clear();
  await panel.getByRole('combobox', { name: 'Quick filter property 2' }).selectOption('note.effort');
  await panel.getByRole('textbox', { name: 'Quick filter value 2' }).fill('2.5');
  await expect(laneCards(page, 'In progress')).toHaveText(['Newsletter']);
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Clear quick filters' }).click();
  await expect(laneCards(page, 'In progress')).toHaveText(['Newsletter', 'Rooftop garden']);
  expect(await read(page, path)).toBe(before);
});

test('persists a work-in-progress limit and previews a lane rename', async ({ app: page }) => {
  await board(page);
  await laneOptions(page, 'Done').click();
  await menu(page, 'Work-in-progress limit').click();
  await page.getByRole('dialog').getByRole('textbox').fill('1');
  await page.getByRole('button', { name: 'Save limit' }).click();
  await expect(lane(page, 'Done').locator('.db-lane-limit')).toHaveClass(/is-exceeded/);
  await expect.poll(() => read(page, path)).toContain('limits:');
  await reloadBoard(page);
  await expect(lane(page, 'Done').locator('.db-lane-counts')).toHaveAttribute('title', '2 cards, limit 1, limit exceeded');
  await page.getByRole('button', { name: 'Quick filter' }).click();
  await page.getByRole('textbox', { name: 'Card title' }).fill('Mural');
  await expect(lane(page, 'Done').locator('.db-lane-count')).toContainText('1 of 2');
  await expect(lane(page, 'Done').locator('.db-lane-limit')).toContainText('Limit 1');
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Clear quick filters' }).click();
  await laneOptions(page, 'Done').click();
  await menu(page, 'Rename lane').click();
  await page.getByRole('dialog').getByRole('textbox').fill('Shipped');
  await page.getByRole('button', { name: 'Preview rename' }).click();
  await expect(page.getByRole('dialog')).toContainText('changes in 2 notes');
  await page.getByRole('button', { name: 'Rename lane' }).click();
  await expect(laneCards(page, 'Shipped')).toHaveText(['Bike repair day', 'Mural']);
  await expect(lane(page, 'Shipped').locator('.db-lane-limit')).toHaveClass(/is-exceeded/);
  expect(await read(page, 'Tracker/Mural.md')).toContain('status: Shipped');
});

test('edits properties on a card and creates a card from the view template', async ({ app: page }) => {
  await boot(page);
  await seedProjects(page);
  await seed(page, {
    'Templates/Work card.md': '---\nstatus: Template status\n---\n# A template for new work\n',
    [path]: (await read(page, path)).replace('  - type: cards', '    tessera:\n      template: Templates/Work card.md\n  - type: cards'),
  });
  await openFile(page, path);
  await showBoard(page);
  await card(page, 'Seed swap').getByRole('button', { name: 'Edit impact' }).focus();
  await page.keyboard.press('Enter');
  await page.getByRole('textbox', { name: 'Edit impact' }).fill('High');
  await page.keyboard.press('Enter');
  await expect.poll(() => read(page, 'Tracker/Seed swap.md')).toContain('impact: High');
  await lane(page, 'Blocked').getByRole('button', { name: 'New page in Blocked' }).click();
  await expect(page.getByRole('region', { name: 'Side peek: Untitled' })).toContainText('A template for new work');
  expect(await read(page, 'Tracker/Untitled.md')).toContain('status: Blocked');
});

test('drops into None and refuses a note changed after pickup', async ({ app: page }) => {
  await board(page);
  await page.evaluate(() => window.__tessera!.workspace.toggleSidebar('left', false));
  const mural = 'Tracker/Mural.md';
  await drag(page, card(page, 'Mural').locator('.db-card-title'), lane(page, 'None'), { x: 0.5, y: 0.4 });
  await expect(laneCards(page, 'None')).toHaveText(['Mural']);
  expect(await read(page, mural)).not.toContain('status:');
  await card(page, 'Mural').focus();
  await page.keyboard.press('Control+z');
  await expect(laneCards(page, 'Done')).toHaveText(['Bike repair day', 'Mural']);
  await drag(page, card(page, 'Mural').locator('.db-card-title'), lane(page, 'Blocked'), { x: 0.5, y: 0.6 }, async () => {
    const changed = (await read(page, mural)).replace('status: Done', 'status: In progress');
    await page.evaluate(([path, text]) => window.__tessera!.vault.modify(path, text), [mural, changed]);
  });
  await expect(page.getByText('A page changed before it could be edited', { exact: true }).first()).toBeVisible();
  expect(await read(page, mural)).toContain('status: In progress');
});

test('cancels pointer and keyboard pickup when the window or board loses focus', async ({ app: page }) => {
  await board(page);
  const original = await read(page, path);
  const moving = page.locator('.db-board-shell');
  const pickup = () => drag(page, card(page, 'Mural').locator('.db-card-title'), lane(page, 'Blocked'), { x: 0.5, y: 0.6 }, async () => {
    await expect(moving).toHaveClass(/is-moving/);
    await expect(lane(page, 'Blocked').locator('.db-lane-insertion')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(moving).not.toHaveClass(/is-moving/);
  });
  await pickup();
  await drag(page, card(page, 'Mural').locator('.db-card-title'), lane(page, 'Blocked'), { x: 0.5, y: 0.6 }, async () => {
    await expect(moving).toHaveClass(/is-moving/);
    await page.evaluate(() => window.dispatchEvent(new Event('blur')));
    await expect(moving).not.toHaveClass(/is-moving/);
  });
  await card(page, 'Mural').focus();
  await page.keyboard.press('Space');
  await expect(moving).toHaveClass(/is-moving/);
  await page.getByRole('button', { name: 'Quick filter', exact: true }).focus();
  await expect(moving).not.toHaveClass(/is-moving/);
  await card(page, 'Mural').focus();
  await page.keyboard.press('Space');
  await page.evaluate(() => window.dispatchEvent(new Event('blur')));
  await expect(moving).not.toHaveClass(/is-moving/);
  await expect(laneCards(page, 'Done')).toHaveText(['Bike repair day', 'Mural']);
  expect(await read(page, path)).toBe(original);
});

test('checks folder move collisions and undoes a folder drop', async ({ app: page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await boot(page);
  await seed(page, {
    'Folders/Incoming/Sample.md': '# Incoming design',
    'Folders/Review/Sample.md': '# Existing design',
    'Folders/Review/Review.md': '# Review',
    'Folders.base': `filters: { and: ['file.inFolder("Folders")', 'file.ext == "md"'] }
views: [{ type: kanban, name: Folders, groupBy: { property: file.folder }, order: [file.name] }]
`,
  });
  await openFile(page, 'Folders.base');
  const source = page.locator('[data-board-card="Folders/Incoming/Sample.md"] .db-card-title');
  const destination = lane(page, 'Folders/Review');
  await expect(source).toBeVisible();
  await drag(page, source, destination, { x: 0.5, y: 0.55 });
  await expect(page.getByText(/destination already exists/).first()).toBeVisible();
  expect(await read(page, 'Folders/Review/Sample.md')).toBe('# Existing design');
  expect(await read(page, 'Folders/Incoming/Sample.md')).toBe('# Incoming design');
  await page.evaluate(() => window.__tessera!.vault.delete('Folders/Review/Sample.md', 'permanent'));
  await expect(destination.locator('[data-board-card="Folders/Review/Sample.md"]')).toHaveCount(0);
  await drag(page, source, destination, { x: 0.5, y: 0.55 });
  await expect.poll(() => read(page, 'Folders/Review/Sample.md').catch(() => '')).toBe('# Incoming design');
  await page.locator('.db-board').focus();
  await page.keyboard.press('Control+z');
  await expect.poll(() => read(page, 'Folders/Incoming/Sample.md').catch(() => '')).toBe('# Incoming design');
  await expect(destination.locator('[data-board-card="Folders/Review/Sample.md"]')).toHaveCount(0);
});

test('shares renamed order with a file embed and disables saved board edits in a code block', async ({ app: page }) => {
  await board(page);
  const embedded = 'Tracker/Embedded.md';
  const block = `# Embedded boards

![[Tracker.base#Board]]

\`\`\`base
filters: { and: ['file.inFolder("Tracker")', 'file.ext == "md"'] }
views: [{ type: kanban, name: Inline, groupBy: { property: note.status }, order: [file.name] }]
\`\`\`
`;
  await seed(page, { [embedded]: block });
  await card(page, 'Mural').focus();
  await page.keyboard.press('Space');
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('Enter');
  await expect.poll(() => read(page, path)).toContain('cardOrder:');
  await page.evaluate(() => window.__tessera!.files.rename('Tracker/Mural.md', 'Tracker/Zine.md'));
  await expect(laneCards(page, 'Done')).toHaveText(['Zine', 'Bike repair day']);
  await page.locator('.db-board').focus();
  await page.keyboard.press('Control+z');
  await expect(laneCards(page, 'Done')).toHaveText(['Bike repair day', 'Zine']);
  await page.keyboard.press('Control+Shift+Z');
  await expect(laneCards(page, 'Done')).toHaveText(['Zine', 'Bike repair day']);
  await page.evaluate((path) => window.__tessera!.workspace.openFile(path, { state: { mode: 'reading' } }), embedded);
  const file = page.locator('.md-embed-base > .db-root:visible').first();
  const inline = page.locator('.bs-codeblock > .db-root:visible').first();
  await expect(file.locator('[data-lane="value:Done"] .bs-filename')).toHaveText(['Zine', 'Bike repair day']);
  await expect(inline.getByRole('button', { name: 'Board options' })).toBeDisabled();
  await expect(inline.getByRole('button', { name: 'Collapse Done' })).toBeDisabled();
  await expect(inline.getByRole('button', { name: 'Move Zine' })).toHaveCount(0);
  await file.getByRole('button', { name: 'Collapse Done' }).click();
  await expect.poll(() => read(page, path)).toContain('collapsed:');
  expect(await read(page, embedded)).toBe(block);
});

test('reviews Mosaic and the other built-in themes in light and dark', async ({ app: page }, info) => {
  await board(page);
  await addImage(page, 'Tracker/garden.png');
  const tasks = Object.fromEntries(Array.from({ length: 30 }, (_, i) => {
    const titles = [
      'Rewrite the onboarding checklist for weekend volunteers', 'Send the planting guide',
      'Book the library meeting room', 'Confirm bike workshop dates', 'Put up signs at the tool library',
      'Review the accessibility checklist', 'Ask printers for estimates', 'Finish the summer newsletter',
    ];
    const label = i < 14 ? 'Done' : i < 20 ? 'Blocked' : i < 25 ? 'In progress' : 'Planned';
    const name = `${titles[i % titles.length]}${i >= titles.length ? ` ${i + 1}` : ''}`;
    return [`Tracker/${name}.md`, `---\nstatus: ${label}\ndue: 2026-12-0${i % 5 + 1}\ntags: [studio]\nowner: "[[Ada]]"\n---\n# ${name}\n`];
  }));
  await seed(page, {
    ...tasks,
    'Tracker/Rooftop garden.md': (await read(page, 'Tracker/Rooftop garden.md')).replace('status: In progress', 'status: In progress\ncover: "[[garden.png]]"'),
    [path]: (await read(page, path)).replace(
      '      - impact\n      - due\n      - owner\n  - type: cards',
      '      - tags\n      - due\n      - owner\n    image: cover\n    tessera:\n      board:\n        laneOrder: ["value:Done", "value:In progress", "value:Blocked", "value:Planned", "empty"]\n        limits: { "value:Done": 3 }\n  - type: cards',
    ),
  });
  await expect(card(page, 'Rooftop garden').locator('img')).toBeVisible();
  for (const skin of ['builtin:mosaic', '', 'builtin:editorial', 'builtin:instrument']) {
    for (const mode of ['light', 'dark'] as const) {
      await setTheme(page, skin, mode);
      for (const [width, height] of [[1440, 900], [900, 700]]) {
        await page.setViewportSize({ width, height });
        await expect(page.locator('.db-board')).toBeVisible();
        if (width === 1440) {
          // The board lays out again after a theme or viewport change, so the count is polled.
          await expect.poll(() => lane(page, 'Done').locator('.db-lane-body').evaluate((el) => {
            const bottom = el.getBoundingClientRect().bottom;
            return Array.from(el.querySelectorAll('.db-card')).filter((card) => card.getBoundingClientRect().bottom <= bottom).length;
          })).toBeGreaterThanOrEqual(7);
        }
        const clipped = await page.locator('.db-card:visible').evaluateAll((cards) => cards.some((el) => el.scrollHeight > el.clientHeight + 2));
        expect(clipped, `${skin || 'plain'} ${mode} ${width}`).toBe(false);
        if (skin === 'builtin:mosaic') await page.screenshot({ path: info.outputPath(`board-mosaic-${mode}-${width}x${height}.png`), animations: 'disabled' });
      }
    }
  }
  const scroller = page.getByRole('region', { name: 'Board groups' });
  await setTheme(page, 'builtin:mosaic', 'light');
  await expect(scroller.locator('..')).toHaveClass(/has-right-overflow/);
  await lane(page, 'Done').getByRole('button', { name: 'Collapse Done' }).click();
  expect(await scroller.evaluate((el) => el.scrollLeft)).toBe(0);
  await page.getByRole('button', { name: 'Quick filter' }).click();
  await page.getByRole('textbox', { name: 'Card title' }).fill('garden');
  await expect(lane(page, 'Done').locator('.db-lane-count')).toContainText('0 of 16');
  expect(await scroller.evaluate((el) => el.scrollLeft)).toBe(0);
  await page.keyboard.press('Escape');
  await page.screenshot({ path: info.outputPath('board-mosaic-light-filtered-collapsed.png'), animations: 'disabled' });
});
