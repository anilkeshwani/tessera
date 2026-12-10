import type { Page } from '@playwright/test';
import type { Call, LibraryEntry } from '../../src/features/diagrams/protocol';
import type { DiagramSession } from '../../src/features/diagrams/session';
import { boot, expect, seed, test } from './panes_harness';

const SHAPE = '<mxCell id="shape" value="Original shape" vertex="1" parent="1"><mxGeometry width="120" height="60" as="geometry"/></mxCell>';
const MODEL = `<mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/>${SHAPE}</root></mxGraphModel>`;
const DIAGRAM = `<mxfile><diagram id="page" name="Page 1">${MODEL}</diagram></mxfile>`;
const FRAME = '.dg-stage iframe';
const ENTRY: LibraryEntry = { id: 'probe', title: 'Probe', tags: '', xml: MODEL, width: 120, height: 60 };
const CALLS: Call[] = [
  { t: 'call', id: 1, method: 'insert', args: [ENTRY, null] },
  { t: 'call', id: 2, method: 'getXml', args: [] },
];

async function expectOriginalShape(page: Page): Promise<void> {
  const shape = await page.locator('.dg-stage').evaluate(async (el: HTMLElement & { dgSession: DiagramSession }) => {
    const xml = await el.dgSession.engine.call('getXml');
    const doc = new DOMParser().parseFromString(xml, 'application/xml');
    return Array.from(doc.querySelectorAll('mxCell[vertex="1"]'), (cell) => cell.getAttribute('value'));
  });
  expect(shape).toEqual(['Original shape']);
}

test.describe('diagram engine handshake', () => {
  test.skip(({ isMobile }) => !!isMobile, 'desktop only');

  test.beforeEach(async ({ app: page }) => {
    await boot(page);
    await seed(page, { 'Handshake.drawio': DIAGRAM });
    await page.evaluate(() => window.__tessera!.workspace.openFile('Handshake.drawio'));
    await expect(page.locator('.dg-rail')).toBeVisible({ timeout: 30_000 });
    await expectOriginalShape(page);
  });

  test('the frame ignores a second connect from the app', async ({ app: page }) => {
    const messages = await page.locator(FRAME).evaluate(async (frame: HTMLIFrameElement, calls) => {
      const channel = new MessageChannel();
      const messages: unknown[] = [];
      channel.port1.onmessage = (e) => messages.push(e.data);
      frame.contentWindow!.postMessage({ t: 'connect' }, '*', [channel.port2]);
      for (const call of calls) channel.port1.postMessage(call);
      await new Promise((resolve) => setTimeout(resolve, 1_000));
      channel.port1.close();
      return messages;
    }, CALLS);
    expect(messages).toEqual([]);
    await expectOriginalShape(page);
  });

  test('a sibling frame cannot claim a channel from the app or diagram', async ({ app: page }) => {
    const targetIndex = await page.locator(FRAME).evaluate((target: HTMLIFrameElement) => {
      const index = Array.from(window.frames).indexOf(target.contentWindow!);
      const sibling = document.createElement('iframe');
      sibling.id = 'dg-handshake-sibling';
      sibling.sandbox.add('allow-scripts');
      sibling.src = target.src;
      document.body.append(sibling);
      return index;
    });
    expect(targetIndex).toBeGreaterThanOrEqual(0);

    const sibling = page.frameLocator('#dg-handshake-sibling');
    await expect(sibling.locator('.geDiagramContainer')).toBeAttached({ timeout: 30_000 });
    const received = await sibling.locator('body').evaluate(async (_body, { targetIndex, calls }) => {
      const messages: unknown[] = [];
      const receiveConnect = (e: MessageEvent) => {
        if (e.data?.t !== 'connect') return;
        messages.push(e.data);
        for (const port of e.ports) port.close();
      };
      window.addEventListener('message', receiveConnect);
      // Numeric frame lookup works across opaque origins and keeps the sibling as the sender.
      const channels = [parent, parent.frames[targetIndex]].map((target) => {
        const channel = new MessageChannel();
        channel.port1.onmessage = (e) => messages.push(e.data);
        target.postMessage({ t: 'hello' }, '*');
        target.postMessage({ t: 'connect' }, '*', [channel.port2]);
        for (const call of calls) channel.port1.postMessage(call);
        return channel.port1;
      });
      await new Promise((resolve) => setTimeout(resolve, 1_000));
      window.removeEventListener('message', receiveConnect);
      for (const port of channels) port.close();
      return messages;
    }, { targetIndex, calls: CALLS });
    expect(received).toEqual([]);
    await expectOriginalShape(page);
  });

  test('a late hello from the diagram frame gets no second port', async ({ app: page }) => {
    const connects = await page.frameLocator(FRAME).locator('body').evaluate(async () => {
      const connects: number[] = [];
      const onMessage = (e: MessageEvent) => {
        if (e.source !== window.parent || e.data?.t !== 'connect') return;
        connects.push(e.ports.length);
        for (const port of e.ports) port.close();
      };
      window.addEventListener('message', onMessage);
      window.parent.postMessage({ t: 'hello' }, '*');
      await new Promise((resolve) => setTimeout(resolve, 1_000));
      window.removeEventListener('message', onMessage);
      return connects;
    });
    expect(connects).toEqual([]);
    await expectOriginalShape(page);
  });
});
