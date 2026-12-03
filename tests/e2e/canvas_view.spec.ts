import { expect, test, type Page } from '@playwright/test';
import { bundleCanvasFixture, ORIGIN, routeCanvasFixture, type FixtureBundle } from './canvas_bundle';

const SHOTS = process.env.CANVAS_SHOTS_DIR;
let bundle: FixtureBundle;

test.beforeAll(async () => {
  bundle = await bundleCanvasFixture();
});

async function shot(page: Page, name: string) {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png` });
}

async function open(page: Page, query = '') {
  await page.goto(`${ORIGIN}/${query}`);
  await page.waitForFunction(() => (window as any).__canvasFixture?.ready);
  await page.waitForSelector('.cv-node');
  await page.waitForTimeout(300);
}

async function frameTimes(page: Page, action: () => Promise<void>): Promise<{ frames: number; avg: number; p95: number; max: number }> {
  await page.evaluate(() => {
    const w = window as any;
    w.__frames = [];
    let last = performance.now();
    w.__frameLoop = true;
    const tick = (t: number) => {
      w.__frames.push(t - last);
      last = t;
      if (w.__frameLoop) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  await action();
  const f: number[] = await page.evaluate(() => {
    const w = window as any;
    w.__frameLoop = false;
    return w.__frames.slice(2);
  });
  const sorted = [...f].sort((a, b) => a - b);
  return {
    frames: f.length,
    avg: f.reduce((s, v) => s + v, 0) / f.length,
    p95: sorted[Math.floor(sorted.length * 0.95)],
    max: sorted[sorted.length - 1],
  };
}

// One test per spec file: the sandboxed single-process Chromium cannot host a second test.
test('canvas view renders, edits, saves and pans a large board', async ({ page }, info) => {
  test.setTimeout(120_000);
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await routeCanvasFixture(page.context(), bundle);
  const mobile = info.project.name === 'mobile';

  await open(page);
  await expect(page.locator('.cv-node')).toHaveCount(8);
  await expect(page.locator('.cv-edge')).toHaveCount(4);
  await expect(page.locator('.cv-edge-label')).toHaveCount(2);
  await page.waitForTimeout(400);
  await shot(page, `${info.project.name}-overview`);

  if (!mobile) {
  await expect(page.locator('.cv-node[data-node-id="note"] .cv-scroll')).toContainText('Participants sketched routes');
  await expect(page.locator('.cv-node[data-node-id="note"] .cv-scroll')).not.toContainText('Quiet start');
  await expect(page.locator('.cv-node[data-node-id="bad"] a')).toHaveCount(0);
  await expect(page.locator('.cv-node[data-node-id="bad"] iframe')).toHaveCount(0);
  await expect(page.locator('.cv-node[data-node-id="web"] a.cv-file-open')).toHaveAttribute('href', 'https://example.com/');
    // Select a card: selection bar and handles appear.
    await page.locator('.cv-node[data-node-id="tip"] .cv-card').click();
    await expect(page.locator('.cv-selbar-inner')).toBeVisible();
    await expect(page.locator('.cv-node[data-node-id="tip"] .cv-resize')).toHaveCount(8);
    await page.locator('.cv-selbar button[aria-label="Color"]').click();
    await shot(page, 'desktop-selected-palette');
    await page.locator('.cv-selbar button[aria-label="Red"]').click();

    // Drag a card, then undo restores it.
    const card = page.locator('.cv-node[data-node-id="tip"]');
    const before = await card.boundingBox();
    await page.mouse.move(before!.x + 150, before!.y + 60);
    await page.mouse.down();
    await page.mouse.move(before!.x + 230, before!.y + 120, { steps: 6 });
    await page.mouse.up();
    const after = await card.boundingBox();
    expect(after!.x - before!.x).toBeGreaterThan(40);
    await page.keyboard.press('ControlOrMeta+z');
    const undone = await card.boundingBox();
    expect(Math.abs(undone!.x - before!.x)).toBeLessThan(2);

    // Double-click empty canvas creates a text card in edit mode; typing then Escape renders it.
    const box = (await page.locator('.cv-viewport').boundingBox())!;
    await page.mouse.dblclick(box.x + box.width - 160, box.y + 120);
    await expect(page.locator('.cv-textarea')).toBeFocused();
    await page.keyboard.type('# New idea\n- first');
    await page.keyboard.press('Enter');
    await page.keyboard.type('second');
    await shot(page, 'desktop-editing');
    await page.keyboard.press('Escape');
    await expect(page.locator('.cv-node:has-text("New idea")')).toHaveCount(1);

    // Connect two cards by dragging from a side handle.
    const q = page.locator('.cv-node[data-node-id="q"]');
    await q.hover();
    const handle = (await q.locator('.cv-connect-bottom').boundingBox())!;
    const target = (await page.locator('.cv-node[data-node-id="note"]').boundingBox())!;
    await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
    await page.mouse.down();
    await page.mouse.move(target.x + target.width / 2, target.y + 12, { steps: 8 });
    await shot(page, 'desktop-connecting');
    await page.mouse.up();
    await expect(page.locator('.cv-edge')).toHaveCount(5);

    // Context menu on the background.
    await page.mouse.click(box.x + 60, box.y + box.height - 120, { button: 'right' });
    await page.waitForTimeout(150);
    await shot(page, 'desktop-context-menu');
    await page.keyboard.press('Escape');

    // Autosave keeps unknown fields and writes the new edge.
    await page.waitForTimeout(900);
    const saved = JSON.parse(await page.evaluate(() => (window as any).__canvasFixture.read('Board.canvas')));
    expect(saved.futureTopLevel).toBe(1);
    expect(saved.nodes.find((n: any) => n.id === 'out').customField).toEqual({ kept: true });
    expect(saved.nodes.find((n: any) => n.id === 'tip').color).toBe('1');
    expect(saved.edges).toHaveLength(5);
    expect(saved.nodes.find((n: any) => n.id === 'bad').url).toBe('javascript:alert(1)');

    // Dark theme look.
    await open(page, '?theme=dark');
    await page.locator('.cv-node[data-node-id="out"] .cv-card').click();
    await page.waitForTimeout(300);
    await shot(page, 'desktop-dark');
  } else {
    await expect(page.locator('.cv-node[data-node-id="tip"] .cv-lite')).toHaveText('Follow up with the three participants who used maps.');
    // Zoom in so cards render in full, then tap selects and double-tap edits.
    await page.locator('.cv-node[data-node-id="tip"] .cv-card').tap();
    await page.evaluate(() => {
      const vp = document.querySelector('.cv-viewport')!;
      vp.dispatchEvent(new KeyboardEvent('keydown', { key: '@', code: 'Digit2', shiftKey: true, bubbles: true }));
    });
    await page.waitForTimeout(300);
    const card = page.locator('.cv-node[data-node-id="tip"] .cv-card');
    await card.tap();
    await expect(page.locator('.cv-node[data-node-id="tip"]')).toHaveClass(/is-selected/);
    await page.waitForTimeout(300);
    await shot(page, 'mobile-selected');
    await card.tap();
    await page.waitForTimeout(60);
    await card.tap();
    await expect(page.locator('.cv-textarea')).toBeVisible();
    await page.keyboard.press('Escape');
    const tb = await page.locator('.cv-toolbar .cv-tool').first().boundingBox();
    expect(tb!.height).toBeGreaterThanOrEqual(40);
  }

  // A 2,000-card board: pan with the wheel and record frame times.
  await open(page, '?n=2000');
  const vp = (await page.locator('.cv-viewport').boundingBox())!;
  await page.mouse.move(vp.x + vp.width / 2, vp.y + vp.height / 2);
  // Zoom to 100% around the top-left so cards render in full detail while panning.
  if (mobile) {
    await page.evaluate(() => {
      const root = document.querySelector<HTMLElement>('.cv-root')!;
      root.focus();
      for (let i = 0; i < 40; i++) root.dispatchEvent(new KeyboardEvent('keydown', { key: '=', bubbles: true }));
    });
  } else await page.locator('.cv-zoom').click();
  await page.waitForTimeout(300);
  const mountedFull = await page.locator('.cv-node').count();
  const full = await frameTimes(page, async () => {
    for (let i = 0; i < 90; i++) {
      await page.mouse.wheel(14, 10);
      await page.waitForTimeout(8);
    }
  });
  const fit = await frameTimes(page, async () => {
    await page.keyboard.press('Shift+Digit1');
    for (let i = 0; i < 60; i++) {
      await page.mouse.wheel(-20, -12);
      await page.waitForTimeout(8);
    }
  });
  const mountedFit = await page.locator('.cv-node').count();
  console.log(`canvas 2000 cards [${info.project.name}] zoomed in: mounted ${mountedFull}, frames ${full.frames}, avg ${full.avg.toFixed(1)} ms, p95 ${full.p95.toFixed(1)} ms, max ${full.max.toFixed(1)} ms`);
  console.log(`canvas 2000 cards [${info.project.name}] zoomed to fit: mounted ${mountedFit}, frames ${fit.frames}, avg ${fit.avg.toFixed(1)} ms, p95 ${fit.p95.toFixed(1)} ms, max ${fit.max.toFixed(1)} ms`);
  await shot(page, `${info.project.name}-big-fit`);
  expect(mountedFull).toBeLessThan(400);
  expect(errors).toEqual([]);
});
