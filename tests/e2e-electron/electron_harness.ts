import { _electron as electron, type ElectronApplication, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = fileURLToPath(new URL('../..', import.meta.url)).replace(/\/$/, '');
/** The key that moves the cursor to the end of a note. */
export const DOC_END = process.platform === 'darwin' ? 'Meta+ArrowDown' : 'Control+End';
export const SHOTS = join(ROOT, 'test-results/electron');

/** Builds the renderer and the main process bundles. Set TESSERA_SKIP_BUILD=1 to reuse dist/ and dist-electron/. */
export function buildApp(): void {
  if (process.env.TESSERA_SKIP_BUILD === '1') return;
  execFileSync('npm', ['run', 'build', '--', '--mode', 'electron'], { cwd: ROOT, stdio: 'ignore' });
  execFileSync('npm', ['run', 'electron:build-main'], { cwd: ROOT, stdio: 'ignore' });
}

export function tempDir(prefix: string): string {
  return mkdtempSync(join(tmpdir(), `tessera-${prefix}-`));
}

export function generateVault(dir: string, count: number): void {
  execFileSync('node', [join(ROOT, 'scripts/generate_synthetic_vault.mjs'), dir, String(count)], { cwd: ROOT, stdio: 'ignore' });
}

/** A 2x2 red PNG. */
export const PNG_BYTES = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVR4nGP8z8Dwn4GBgYEJRDAAAB4EAQkHGS8JAAAAAElFTkSuQmCC', 'base64');

/** One second of 8 kHz silence as WAV. */
export function wavBytes(): Buffer {
  const n = 8000;
  const b = Buffer.alloc(44 + n, 0x80);
  b.write('RIFF', 0);
  b.writeUInt32LE(36 + n, 4);
  b.write('WAVEfmt ', 8);
  b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20);
  b.writeUInt16LE(1, 22);
  b.writeUInt32LE(8000, 24);
  b.writeUInt32LE(8000, 28);
  b.writeUInt16LE(1, 32);
  b.writeUInt16LE(8, 34);
  b.write('data', 36);
  b.writeUInt32LE(n, 40);
  return b;
}

const MINIMAL_PDF = `%PDF-1.4
1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj
2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj
3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 300 200]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>endobj
4 0 obj<</Length 44>>stream
BT /F1 24 Tf 40 100 Td (Tessera PDF) Tj ET
endstream
endobj
5 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>endobj
trailer<</Root 1 0 R/Size 6>>
%%EOF
`;

export const CSP_NOTE = `# CSP check

Inline math $a^2 + b^2 = c^2$ and a block:

$$
\\int_0^1 x^2 dx = \\frac{1}{3}
$$

\`\`\`mermaid
graph TD
  A[Start] --> B[End]
\`\`\`

\`\`\`js
const answer = 42;
\`\`\`

![[pic.png]]

![[tone.wav]]

![[clip.mp4]]

![[doc.pdf]]

[External link](https://example.com/page)
`;

/** Synthetic vault with the fixtures the smoke test reads back. Deletion is permanent so nothing reaches the real Trash. */
export function makeSmokeVault(count = 40): string {
  const dir = tempDir('vault');
  generateVault(dir, count);
  mkdirSync(join(dir, 'attachments'), { recursive: true });
  mkdirSync(join(dir, '.tessera'), { recursive: true });
  writeFileSync(join(dir, '.tessera/settings.json'), JSON.stringify({ files: { trash: 'permanent', confirmDelete: false } }));
  writeFileSync(join(dir, 'Smoke note.md'), '# Smoke note\n\nOriginal body.\n');
  writeFileSync(join(dir, 'Doomed note.md'), '# Doomed\n');
  writeFileSync(join(dir, 'CSP note.md'), CSP_NOTE);
  writeFileSync(join(dir, 'pic.png'), PNG_BYTES);
  writeFileSync(join(dir, 'tone.wav'), wavBytes());
  writeFileSync(join(dir, 'clip.mp4'), Buffer.from('not a real video'));
  writeFileSync(join(dir, 'doc.pdf'), MINIMAL_PDF);
  return dir;
}

export interface Launched {
  app: ElectronApplication;
  page: Page;
  userData: string;
  logs: string[];
}

export function seedVaultTheme(vault: string, theme: string): void {
  const dir = join(vault, '.tessera');
  const file = join(dir, 'settings.json');
  const settings = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {};
  if (settings.appearance?.themeName !== undefined) return;
  mkdirSync(dir, { recursive: true });
  settings.appearance = { ...settings.appearance, themeName: theme };
  writeFileSync(file, JSON.stringify(settings, null, 2));
}

export async function launch(opts: { vault?: string; userData?: string; env?: Record<string, string>; themeSeed?: string | null } = {}): Promise<Launched> {
  const userData = opts.userData ?? tempDir('userdata');
  const env: Record<string, string> = { ...(process.env as Record<string, string>), ...opts.env };
  if (opts.vault) {
    env.TESSERA_TEST_VAULT = opts.vault;
    if (opts.themeSeed !== null) seedVaultTheme(opts.vault, opts.themeSeed ?? '');
  } else delete env.TESSERA_TEST_VAULT;
  // TESSERA_APP_BINARY points at a packaged Tessera.app/Contents/MacOS/Tessera to test the build instead of the source tree.
  const binary = process.env.TESSERA_APP_BINARY;
  const entry = process.env.TESSERA_ELECTRON_ENTRY ?? ROOT;
  // TESSERA_ELECTRON_ARGS adds switches, such as --no-sandbox in a container without user namespaces.
  const args = [`--user-data-dir=${userData}`, ...(process.env.TESSERA_ELECTRON_ARGS?.split(' ').filter(Boolean) ?? [])];
  const app = await electron.launch({ ...(binary ? { executablePath: binary, args } : { args: [entry, ...args] }), env, timeout: 60_000 });
  const page = await app.firstWindow();
  const logs: string[] = [];
  page.on('console', (m) => {
    if (m.type() === 'error' || m.type() === 'warning') logs.push(`${m.type()}: ${m.text()}`);
  });
  page.on('pageerror', (e) => logs.push(`pageerror: ${e.message}`));
  if (opts.themeSeed !== null) {
    const theme = opts.themeSeed ?? '';
    await app.context().addInitScript((id) => {
      // Playwright runs init scripts in every frame; sandboxed frames such as the diagram editor have no storage.
      if (window.top !== window || location.protocol !== 'app:' || location.hostname !== 'tessera') return;
      if (localStorage.getItem('tessera:last-theme') === null && localStorage.getItem('tessera:layout:last') === null) {
        localStorage.setItem('tessera:last-theme', JSON.stringify(id));
      }
    }, theme.startsWith('builtin:') ? theme.slice(8) : 'vanilla');
    if (!new URL(page.url()).searchParams.has('vault') && await page.evaluate(() => localStorage.getItem('tessera:last-theme') === null && localStorage.getItem('tessera:layout:last') === null)) {
      await page.reload();
    }
  }
  return { app, page, userData, logs };
}

export async function waitForWorkspace(page: Page): Promise<void> {
  await page.waitForSelector('.ws-root', { timeout: 60_000 });
  await page.waitForFunction(() => !!window.__tessera);
}

/** Captures the web contents, and the real window with its native title bar when screen capture is permitted. */
export async function shoot(page: Page, app: ElectronApplication, name: string): Promise<void> {
  mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: join(SHOTS, `${name}.png`) });
  try {
    const sourceId = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getMediaSourceId());
    const windowId = sourceId.split(':')[1];
    execFileSync('screencapture', ['-x', '-o', '-l', windowId, join(SHOTS, `${name}-window.png`)], { stdio: 'ignore' });
  } catch {
    // Screen capture needs a permission the runner may lack; the web contents capture still exists.
  }
}

export { copyFileSync };
