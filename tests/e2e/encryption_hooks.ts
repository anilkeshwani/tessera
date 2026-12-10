import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

// The encryption specs drive the service through `window.__tesseraEncryption`, which exists only in
// builds made with VITE_E2E_HOOKS=1 (CI builds that way, see .github/workflows/ci.yml). To run them:
//   VITE_E2E_HOOKS=1 npx vite build --outDir dist-enc
//   TESSERA_DIST=$PWD/dist-enc npx playwright test --project=desktop tests/e2e/encryption*.spec.ts
// Against any other build they skip with this message instead of timing out.

export const NO_HOOKS = 'This build has no encryption test hooks. Build with VITE_E2E_HOOKS=1 to run the encryption specs.';

function scan(dir: string): boolean {
  if (!existsSync(dir)) return false;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory() ? scan(p) : e.name.endsWith('.js') && readFileSync(p, 'utf8').includes('__tesseraEncryption')) return true;
  }
  return false;
}

/** True when the build under test exposes the encryption service to the page. */
export const HAS_HOOKS = scan(join(process.env.TESSERA_DIST ?? join(process.cwd(), process.env.PANES_DIST ?? 'dist'), 'assets'));
