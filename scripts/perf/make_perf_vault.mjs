// Synthetic benchmark vault: the standard generator plus the fixtures the perf scenarios need.
// node scripts/perf/make_perf_vault.mjs <dir> <count> [--bulk N]
//   Hub target.md       linked from the first 500 notes (rename with 500 backlinks)
//   Big note.md         10,000 lines of ordinary structure (headings, lists, short paragraphs)
//   Long paragraph.md   one paragraph of 10,000 consecutive lines
//   --bulk N            puts N notes under Bulk/ (folder move test)
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { generateVault } from '../synthetic_vault_lib.mjs';

const [dirArg, countArg] = process.argv.slice(2);
const bulkAt = process.argv.indexOf('--bulk');
const bulk = bulkAt > 0 ? Number(process.argv[bulkAt + 1]) : 0;
const dir = resolve(dirArg);
const count = Number(countArg);
if (!dirArg || !Number.isInteger(count)) {
  console.error('Usage: node scripts/perf/make_perf_vault.mjs <dir> <count> [--bulk N]');
  process.exit(1);
}

const notes = generateVault(count, 1);
const HUB_LINKS = Math.min(500, count);
for (let i = 0; i < notes.length; i++) {
  if (i < HUB_LINKS) notes[i].text += '\nSee [[Hub target]] for the hub.\n';
  if (i === 1234) notes[i].text += '\nA rare word: zyzzyvaquux.\n';
  if (bulk && i >= notes.length - bulk) notes[i].path = 'Bulk/' + notes[i].path;
}
notes.push({ path: 'Hub target.md', text: '# Hub\n\nEvery early note links here.\n' });

const big = [];
for (let i = 0; big.length < 10000; i++) {
  if (i % 20 === 0) big.push('## Section ' + i, '');
  else if (i % 7 === 0) big.push('- item ' + i + ' with [[Missing note]] and #tag/t' + (i % 50), '- second item **bold** text', '');
  else big.push('Line ' + i + ' lorem ipsum dolor sit amet, *consectetur* adipiscing elit.', 'More text on line ' + i + ' with `code`.', '');
}
notes.push({ path: 'Big note.md', text: '# Big note\n\n' + big.slice(0, 10000).join('\n') + '\n' });

const para = [];
for (let i = 0; i < 10000; i++) para.push('Paragraph line ' + i + ' lorem ipsum dolor sit amet, *consectetur* adipiscing [[Missing note]] elit.');
notes.push({ path: 'Long paragraph.md', text: '# Long paragraph\n\n' + para.join('\n') + '\n' });

let bytes = 0;
for (const { path, text } of notes) {
  const file = join(dir, path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
  bytes += Buffer.byteLength(text);
}
console.log(`Wrote ${notes.length} files (${(bytes / 1048576).toFixed(1)} MiB) to ${dir}`);
