import type { Page } from '@playwright/test';
import { readDiagram } from '../../src/features/diagrams/model/reader';
import type { DiagramSession } from '../../src/features/diagrams/session';
import { boot, expect, seed, test } from './panes_harness';

const EMPTY = `<mxfile><diagram id="p" name="Page 1"><mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/></root></mxGraphModel></diagram></mxfile>`;
const RECTANGLE = '.dg-rail-btn[data-tool="rect"]';

declare global {
  interface Window {
    __offline?: { online: boolean; listeners: number; failedWrites: number; emit(): void };
  }
}

/** Makes the in-memory vault behave like a remote one whose connection is down until `emit()`. */
async function goOffline(page: Page): Promise<void> {
  await page.evaluate(() => {
    const fs = window.__tessera!.vault.fs as unknown as Record<string, unknown> & { writeText: (...a: unknown[]) => Promise<unknown> };
    const id = 'offline-test';
    const callbacks = new Set<(vid: string, st: { state: string }) => void>();
    const state = { online: false, listeners: 0, failedWrites: 0, emit: () => {} };
    state.emit = () => {
      state.online = true;
      for (const cb of [...callbacks]) cb(id, { state: 'connected' });
    };
    window.__offline = state;
    Object.defineProperty(fs, 'kind', { value: 'remote', configurable: true });
    fs.vault = { id };
    const write = fs.writeText.bind(fs);
    fs.writeText = async (...args: unknown[]) => {
      if (!state.online) {
        state.failedWrites++;
        throw Object.assign(new Error('EDISCONNECTED: the remote vault is offline'), { code: 'EDISCONNECTED' });
      }
      return write(...args);
    };
    Object.defineProperty(window, 'tesseraNative', {
      configurable: true,
      value: {
        remote: {
          onStatus: (cb: (vid: string, st: { state: string }) => void) => {
            callbacks.add(cb);
            state.listeners++;
            return () => {
              if (callbacks.delete(cb)) state.listeners--;
            };
          },
          status: async () => ({ state: state.online ? 'connected' : 'disconnected' }),
        },
      },
    });
  });
}

const vertexCount = (xml: string) => {
  const doc = readDiagram(xml);
  if ('error' in doc) throw new Error(doc.error);
  return doc.pages.flatMap((p) => p.cells).filter((c) => c.kind === 'vertex').length;
};

test.describe('diagram saves on a remote vault that is offline', () => {
  test.skip(({ isMobile }) => !!isMobile, 'desktop only');

  test('an edit pending when the tab closes lands after the connection returns', async ({ app: page }) => {
    const path = 'Offline.drawio';
    await boot(page);
    await seed(page, { [path]: EMPTY });
    await page.evaluate((p) => window.__tessera!.workspace.openFile(p), path);
    await expect(page.locator('.dg-rail:visible')).toBeVisible({ timeout: 30_000 });
    await goOffline(page);
    // Hold the save so the edit is still pending when the tab closes.
    const stage = page.locator('.dg-stage:visible');
    await stage.evaluate((el: HTMLElement & { dgSession: DiagramSession }) => {
      const s = el.dgSession as unknown as { armSave(d: number): void; held?: (d: number) => void };
      s.held = s.armSave.bind(s);
      s.armSave = () => s.held!(600_000);
    });
    await page.locator(RECTANGLE).evaluate((button: HTMLButtonElement) => button.click());
    await expect.poll(() => stage.evaluate((el: HTMLElement & { dgSession: DiagramSession }) => el.dgSession.isDirty())).toBe(true);
    await page.evaluate(() => window.__tessera!.workspace.activeLeaf()!.close());

    // The closing save found the server unreachable and keeps its text, waiting for the connection.
    await expect.poll(() => page.evaluate(() => window.__offline!.failedWrites), { timeout: 20_000 }).toBeGreaterThan(0);
    await expect.poll(() => page.evaluate(() => window.__offline!.listeners), { timeout: 10_000 }).toBe(1);
    expect(vertexCount(await page.evaluate((p) => window.__tessera!.vault.read(p), path))).toBe(0);

    await page.evaluate(() => window.__offline!.emit());
    await expect.poll(async () => vertexCount(await page.evaluate((p) => window.__tessera!.vault.read(p), path)), { timeout: 20_000 }).toBe(1);
    await expect.poll(() => page.evaluate(() => window.__offline!.listeners)).toBe(0);
  });

  test('a write already waiting for the connection survives closing the tab', async ({ app: page }) => {
    const path = 'OfflineWaiting.drawio';
    await boot(page);
    await seed(page, { [path]: EMPTY });
    await page.evaluate((p) => window.__tessera!.workspace.openFile(p), path);
    await expect(page.locator('.dg-rail:visible')).toBeVisible({ timeout: 30_000 });
    await goOffline(page);
    await page.locator(RECTANGLE).evaluate((button: HTMLButtonElement) => button.click());
    // The normal save runs, finds the server unreachable and waits for the connection.
    await expect.poll(() => page.evaluate(() => window.__offline!.listeners), { timeout: 30_000 }).toBe(1);
    await page.evaluate(() => window.__tessera!.workspace.activeLeaf()!.close());
    await expect(page.locator('.dg-stage:visible')).toHaveCount(0);
    // The closing flush may still be running a second save; polled, the wait settles on one listener.
    await expect.poll(() => page.evaluate(() => window.__offline!.listeners), { timeout: 10_000 }).toBe(1);
    // Closing the tab does not cancel the wait: the connection returns and the text lands (the 30 s retry timer is far outside the poll below).
    expect(vertexCount(await page.evaluate((p) => window.__tessera!.vault.read(p), path))).toBe(0);
    await page.evaluate(() => window.__offline!.emit());
    await expect.poll(async () => vertexCount(await page.evaluate((p) => window.__tessera!.vault.read(p), path)), { timeout: 20_000 }).toBe(1);
    // The text that landed is the newest one: no older retry overwrote it or moved it to a conflict copy.
    expect(await page.evaluate(() => window.__tessera!.vault.files().map((f) => f.path).filter((p) => p.includes('conflict')))).toEqual([]);
  });
});
