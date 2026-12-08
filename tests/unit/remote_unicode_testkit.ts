/** Helpers for the file name normalization tests, which need a file system that keeps NFC and NFD names apart. */
import fs from 'node:fs';
import path from 'node:path';
import { tempDir } from './remote_testkit';

/** True when two names that differ only in Unicode normalization can coexist (Linux ext4, tmpfs; not APFS). */
export function normalizationSensitive(): boolean {
  const dir = tempDir('tessera-nfc-probe-');
  try {
    fs.writeFileSync(path.join(dir, 'café'), 'a');
    fs.writeFileSync(path.join(dir, 'café'.normalize('NFD')), 'b');
    return fs.readdirSync(dir).length === 2;
  } catch {
    return false;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

export const NFC_NAME = 'café.md';
export const NFD_NAME = NFC_NAME.normalize('NFD');
