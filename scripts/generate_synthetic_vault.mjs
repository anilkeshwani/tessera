// Usage: node scripts/generate_synthetic_vault.mjs <dir> <count> [--seed N]
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { generateVault } from './synthetic_vault_lib.mjs';

const args = process.argv.slice(2);
const seedAt = args.indexOf('--seed');
let seed = 1;
if (seedAt >= 0) {
  seed = Number(args[seedAt + 1]);
  args.splice(seedAt, 2);
}
const [dir, countArg] = args;
const count = Number(countArg);
if (!dir || !Number.isInteger(count) || count < 1 || !Number.isFinite(seed)) {
  console.error('Usage: node scripts/generate_synthetic_vault.mjs <dir> <count> [--seed N]');
  process.exit(1);
}

const root = resolve(dir);
const notes = generateVault(count, seed);
let bytes = 0;
const folders = new Set();
for (const { path, text } of notes) {
  const file = join(root, path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
  bytes += Buffer.byteLength(text);
  folders.add(dirname(path));
}
console.log(`Wrote ${notes.length} notes (${(bytes / 1024).toFixed(0)} KiB, ${folders.size} folders, seed ${seed}) to ${root}`);
