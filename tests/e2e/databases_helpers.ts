import type { Page } from '@playwright/test';
import { ORIGIN } from './harness';

/** Boots the app on an empty vault (or the demo vault when the start screen offers it). */
export async function boot(page: Page): Promise<void> {
  await page.goto(`${ORIGIN}/`);
  await page.waitForSelector('.ws-root, .start-panel', { timeout: 30_000 });
  if (await page.locator('.start-panel').count()) await page.click('[data-testid=create-demo]');
  await page.waitForSelector('.ws-root', { timeout: 30_000 });
  await page.waitForFunction(() => !!window.__tessera);
  await page.evaluate(() => window.__tessera!.metadata.ready);
}

export async function seed(page: Page, files: Record<string, string>): Promise<void> {
  await page.evaluate(async (f) => {
    const app = window.__tessera!;
    for (const [p, t] of Object.entries(f)) {
      if (app.vault.exists(p)) await app.vault.modify(p, t);
      else await app.vault.create(p, t);
    }
    await app.metadata.ready;
    await (app.metadata as unknown as { idle?: () => Promise<void> }).idle?.();
  }, files);
}

export const read = (page: Page, path: string) => page.evaluate((p) => window.__tessera!.vault.read(p), path);

export async function openFile(page: Page, path: string): Promise<void> {
  await page.evaluate((p) => window.__tessera!.workspace.openFile(p), path);
}

export async function setTheme(page: Page, themeName: string, scheme: 'light' | 'dark'): Promise<void> {
  await page.evaluate(([t, s]) => {
    const app = window.__tessera!;
    app.settings.set('appearance', 'theme', s as 'dark');
    app.settings.set('appearance', 'themeName', t as 'dark');
  }, [themeName, scheme] as const);
  await page.waitForTimeout(300);
}

const project = (name: string, fm: string, body = '') => [`Tracker/${name}.md`, `---\n${fm}\n---\n# ${name}\n\n${body}`] as const;

/** A small, varied project tracker: every column type appears at least once. */
export const PROJECTS: Record<string, string> = Object.fromEntries([
  project('Rooftop garden', 'status: In progress\nimpact: High\ndue: 2026-03-14\ndone: false\neffort: 8\ntags:\n  - garden\n  - community\nowner: "[[Ada]]"\nurl: https://example.org/garden', '![[garden.png]]\n\nRaised beds and a rain barrel.'),
  project('Library kiosk', 'status: Planned\nimpact: Medium\ndue: 2026-04-02\ndone: false\neffort: 5\ntags:\n  - library\nowner: "[[Grace]]"'),
  project('Bike repair day', 'status: Done\nimpact: Low\ndue: 2026-01-20\ndone: true\neffort: 3\ntags:\n  - community\n  - bikes\nowner: "[[Ada]]"'),
  project('Newsletter', 'status: In progress\nimpact: Medium\ndue: 2026-02-28\ndone: false\neffort: 2.5\ntags:\n  - writing\nowner: "[[Linus]]"\nurl: https://example.org/news'),
  project('Tool library', 'status: Planned\nimpact: High\ndue: 2026-05-10\ndone: false\neffort: 13\ntags:\n  - library\n  - tools\nowner: "[[Grace]]"'),
  project('Mural', 'status: Done\nimpact: Low\ndue: 2025-11-30\ndone: true\neffort: 5\ntags:\n  - art\nowner: "[[Linus]]"'),
  project('Seed swap', 'status: Blocked\nimpact: Medium\ndue: 2026-03-01\ndone: false\neffort: 1\ntags:\n  - garden\nowner: "[[Ada]]"'),
]);

export const PROJECTS_BASE = `# Synthetic project tracker for database tests.
filters:
  and:
    - file.inFolder("Tracker")
    - file.ext == "md"
formulas:
  points: "effort * 10"
summaries:
  Percent checked: "if(values.length > 0, (values.filter(value == true).length / values.length * 100).round(1), 0)"
views:
  - type: table
    name: All projects
    order:
      - file.name
      - status
      - impact
      - due
      - done
      - effort
      - tags
      - owner
      - url
      - formula.points
    summaries:
      effort: Sum
      done: Percent checked
    tessera:
      columnTypes:
        impact: select
  - type: kanban
    name: Board
    groupBy:
      property: note.status
      direction: ASC
    order:
      - file.name
      - impact
      - due
      - owner
  - type: cards
    name: Gallery
    order:
      - file.name
      - status
      - due
      - tags
  - type: list
    name: List
    order:
      - file.name
      - status
      - impact
      - due
`;

/** A tiny PNG so the gallery has a cover to show. */
export async function addImage(page: Page, path: string): Promise<void> {
  await page.evaluate(async (p) => {
    const c = document.createElement('canvas');
    c.width = 320;
    c.height = 200;
    const g = c.getContext('2d')!;
    const grad = g.createLinearGradient(0, 0, 320, 200);
    grad.addColorStop(0, '#7fb07a');
    grad.addColorStop(1, '#2f6e5b');
    g.fillStyle = grad;
    g.fillRect(0, 0, 320, 200);
    g.fillStyle = '#e9d8a6';
    g.beginPath();
    g.arc(250, 55, 26, 0, Math.PI * 2);
    g.fill();
    const blob: Blob = await new Promise((r) => c.toBlob((b) => r(b!), 'image/png'));
    const bytes = new Uint8Array(await blob.arrayBuffer());
    await window.__tessera!.vault.create(p, bytes);
  }, path);
}

export async function seedProjects(page: Page): Promise<void> {
  await seed(page, { ...PROJECTS, 'Tracker/Tracker.base': PROJECTS_BASE });
}
