import type { Page } from '@playwright/test';
import { expect, test } from './harness';
import {
  boot, closeOverlays, command, openGraph, openMainNote, pickTheme, SKIN_IDS, settle, type Scheme,
} from './skin_acceptance_support';
import { artifactName } from './artifact_name';

/*
 * WCAG AA contrast audit of each skin in light and dark: every visible text node on the main, search,
 * palette, graph pane, settings and start screens is measured against its effective background
 * (opaque ancestors composited under any translucent ones; element opacity folded into the text alpha).
 * 4.5:1 for normal text, 3:1 for large text (24px, or 18.66px bold). Disabled controls are exempt.
 */

test.use({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
test.skip(({ isMobile }) => !!isMobile, 'desktop layouts');

interface Finding {
  text: string;
  ratio: number;
  need: number;
  fg: string;
  bg: string;
  where: string;
}

async function audit(page: Page): Promise<{ checked: number; findings: Finding[]; unresolved: number }> {
  return page.evaluate(() => {
    type RGBA = [number, number, number, number];
    const parse = (s: string): RGBA | null => {
      const m = /rgba?\(([^)]+)\)/.exec(s);
      if (m) {
        const p = m[1].split(/[ ,/]+/).filter(Boolean).map(Number);
        return [p[0], p[1], p[2], p.length > 3 ? p[3] : 1];
      }
      const c = document.createElement('canvas').getContext('2d')!;
      c.fillStyle = '#000';
      c.fillStyle = s;
      c.fillRect(0, 0, 1, 1);
      const d = c.getImageData(0, 0, 1, 1).data;
      return [d[0], d[1], d[2], d[3] / 255];
    };
    const over = (top: RGBA, under: [number, number, number]): [number, number, number] => [
      top[0] * top[3] + under[0] * (1 - top[3]),
      top[1] * top[3] + under[1] * (1 - top[3]),
      top[2] * top[3] + under[2] * (1 - top[3]),
    ];
    const lum = (c: number[]) => {
      const f = (v: number) => {
        const s = v / 255;
        return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
      };
      return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]);
    };
    const ratio = (a: number[], b: number[]) => {
      const [l1, l2] = [lum(a), lum(b)].sort((x, y) => y - x);
      return (l1 + 0.05) / (l2 + 0.05);
    };
    const doc = document.documentElement;
    const page = parse(getComputedStyle(doc).backgroundColor) ?? [255, 255, 255, 1];
    const base: [number, number, number] = page[3] > 0 ? [page[0], page[1], page[2]] : [255, 255, 255];
    let unresolved = 0;
    // Candidate backgrounds: one, or one per gradient stop so the worst case is measured. Url images have no known color.
    const effectiveBgs = (el: Element): [number, number, number][] | null => {
      const layers: RGBA[][] = [];
      for (let e: Element | null = el; e; e = e.parentElement) {
        const cs = getComputedStyle(e);
        const c = parse(cs.backgroundColor);
        const img = cs.backgroundImage;
        if (img !== 'none') {
          if (/url\(/.test(img)) return null;
          const split = (v: string) => {
            const out: string[] = [];
            let depth = 0;
            let start = 0;
            for (let i = 0; i < v.length; i++) {
              if (v[i] === '(') depth++;
              else if (v[i] === ')') depth--;
              else if (v[i] === ',' && depth === 0) {
                out.push(v.slice(start, i));
                start = i + 1;
              }
            }
            out.push(v.slice(start));
            return out;
          };
          const sizes = split(cs.backgroundSize);
          split(img).forEach((layer, i) => {
            // A layer sized in pixels is an ornament (a focus tile edge), not a field behind the text.
            if (/\d+(\.\d+)?px/.test(sizes[i % sizes.length] ?? '')) return;
            const stops = [...layer.matchAll(/rgba?\([^)]+\)/g)].map((m) => parse(m[0])!).filter(Boolean);
            if (stops.length) layers.push(stops);
          });
        }
        if (c && c[3] > 0) {
          layers.push([c]);
          if (c[3] >= 1) break;
        }
      }
      let outs: [number, number, number][] = [base];
      for (let i = layers.length - 1; i >= 0; i--) outs = layers[i].flatMap((top) => outs.map((u) => over(top, u)));
      return outs;
    };
    const opacityOf = (el: Element) => {
      let o = 1;
      for (let e: Element | null = el; e; e = e.parentElement) o *= Number(getComputedStyle(e).opacity);
      return o;
    };
    const visible = (el: Element, rect: DOMRect) => {
      if (rect.width < 1 || rect.height < 1 || rect.right < 0 || rect.bottom < 0 || rect.left > innerWidth || rect.top > innerHeight) return false;
      for (let e: Element | null = el; e; e = e.parentElement) {
        const cs = getComputedStyle(e);
        if (cs.display === 'none' || cs.visibility === 'hidden') return false;
        if ((e as HTMLElement).inert) return false;
      }
      return true;
    };
    const exempt = (el: Element) => !!el.closest(':disabled, [aria-disabled="true"], .is-disabled, canvas, svg, .cm-cursor');
    const where = (el: Element) => {
      const parts: string[] = [];
      for (let e: Element | null = el; e && parts.length < 3; e = e.parentElement) {
        parts.push(e.tagName.toLowerCase() + (typeof e.className === 'string' && e.className ? '.' + e.className.trim().split(/\s+/).slice(0, 2).join('.') : ''));
      }
      return parts.join(' < ');
    };
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    const findings: Finding[] = [];
    const seen = new Set<string>();
    let checked = 0;
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const text = (n.textContent ?? '').trim();
      const el = n.parentElement;
      if (!text || !el || ['SCRIPT', 'STYLE', 'NOSCRIPT'].includes(el.tagName)) continue;
      const range = document.createRange();
      range.selectNodeContents(n);
      const rect = range.getBoundingClientRect();
      if (!visible(el, rect) || exempt(el)) continue;
      // Text clipped away by an overflow:hidden ancestor is not visible either.
      let clipped = false;
      for (let e: Element | null = el; e && e !== document.body; e = e.parentElement) {
        const cs = getComputedStyle(e);
        if (cs.overflowX !== 'visible' || cs.overflowY !== 'visible') {
          const r = e.getBoundingClientRect();
          if (rect.right <= r.left || rect.left >= r.right || rect.bottom <= r.top || rect.top >= r.bottom) clipped = true;
        }
      }
      if (clipped) continue;
      const cs = getComputedStyle(el);
      const fgc = parse(cs.color);
      const bgs = effectiveBgs(el);
      if (!fgc || !bgs) {
        unresolved++;
        continue;
      }
      const alpha = fgc[3] * opacityOf(el);
      if (alpha < 0.05) continue;
      const worst = bgs.map((b) => ({ b, f: over([fgc[0], fgc[1], fgc[2], alpha], b) })).sort((x, y) => ratio(x.f, x.b) - ratio(y.f, y.b))[0];
      const bg = worst.b;
      const fg = worst.f;
      const size = parseFloat(cs.fontSize);
      const bold = Number(cs.fontWeight) >= 700;
      const large = size >= 24 || (size >= 18.66 && bold);
      const need = large ? 3 : 4.5;
      const r = ratio(fg, bg);
      checked++;
      if (r + 1e-6 < need) {
        const key = `${text}|${where(el)}|${fg.map(Math.round)}|${bg.map(Math.round)}`;
        if (seen.has(key)) continue;
        seen.add(key);
        findings.push({ text: text.slice(0, 40), ratio: Math.round(r * 100) / 100, need, fg: fg.map(Math.round).join(','), bg: bg.map(Math.round).join(','), where: where(el) });
      }
    }
    return { checked, findings, unresolved };
  });
}

for (const skin of SKIN_IDS) {
  for (const scheme of ['light', 'dark'] as Scheme[]) {
    test(`${skin} ${scheme}: contrast audit`, async ({ app: page }) => {
      test.setTimeout(240_000);
      page.setDefaultTimeout(15_000);
      await boot(page, scheme);
      await pickTheme(page, `builtin:${skin}`);
      const all: Record<string, Finding[]> = {};
      const counts: Record<string, number> = {};
      const unresolved: Record<string, number> = {};
      const run = async (screen: string, prepare: () => Promise<void>) => {
        await prepare();
        await settle(page);
        await page.mouse.move(1435, 895);
        const r = await audit(page);
        counts[screen] = r.checked;
        unresolved[screen] = r.unresolved;
        if (r.findings.length) all[screen] = r.findings;
        await page.screenshot({ path: test.info().outputPath(artifactName(`${screen}.png`)) });
        await closeOverlays(page);
      };
      await run('main', async () => {
        await openMainNote(page, 'live');
      });
      await run('reading', async () => {
        await openMainNote(page, 'reading');
      });
      await run('search', async () => {
        await openMainNote(page, 'live');
        await command(page, 'global-search:open');
        await page.locator('.sr-input-field').fill('salinity');
        await page.locator('.sr-input-field').press('Enter');
        await expect(page.locator('.sr-match mark').first()).toBeVisible({ timeout: 20_000 });
      });
      await run('palette', async () => {
        await openMainNote(page, 'live');
        await command(page, 'command-palette:open');
        await page.locator('.suggest-input').fill('open');
        await expect(page.locator('.suggest-item').first()).toBeVisible();
      });
      await run('graph', async () => {
        await openMainNote(page, 'live');
        await openGraph(page);
      });
      await command(page, 'workspace:close');
      await run('settings', async () => {
        await page.evaluate(() => window.__tessera!.ui.openSettings('appearance'));
        await page.waitForSelector('.settings-tab');
      });
      await run('start', async () => {
        await openMainNote(page, 'live');
        await page.evaluate(() => window.__tessera!.settings.flush());
        await command(page, 'app:switch-vault');
        await page.locator('.start-vault[data-vault]').waitFor({ state: 'visible' });
        await page.waitForTimeout(800);
      });
      console.log(`CONTRAST ${skin} ${scheme} checked=${JSON.stringify(counts)} unresolved=${JSON.stringify(unresolved)} findings=${JSON.stringify(all)}`);
      for (const [screen, n] of Object.entries(counts)) expect(n, `${screen} has measurable text`).toBeGreaterThan(5);
      expect(all, `${skin} ${scheme}: text below WCAG AA`).toEqual({});
    });
  }
}

test('the audit flags a low-contrast text and passes a high-contrast one', async ({ app: page }) => {
  await boot(page, 'light');
  await page.evaluate(() => {
    document.body.insertAdjacentHTML('beforeend', '<div id="t1" style="position:fixed;top:4px;left:4px;z-index:9999;background:#ffffff;color:#b0b0b0;font:14px sans-serif">pale gray text</div><div id="t2" style="position:fixed;top:40px;left:4px;z-index:9999;background:#ffffff;color:#b0b0b0;font:700 26px sans-serif">large pale text</div><div id="t3" style="position:fixed;top:90px;left:4px;z-index:9999;background:#ffffff;color:#222;font:14px sans-serif">dark text</div>');
  });
  const r = await audit(page);
  const texts = r.findings.map((f) => f.text);
  expect(texts).toContain('pale gray text');
  expect(texts, 'large text needs only 3:1 (#b0b0b0 on white is about 2.1:1, so it still fails)').toContain('large pale text');
  expect(texts).not.toContain('dark text');
});
