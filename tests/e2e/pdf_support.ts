import type { Page } from '@playwright/test';
import { expect } from './harness';
import { boot } from './skin_acceptance_support';
import { makeSyntheticPdf, type SyntheticPdfOptions } from '../../src/features/pdf/synthetic';

export const PDF_PATH = 'Fieldwork/Field guide.pdf';

/** A small document with an outline, links, an existing highlight and a figure. */
export function guideOptions(pages = 12): SyntheticPdfOptions {
  return {
    pages,
    title: 'Field guide to the glass basin',
    outline: [
      { title: 'Introduction', page: 0 },
      { title: 'Methods', page: 2, children: [{ title: 'Sampling', page: 3 }] },
      { title: 'Results', page: Math.min(pages - 1, 6) },
    ],
    links: [
      { page: 0, rect: [72, 120, 300, 140], toPage: Math.min(pages - 1, 4) },
      { page: 0, rect: [320, 120, 540, 140], uri: 'https://example.com/field-guide' },
    ],
    annotations: [{ page: 1, type: 'highlight', rect: [72, 600, 400, 616], color: [1, 0.85, 0.2], contents: 'Check this against the 2025 survey.', author: 'Reviewer' }],
    figures: [2],
  };
}

export async function writePdf(page: Page, path: string, opts: SyntheticPdfOptions): Promise<void> {
  const bytes = makeSyntheticPdf(opts);
  const b64 = Buffer.from(bytes).toString('base64');
  await page.evaluate(
    async ([p, data]) => {
      const bin = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
      const vault = window.__tessera!.vault;
      if (vault.exists(p)) await vault.modify(p, bin);
      else await vault.create(p, bin);
    },
    [path, b64] as const,
  );
}

/** Boots the synthetic notebook, writes the guide and opens it. */
export async function openGuide(page: Page, opts: { scheme?: 'light' | 'dark'; pages?: number } = {}): Promise<void> {
  await boot(page, opts.scheme ?? 'light');
  await writePdf(page, PDF_PATH, guideOptions(opts.pages));
  await page.evaluate((p) => window.__tessera!.workspace.openFile(p), PDF_PATH);
  await waitForPages(page);
}

export async function waitForPages(page: Page): Promise<void> {
  await expect(page.locator('.pdf-page.is-drawn').first()).toBeVisible({ timeout: 20_000 });
  await expect(page.locator('.pdf-page .textLayer span').first()).toBeAttached({ timeout: 20_000 });
}

/** Selects the text of `phrase` on a page by building a DOM range over the text layer. */
export async function selectPhrase(page: Page, pageNo: number, phrase: string): Promise<void> {
  await page.evaluate(
    ([n, text]) => {
      const layer = document.querySelector(`.pdf-page[data-page="${n}"] .textLayer`)!;
      const walker = document.createTreeWalker(layer, NodeFilter.SHOW_TEXT);
      const nodes: Text[] = [];
      let all = '';
      for (let t = walker.nextNode(); t; t = walker.nextNode()) {
        nodes.push(t as Text);
        all += t.textContent;
      }
      const at = all.indexOf(text);
      if (at < 0) throw new Error(`"${text}" not on page ${n}`);
      const locate = (pos: number): [Text, number] => {
        let acc = 0;
        for (const node of nodes) {
          const len = node.textContent!.length;
          if (pos <= acc + len) return [node, pos - acc];
          acc += len;
        }
        return [nodes[nodes.length - 1], nodes[nodes.length - 1].textContent!.length];
      };
      const [sn, so] = locate(at);
      const [en, eo] = locate(at + text.length);
      const range = document.createRange();
      range.setStart(sn, so);
      range.setEnd(en, eo);
      const sel = getSelection()!;
      sel.removeAllRanges();
      sel.addRange(range);
    },
    [pageNo, phrase] as const,
  );
}
