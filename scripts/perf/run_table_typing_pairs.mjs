import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const [before, after, output] = process.argv.slice(2);
if (!before || !after || !output) throw new Error('Usage: node scripts/perf/run_table_typing_pairs.mjs BEFORE_DIST AFTER_DIST OUTPUT_DIR');
const directory = resolve(output);
mkdirSync(directory, { recursive: true });
const pairs = [];
for (let pair = 1; pair <= 10; pair++) {
  const result = { pair };
  for (const [label, dist] of [['before', before], ['after', after]]) {
    const log = execFileSync(process.execPath, [
      'node_modules/@playwright/test/cli.js', 'test', 'tests/e2e/tables_typing_comparison.spec.ts',
      '--project=desktop', '--workers=1', `--output=${join(directory, `${pair}-${label}`)}`,
    ], { encoding: 'utf8', env: { ...process.env, TESSERA_DIST: resolve(dist) }, maxBuffer: 8 * 1024 * 1024 });
    writeFileSync(join(directory, `${pair}-${label}.log`), log);
    const timing = /^TABLE TIMING (.+)$/m.exec(log);
    if (!timing) throw new Error(`Missing timing for pair ${pair} ${label}`);
    result[label] = JSON.parse(timing[1]);
    console.log(JSON.stringify({ pair, label, ...result[label] }));
  }
  pairs.push(result);
  writeFileSync(join(directory, 'table-typing-pairs.json'), JSON.stringify(pairs, null, 2) + '\n');
}
